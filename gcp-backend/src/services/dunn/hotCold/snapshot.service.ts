import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import path from "node:path";

import { streamAthenaQueryRows } from "../../athena/athena.service";
import {
  buildDunnHotColdRawExtractSql,
  DUNN_HOT_COLD_SOURCE_SELECTION_VERSION,
  dunnHotColdAthenaSourceTables,
  dunnHotColdSourceThroughDate,
  type DunnHotColdRawSourceRow,
} from "./sourceQuery.service";

const SNAPSHOT_SCHEMA_VERSION = 2;

export type DunnHotColdSnapshotWeek = Readonly<{
  weekStart: string;
  relativePath: string;
  rowCount: number;
  sha256: string;
}>;

export type DunnHotColdSnapshotManifest = Readonly<{
  schemaVersion: number;
  source: Readonly<{
    checksTable: string;
    itemsTable: string;
    selectionVersion: string;
    partitionStartDate: string;
    partitionEndDate: string;
  }>;
  restaurant: "dunn_brothers";
  startDate: string;
  endDate: string;
  extractedAt: string;
  extractionStartedAt?: string;
  queryExecutionId: string;
  dataScannedBytes: number | null;
  rowCount: number;
  weeks: DunnHotColdSnapshotWeek[];
}>;

function assertYmd(value: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${field} must be a valid date`);
  }
}

function mondayForDate(ymd: string): string {
  assertYmd(ymd, "businessDate");
  const date = new Date(`${ymd}T00:00:00.000Z`);
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - (day === 0 ? 6 : day - 1));
  return date.toISOString().slice(0, 10);
}

function parseNumber(value: string | null, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Athena returned invalid ${field}`);
  }
  return parsed;
}

function parseCents(value: string | null): number {
  const parsed = parseNumber(value, "net_sales_cents");
  if (!Number.isSafeInteger(parsed)) {
    throw new Error("Athena returned unsafe net_sales_cents");
  }
  return parsed;
}

export function parseDunnHotColdRawSourceRow(
  row: Record<string, string | null>,
): DunnHotColdRawSourceRow {
  const businessDate = String(row.business_date ?? "").slice(0, 10);
  assertYmd(businessDate, "business_date");
  return {
    businessDate,
    storeIdNum: parseNumber(row.store_id_num, "store_id_num"),
    checkNum: String(row.check_num ?? ""),
    orderNum: String(row.order_num ?? ""),
    timeslipId: String(row.timeslip_id ?? ""),
    itemJn: row.item_jn == null || row.item_jn === "" ? null : row.item_jn,
    parentJn:
      row.parent_jn == null || row.parent_jn === "" ? null : row.parent_jn,
    itemId: String(row.item_id ?? ""),
    itemName: String(row.item_name ?? ""),
    quantity: parseNumber(row.quantity, "quantity"),
    netSalesCents: parseCents(row.net_sales_cents),
    sourceIngestedAt: row.source_ingested_at || null,
  };
}

async function inspectSnapshotFile(
  filePath: string,
): Promise<{ sha256: string; lineCount: number }> {
  const hash = createHash("sha256");
  let lineCount = 0;
  for await (const chunk of createReadStream(filePath)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buffer);
    for (const byte of buffer) {
      if (byte === 0x0a) lineCount += 1;
    }
  }
  return { sha256: hash.digest("hex"), lineCount };
}

async function readManifest(
  directory: string,
): Promise<DunnHotColdSnapshotManifest> {
  const raw = JSON.parse(
    await readFile(path.join(directory, "manifest.json"), "utf8"),
  ) as Partial<DunnHotColdSnapshotManifest>;
  if (
    raw.schemaVersion !== SNAPSHOT_SCHEMA_VERSION ||
    raw.restaurant !== "dunn_brothers" ||
    typeof raw.source !== "object" ||
    raw.source == null ||
    typeof raw.source.checksTable !== "string" ||
    typeof raw.source.itemsTable !== "string" ||
    typeof raw.source.selectionVersion !== "string" ||
    typeof raw.source.partitionStartDate !== "string" ||
    typeof raw.source.partitionEndDate !== "string" ||
    typeof raw.startDate !== "string" ||
    typeof raw.endDate !== "string" ||
    !Array.isArray(raw.weeks)
  ) {
    throw new Error("Invalid Dunn hot/cold snapshot manifest");
  }
  return raw as DunnHotColdSnapshotManifest;
}

