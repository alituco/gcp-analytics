import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, resolve } from "node:path";

import ExcelJS from "exceljs";
import type { PoolClient } from "pg";

import { pool } from "../config/db";
import { loadEnvironment } from "../config/loadEnvironment";

loadEnvironment();

const SOURCE_SHEET = "Data Original";
const MAPPING_SHEET = "Mapping";
const BATCH_SIZE = 250;
const DEFAULT_SOURCE = resolve(
  process.cwd(),
  "../scratch/DBC Hot Cold Analysis vF.xlsx",
);

export type DunnHotColdRuleClassification =
  | "hot"
  | "cold"
  | "variable"
  | "excluded";

export type DunnHotColdWorkbookRule = {
  itemId: string;
  buttonName: string;
  drinkName: string | null;
  classification: DunnHotColdRuleClassification;
  sourceRowCount: number;
};

export type DunnHotColdWorkbookInspection = {
  sourcePath: string;
  sourceFilename: string;
  sourceSha256: string;
  contentHash: string;
  sourceRowCount: number;
  parentRowCount: number;
  mappingRowCount: number;
  rules: DunnHotColdWorkbookRule[];
  reviewCandidates: Array<
    DunnHotColdWorkbookRule & {
      reason: "secondary_item_id_pair" | "ambiguous_top_pair";
    }
  >;
  counts: Record<DunnHotColdRuleClassification, number>;
};

type CliOptions = {
  sourcePath: string;
  apply: boolean;
  version: string | null;
  label: string | null;
  effectiveStartDate: string | null;
  allowProduction: boolean;
};

function unwrapCellValue(value: ExcelJS.CellValue): unknown {
  if (value != null && typeof value === "object") {
    if ("result" in value) return value.result;
    if ("richText" in value) {
      return value.richText.map((part) => part.text).join("");
    }
    if ("text" in value && typeof value.text === "string") return value.text;
  }
  return value;
}

function cellText(value: ExcelJS.CellValue): string {
  return String(unwrapCellValue(value) ?? "").trim();
}

function resolvedStreamingCellValue(
  value: ExcelJS.CellValue,
  sharedStrings: unknown[],
): ExcelJS.CellValue {
  if (
    value != null &&
    typeof value === "object" &&
    "sharedString" in value &&
    typeof value.sharedString === "number"
  ) {
    return (sharedStrings[value.sharedString] ?? "") as ExcelJS.CellValue;
  }
  return value;
}

export function workbookDrinkTypeToClassification(
  value: unknown,
): DunnHotColdRuleClassification {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "hot") return "hot";
  if (normalized === "cold") return "cold";
  if (normalized === "varies") return "variable";
  return "excluded";
}

function ruleKey(itemId: string, buttonName: string): string {
  return `${itemId}\u0000${buttonName.trim().toLowerCase()}`;
}

export function addWorkbookRuleCandidate(
  rules: Map<string, DunnHotColdWorkbookRule>,
  candidate: {
    itemId: string;
    buttonName: string;
    drinkName?: string | null;
    classification: DunnHotColdRuleClassification;
  },
): void {
  const itemId = candidate.itemId.trim();
  const buttonName = candidate.buttonName.trim();
  if (!itemId || !buttonName) {
    throw new Error("Dunn parent item rows require item ID and button name");
  }

  const key = ruleKey(itemId, buttonName);
  const existing = rules.get(key);
  if (!existing) {
    rules.set(key, {
      itemId,
      buttonName,
      drinkName: candidate.drinkName?.trim() || null,
      classification: candidate.classification,
      sourceRowCount: 1,
    });
    return;
  }

  if (existing.classification !== candidate.classification) {
    throw new Error(
      `Conflicting workbook classifications for ${itemId} / ${buttonName}: ` +
        `${existing.classification} and ${candidate.classification}`,
    );
  }
  const candidateDrinkName = candidate.drinkName?.trim() || null;
  if (existing.drinkName !== candidateDrinkName) {
    throw new Error(
      `Conflicting workbook names for ${itemId} / ${buttonName}: ` +
        `${existing.drinkName ?? "(none)"} and ${candidateDrinkName ?? "(none)"}`,
    );
  }
  existing.sourceRowCount += 1;
}

async function sha256File(filePath: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return digest.digest("hex");
}