export async function validateDunnHotColdSnapshot(input: {
  directory: string;
  startDate: string;
  endDate: string;
  /** Require this exact source cutoff when refreshing from Athena. */
  sourceThroughDate?: string;
}): Promise<DunnHotColdSnapshotManifest> {
  const manifest = await readManifest(input.directory);
  const expectedTables = dunnHotColdAthenaSourceTables();
  assertYmd(manifest.source.partitionStartDate, "source.partitionStartDate");
  assertYmd(manifest.source.partitionEndDate, "source.partitionEndDate");
  if (
    manifest.startDate !== input.startDate ||
    manifest.endDate !== input.endDate ||
    manifest.source.checksTable !== expectedTables.checks ||
    manifest.source.itemsTable !== expectedTables.items ||
    manifest.source.selectionVersion !==
      DUNN_HOT_COLD_SOURCE_SELECTION_VERSION ||
    manifest.source.partitionStartDate !== manifest.startDate ||
    manifest.source.partitionEndDate < manifest.endDate ||
    (input.sourceThroughDate != null &&
      manifest.source.partitionEndDate !== input.sourceThroughDate)
  ) {
    throw new Error(
      "Dunn hot/cold snapshot does not match the requested source range",
    );
  }
  if (
    !Number.isSafeInteger(manifest.rowCount) ||
    manifest.rowCount < 0 ||
    typeof manifest.queryExecutionId !== "string" ||
    manifest.queryExecutionId.trim() === "" ||
    (manifest.dataScannedBytes != null &&
      (!Number.isSafeInteger(manifest.dataScannedBytes) ||
        manifest.dataScannedBytes < 0)) ||
    !Number.isFinite(Date.parse(manifest.extractedAt)) ||
    (manifest.extractionStartedAt != null &&
      !Number.isFinite(Date.parse(manifest.extractionStartedAt)))
  ) {
    throw new Error("Invalid Dunn hot/cold snapshot manifest metadata");
  }
  let rowCount = 0;
  const weekStarts = new Set<string>();
  const relativePaths = new Set<string>();
  for (const week of manifest.weeks) {
    if (
      typeof week.weekStart !== "string" ||
      mondayForDate(week.weekStart) !== week.weekStart ||
      week.weekStart < mondayForDate(manifest.startDate) ||
      week.weekStart > mondayForDate(manifest.endDate) ||
      typeof week.relativePath !== "string" ||
      !Number.isSafeInteger(week.rowCount) ||
      week.rowCount <= 0 ||
      !/^[0-9a-f]{64}$/.test(week.sha256) ||
      weekStarts.has(week.weekStart) ||
      relativePaths.has(week.relativePath)
    ) {
      throw new Error("Invalid Dunn hot/cold snapshot week entry");
    }
    weekStarts.add(week.weekStart);
    relativePaths.add(week.relativePath);
    const filePath = path.resolve(input.directory, week.relativePath);
    const expectedRoot = `${path.resolve(input.directory)}${path.sep}`;
    if (!filePath.startsWith(expectedRoot)) {
      throw new Error("Dunn hot/cold snapshot contains an unsafe file path");
    }
    const file = await stat(filePath);
    if (!file.isFile())
      throw new Error(`Snapshot week ${week.weekStart} is missing`);
    const inspected = await inspectSnapshotFile(filePath);
    if (inspected.sha256 !== week.sha256) {
      throw new Error(
        `Snapshot week ${week.weekStart} failed its SHA-256 check`,
      );
    }
    if (inspected.lineCount !== week.rowCount) {
      throw new Error(
        `Snapshot week ${week.weekStart} row count does not match its file`,
      );
    }
    rowCount += week.rowCount;
  }
  if (rowCount !== manifest.rowCount) {
    throw new Error("Dunn hot/cold snapshot row count does not reconcile");
  }
  return manifest;
}