function rulesContentHash(rules: DunnHotColdWorkbookRule[]): string {
  const digest = createHash("sha256");
  for (const rule of rules) {
    digest.update(rule.itemId);
    digest.update("\u0000");
    digest.update(rule.buttonName.trim().toLowerCase());
    digest.update("\u0000");
    digest.update(rule.drinkName ?? "");
    digest.update("\u0000");
    digest.update(rule.classification);
    digest.update("\n");
  }
  return digest.digest("hex");
}

export async function inspectDunnHotColdWorkbook(
  sourcePathInput: string,
): Promise<DunnHotColdWorkbookInspection> {
  const sourcePath = resolve(sourcePathInput);
  const sourceSha256Promise = sha256File(sourcePath);
  const workbook = new ExcelJS.stream.xlsx.WorkbookReader(sourcePath, {
    // `emit` deliberately defers worksheet parsing until workbook metadata has
    // been read. Excel files are ZIPs and do not guarantee that workbook.xml
    // appears before sheet XML; ExcelJS's cache mode assumes that ordering.
    sharedStrings: "emit",
    hyperlinks: "ignore",
    styles: "ignore",
    worksheets: "emit",
  });
  // ExcelJS otherwise throws when a valid XLSX places worksheet entries ahead
  // of workbook.xml. The real workbook currently places metadata first, while
  // files produced by ExcelJS itself do not. An empty model lets us safely
  // inspect an unnamed early worksheet by its Data Original column contract.
  (
    workbook as unknown as {
      model: { sheets: Array<{ id: number; name: string; rId: string }> };
    }
  ).model = { sheets: [] };

  const observedRuleMap = new Map<string, DunnHotColdWorkbookRule>();
  const mappingByItemId = new Map<
    string,
    {
      drinkName: string;
      classification: Exclude<DunnHotColdRuleClassification, "excluded">;
    }
  >();
  let foundSourceSheet = false;
  let foundMappingSheet = false;
  let sourceRowCount = 0;
  let parentRowCount = 0;
  let mappingRowCount = 0;
  const sharedStrings: unknown[] = [];

  const workbookEvents = workbook.parse();
  for (;;) {
    const nextEvent = await workbookEvents.next();
    if (nextEvent.done) break;
    const event = nextEvent.value;
    if (
      event != null &&
      typeof event === "object" &&
      "index" in event &&
      "text" in event &&
      typeof event.index === "number"
    ) {
      sharedStrings[event.index] = event.text;
      continue;
    }
    if (
      event == null ||
      typeof event !== "object" ||
      !("eventType" in event) ||
      event.eventType !== "worksheet" ||
      !("value" in event)
    ) {
      continue;
    }
    const worksheet = event.value;
    const isNamedSourceSheet = worksheet.name === SOURCE_SHEET;
    const isNamedMappingSheet = worksheet.name === MAPPING_SHEET;
    const isUnnamedEarlyWorksheet =
      !worksheet.name || /^Sheet\d+$/i.test(worksheet.name);
    if (
      !isNamedSourceSheet &&
      !isNamedMappingSheet &&
      !isUnnamedEarlyWorksheet
    ) {
      // A streaming workbook reader must consume each emitted worksheet before
      // advancing to the next ZIP entry.
      for await (const row of worksheet) {
        // Advancing the iterator is required even though this sheet is not
        // part of the import contract.
        void row;
      }
      continue;
    }

    let worksheetRowCount = 0;
    let worksheetParentRows = 0;
    let worksheetMappingRows = 0;
    let looksLikeMapping = isNamedMappingSheet;
    for await (const row of worksheet) {
      worksheetRowCount += 1;
      const rowType = cellText(
        resolvedStreamingCellValue(row.getCell(4).value, sharedStrings),
      ).toLowerCase();
      if (rowType === "item") {
        parentRowCount += 1;
        worksheetParentRows += 1;

        const itemId = cellText(
          resolvedStreamingCellValue(row.getCell(7).value, sharedStrings),
        );
        const buttonName = cellText(
          resolvedStreamingCellValue(row.getCell(8).value, sharedStrings),
        );
        const classification = workbookDrinkTypeToClassification(
          unwrapCellValue(
            resolvedStreamingCellValue(row.getCell(13).value, sharedStrings),
          ),
        );
        addWorkbookRuleCandidate(observedRuleMap, {
          itemId,
          buttonName,
          classification,
        });
      }

      const mappingProduct = cellText(
        resolvedStreamingCellValue(row.getCell(1).value, sharedStrings),
      );
      const mappingItemId = cellText(
        resolvedStreamingCellValue(row.getCell(2).value, sharedStrings),
      );
      const mappingType = cellText(
        resolvedStreamingCellValue(row.getCell(10).value, sharedStrings),
      );
      if (
        mappingProduct.toLowerCase() === "product" &&
        mappingItemId.toLowerCase() === "code" &&
        mappingType.toLowerCase() === "type"
      ) {
        looksLikeMapping = true;
        foundMappingSheet = true;
        continue;
      }
      if (looksLikeMapping && mappingProduct && mappingItemId && mappingType) {
        const classification = workbookDrinkTypeToClassification(mappingType);
        if (classification === "excluded") {
          throw new Error(
            `Unsupported Mapping classification for ${mappingItemId} / ${mappingProduct}: ${mappingType}`,
          );
        }
        const existing = mappingByItemId.get(mappingItemId);
        if (
          existing &&
          (existing.drinkName !== mappingProduct ||
            existing.classification !== classification)
        ) {
          throw new Error(
            `Conflicting Mapping rows for Dunn item ${mappingItemId}`,
          );
        }
        if (!existing) {
          mappingByItemId.set(mappingItemId, {
            drinkName: mappingProduct,
            classification,
          });
          mappingRowCount += 1;
          worksheetMappingRows += 1;
        }
      }
    }
    if (isNamedSourceSheet || worksheetParentRows > 0) {
      foundSourceSheet = true;
      sourceRowCount += worksheetRowCount;
    }
    if (isNamedMappingSheet || worksheetMappingRows > 0) {
      foundMappingSheet = true;
    }
  }

  if (!foundSourceSheet) {
    throw new Error(`Workbook is missing required sheet: ${SOURCE_SHEET}`);
  }
  if (!foundMappingSheet || mappingByItemId.size === 0) {
    throw new Error(`Workbook is missing required sheet: ${MAPPING_SHEET}`);
  }
  if (parentRowCount === 0 || observedRuleMap.size === 0) {
    throw new Error("Workbook contains no Dunn parent item rows");
  }

  // The Mapping sheet owns the reviewed beverage classification and friendly
  // product name. It is keyed only by item ID, however, while the source proves
  // that a small number of POS item IDs were reused with unrelated button
  // names. Therefore we approve only the unique, most frequently observed
  // exact item-ID/button-name pair for each item ID. Every secondary pair (or
  // every pair when the highest count is tied) remains absent from the
  // published rules and surfaces as `unmapped` for explicit review.
  //
  // Historically observed dominant rows absent from Mapping are the
  // workbook's reviewed food/retail exclusions. Newly observed future pairs
  // likewise remain unmapped instead of being silently excluded or guessed.
  const ruleMap = new Map<string, DunnHotColdWorkbookRule>();
  const reviewCandidates: DunnHotColdWorkbookInspection["reviewCandidates"] =
    [];
  const observedByItemId = new Map<string, DunnHotColdWorkbookRule[]>();
  for (const observed of observedRuleMap.values()) {
    const candidates = observedByItemId.get(observed.itemId) ?? [];
    candidates.push(observed);
    observedByItemId.set(observed.itemId, candidates);
  }
  for (const [itemId, observedCandidates] of observedByItemId) {
    const candidates = [...observedCandidates].sort(
      (left, right) =>
        right.sourceRowCount - left.sourceRowCount ||
        left.buttonName.localeCompare(right.buttonName),
    );
    const uniqueTop =
      candidates.length === 1 ||
      candidates[0].sourceRowCount > candidates[1].sourceRowCount;
    const mapping = mappingByItemId.get(itemId);
    for (const [index, observed] of candidates.entries()) {
      const classification: DunnHotColdRuleClassification =
        mapping?.classification ?? "excluded";
      const candidate: DunnHotColdWorkbookRule = {
        itemId,
        buttonName: observed.buttonName,
        drinkName: mapping?.drinkName ?? null,
        classification,
        sourceRowCount: observed.sourceRowCount,
      };
      if (uniqueTop && index === 0) {
        addWorkbookRuleCandidate(ruleMap, candidate);
        const rule = ruleMap.get(ruleKey(itemId, observed.buttonName));
        if (rule) rule.sourceRowCount = observed.sourceRowCount;
      } else {
        reviewCandidates.push({
          ...candidate,
          reason: uniqueTop ? "secondary_item_id_pair" : "ambiguous_top_pair",
        });
      }
    }
  }

  const rules = [...ruleMap.values()].sort(
    (left, right) =>
      left.itemId.localeCompare(right.itemId, "en", { numeric: true }) ||
      left.buttonName.localeCompare(right.buttonName),
  );
  const counts: Record<DunnHotColdRuleClassification, number> = {
    hot: 0,
    cold: 0,
    variable: 0,
    excluded: 0,
  };
  for (const rule of rules) counts[rule.classification] += 1;

  for (const classification of ["hot", "cold", "variable"] as const) {
    if (counts[classification] === 0) {
      throw new Error(`Workbook produced no ${classification} rules`);
    }
  }

  return {
    sourcePath,
    sourceFilename: basename(sourcePath),
    sourceSha256: await sourceSha256Promise,
    contentHash: rulesContentHash(rules),
    sourceRowCount,
    parentRowCount,
    mappingRowCount,
    rules,
    reviewCandidates: reviewCandidates.sort(
      (left, right) =>
        right.sourceRowCount - left.sourceRowCount ||
        left.itemId.localeCompare(right.itemId, "en", { numeric: true }) ||
        left.buttonName.localeCompare(right.buttonName),
    ),
    counts,
  };
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function parseArgs(argv: string[]): CliOptions {
  let sourcePath = DEFAULT_SOURCE;
  let apply = false;
  let version: string | null = null;
  let label: string | null = null;
  let effectiveStartDate: string | null = "2026-01-01";
  let allowProduction = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--apply") apply = true;
    else if (arg === "--allow-production") allowProduction = true;
    else if (
      ["--source", "--version", "--label", "--effective-start"].includes(arg)
    ) {
      if (!next || next.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }
      index += 1;
      if (arg === "--source") sourcePath = next;
      else if (arg === "--version") version = next.trim();
      else if (arg === "--label") label = next.trim();
      else effectiveStartDate = next.trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (effectiveStartDate && !isIsoDate(effectiveStartDate)) {
    throw new Error("--effective-start must be YYYY-MM-DD");
  }
  return {
    sourcePath,
    apply,
    version,
    label,
    effectiveStartDate,
    allowProduction,
  };
}

function assertSafeTarget(options: CliOptions): void {
  const environment = String(process.env.APP_ENV ?? process.env.NODE_ENV ?? "")
    .trim()
    .toLowerCase();
  if (
    options.apply &&
    ["production", "prod"].includes(environment) &&
    !options.allowProduction
  ) {
    throw new Error(
      "Refusing a production rules import without --allow-production",
    );
  }
}

async function insertRuleBatch(
  client: PoolClient,
  ruleSetId: number,
  rules: DunnHotColdWorkbookRule[],
  sourceFilename: string,
  sourceSha256: string,
): Promise<void> {
  if (rules.length === 0) return;
  const values: unknown[] = [];
  const tuples = rules.map((rule, index) => {
    const offset = index * 7;
    values.push(
      ruleSetId,
      rule.itemId,
      rule.buttonName,
      rule.drinkName,
      rule.classification,
      `Imported from ${sourceFilename}; source rows=${rule.sourceRowCount}`,
      sourceSha256,
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7})`;
  });
  await client.query(
    `
      INSERT INTO public.dunn_hot_cold_rules (
        rule_set_id,
        item_id,
        button_name,
        drink_name,
        classification,
        notes,
        source_sha256
      )
      VALUES ${tuples.join(", ")}
    `,
    values,
  );
}

export async function publishDunnHotColdRules(
  inspection: DunnHotColdWorkbookInspection,
  input: Pick<CliOptions, "version" | "label" | "effectiveStartDate">,
): Promise<{ ruleSetId: number; created: boolean; version: string }> {
  const version =
    input.version?.trim() || `workbook-${inspection.contentHash.slice(0, 12)}`;
  const label =
    input.label?.trim() ||
    `Dunn hot/cold mapping from ${inspection.sourceFilename}`;
  const effectiveStartDate = input.effectiveStartDate?.trim();
  if (!effectiveStartDate || !isIsoDate(effectiveStartDate)) {
    throw new Error(
      "A valid effective start date is required to publish rules",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('dunn_hot_cold_rules_publish'))",
    );
    const existing = await client.query<{
      id: string;
      version: string;
      label: string;
      status: "draft" | "published" | "superseded";
      effective_start_date: string;
      effective_end_date: string | null;
      source_filename: string;
      source_sha256: string;
    }>(
      `
        SELECT id::text, version, label, status,
               effective_start_date::text,
               effective_end_date::text,
               source_filename,
               source_sha256
        FROM public.dunn_hot_cold_rule_sets
        WHERE content_hash = $1
        LIMIT 1
      `,
      [inspection.contentHash],
    );
    if (existing.rows[0]) {
      const row = existing.rows[0];
      const mismatches: string[] = [];
      if (row.status !== "published") {
        mismatches.push(`status is ${row.status}, not published`);
      }
      if (row.version !== version) mismatches.push("version differs");
      if (row.label !== label) mismatches.push("label differs");
      if (
        String(row.effective_start_date).slice(0, 10) !== effectiveStartDate
      ) {
        mismatches.push("effective start date differs");
      }
      if (row.effective_end_date != null) {
        mismatches.push("effective end date differs");
      }
      if (row.source_filename !== inspection.sourceFilename) {
        mismatches.push("source filename differs");
      }
      if (row.source_sha256 !== inspection.sourceSha256) {
        mismatches.push("source file hash differs");
      }
      if (mismatches.length > 0) {
        throw new Error(
          `Existing Dunn hot/cold rule content cannot be reused: ${mismatches.join(
            "; ",
          )}`,
        );
      }
      await client.query("COMMIT");
      return {
        ruleSetId: Number(row.id),
        created: false,
        version: row.version,
      };
    }

    const inserted = await client.query<{ id: string }>(
      `
        INSERT INTO public.dunn_hot_cold_rule_sets (
          version,
          label,
          status,
          content_hash,
          effective_start_date,
          source_filename,
          source_sha256
        )
        VALUES ($1, $2, 'draft', $3, $4::date, $5, $6)
        RETURNING id::text
      `,
      [
        version,
        label,
        inspection.contentHash,
        effectiveStartDate,
        inspection.sourceFilename,
        inspection.sourceSha256,
      ],
    );
    const ruleSetId = Number(inserted.rows[0]?.id);
    if (!Number.isSafeInteger(ruleSetId) || ruleSetId <= 0) {
      throw new Error("Database did not return a valid rule-set ID");
    }

    for (let index = 0; index < inspection.rules.length; index += BATCH_SIZE) {
      await insertRuleBatch(
        client,
        ruleSetId,
        inspection.rules.slice(index, index + BATCH_SIZE),
        inspection.sourceFilename,
        inspection.sourceSha256,
      );
    }

    const storedCount = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM public.dunn_hot_cold_rules WHERE rule_set_id = $1",
      [ruleSetId],
    );
    if (Number(storedCount.rows[0]?.count) !== inspection.rules.length) {
      throw new Error("Stored rule count does not match inspected workbook");
    }

    await client.query(
      `
        UPDATE public.dunn_hot_cold_rule_sets
        SET status = 'superseded'
        WHERE status = 'published'
          AND id <> $1
      `,
      [ruleSetId],
    );
    await client.query(
      `
        UPDATE public.dunn_hot_cold_rule_sets
        SET status = 'published', published_at = NOW()
        WHERE id = $1
      `,
      [ruleSetId],
    );
    await client.query("COMMIT");
    return { ruleSetId, created: true, version };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  assertSafeTarget(options);
  const inspection = await inspectDunnHotColdWorkbook(options.sourcePath);
  console.log(
    JSON.stringify(
      {
        mode: options.apply ? "apply" : "dry-run",
        sourceFilename: inspection.sourceFilename,
        sourceSha256: inspection.sourceSha256,
        contentHash: inspection.contentHash,
        sourceRows: inspection.sourceRowCount,
        parentRows: inspection.parentRowCount,
        mappingRows: inspection.mappingRowCount,
        exactRules: inspection.rules.length,
        reviewCandidateCount: inspection.reviewCandidates.length,
        reviewCandidates: inspection.reviewCandidates,
        counts: inspection.counts,
      },
      null,
      2,
    ),
  );

  if (!options.apply) {
    console.log("Dry run only. Re-run with --apply to publish this rule set.");
    return;
  }

  const result = await publishDunnHotColdRules(inspection, options);
  console.log(
    JSON.stringify(
      {
        status: result.created ? "published" : "already_imported",
        ruleSetId: result.ruleSetId,
        version: result.version,
      },
      null,
      2,
    ),
  );
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(
        "[dunn-hot-cold-rules] failed",
        error instanceof Error ? error.message : String(error),
      );
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