export async function extractDunnHotColdSnapshot(input: {
  startDate: string;
  endDate: string;
  directory: string;
  sourceThroughDate?: string;
}): Promise<DunnHotColdSnapshotManifest> {
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new Error("startDate cannot be after endDate");
  }
  const sourceThroughDate =
    input.sourceThroughDate ?? dunnHotColdSourceThroughDate(input.endDate);

  try {
    return await validateDunnHotColdSnapshot({
      ...input,
      sourceThroughDate,
    });
  } catch (error) {
    const manifestMissing =
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT";
    if (!manifestMissing) throw error;
  }

  const target = path.resolve(input.directory);
  const temporary = `${target}.partial-${randomUUID()}`;
  const weeksDirectory = path.join(temporary, "weeks");
  await mkdir(weeksDirectory, { recursive: true, mode: 0o700 });
  const handles = new Map<string, FileHandle>();
  const counts = new Map<string, number>();

  try {
    const extractionStartedAt = new Date().toISOString();
    const query = await streamAthenaQueryRows(
      buildDunnHotColdRawExtractSql(
        input.startDate,
        input.endDate,
        sourceThroughDate,
      ),
      async (athenaRows) => {
        const linesByWeek = new Map<string, string[]>();
        for (const athenaRow of athenaRows) {
          const row = parseDunnHotColdRawSourceRow(athenaRow);
          if (
            row.businessDate < input.startDate ||
            row.businessDate > input.endDate
          ) {
            throw new Error(
              `Athena returned out-of-range date ${row.businessDate}`,
            );
          }
          const weekStart = mondayForDate(row.businessDate);
          const lines = linesByWeek.get(weekStart) ?? [];
          lines.push(`${JSON.stringify(row)}\n`);
          linesByWeek.set(weekStart, lines);
          counts.set(weekStart, (counts.get(weekStart) ?? 0) + 1);
        }
        for (const [weekStart, lines] of linesByWeek) {
          let handle = handles.get(weekStart);
          if (!handle) {
            handle = await open(
              path.join(weeksDirectory, `${weekStart}.ndjson`),
              "a",
              0o600,
            );
            handles.set(weekStart, handle);
          }
          await handle.appendFile(lines.join(""), "utf8");
        }
      },
      { timeoutMs: 30 * 60 * 1000 },
    );

    await Promise.all([...handles.values()].map((handle) => handle.close()));
    handles.clear();
    const weeks: DunnHotColdSnapshotWeek[] = [];
    for (const weekStart of [...counts.keys()].sort()) {
      const relativePath = path.posix.join("weeks", `${weekStart}.ndjson`);
      const filePath = path.join(temporary, relativePath);
      weeks.push({
        weekStart,
        relativePath,
        rowCount: counts.get(weekStart) ?? 0,
        sha256: (await inspectSnapshotFile(filePath)).sha256,
      });
    }
    const manifest: DunnHotColdSnapshotManifest = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      source: {
        checksTable: dunnHotColdAthenaSourceTables().checks,
        itemsTable: dunnHotColdAthenaSourceTables().items,
        selectionVersion: DUNN_HOT_COLD_SOURCE_SELECTION_VERSION,
        partitionStartDate: input.startDate,
        partitionEndDate: sourceThroughDate,
      },
      restaurant: "dunn_brothers",
      startDate: input.startDate,
      endDate: input.endDate,
      extractedAt: new Date().toISOString(),
      extractionStartedAt,
      queryExecutionId: query.queryExecutionId,
      dataScannedBytes: query.dataScannedBytes,
      rowCount: query.rowCount,
      weeks,
    };
    await writeFile(
      path.join(temporary, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await rename(temporary, target);
    return await validateDunnHotColdSnapshot(input);
  } catch (error) {
    await Promise.allSettled(
      [...handles.values()].map((handle) => handle.close()),
    );
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

export async function readDunnHotColdSnapshotWeek(input: {
  directory: string;
  week: DunnHotColdSnapshotWeek;
}): Promise<DunnHotColdRawSourceRow[]> {
  const filePath = path.resolve(input.directory, input.week.relativePath);
  const expectedRoot = `${path.resolve(input.directory)}${path.sep}`;
  if (!filePath.startsWith(expectedRoot)) {
    throw new Error("Dunn hot/cold snapshot contains an unsafe file path");
  }
  const content = await readFile(filePath, "utf8");
  const rows = content
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as DunnHotColdRawSourceRow);
  if (rows.length !== input.week.rowCount) {
    throw new Error(`Snapshot week ${input.week.weekStart} row count changed`);
  }
  return rows;
}
