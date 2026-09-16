import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, resolve } from "node:path";

import ExcelJS from "exceljs";
import type { PoolClient } from "pg";

import { pool } from "../config/db";
import { loadEnvironment } from "../config/loadEnvironment";
import {
  lockDunnDailyReportReference,
  refreshDunnDailyStoreSalesWithinTransaction,
} from "../services/dunn/dunnDailyStoreSalesRefresh.service";

const BRAND_KEY = "dunn_brothers";
const SOURCE_SHEET = "Daily Sales Source Data";
const SUMMARY_SHEET = "Summary - Sales vF";
const BATCH_SIZE = 500;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ALLOWED_UNMAPPED_LOCATION_KEYS = new Set([
  "label:headquarters-lab",
  "label:huntsville-lab",
]);

type RawWorkbookRow = {
  sourceRowNumber: number;
  sourceLocation: string;
  sourceLocationKey: string;
  storeNumber: number | null;
  businessDate: string;
  netSales: string;
  transCount: number;
  isComp: boolean;
};

export type InspectedDunnWorkbook = {
  filePath: string;
  sourceFilename: string;
  sourceSha256: string;
  reportAsOf: string;
  comparisonStartDate: string;
  comparisonThroughDate: string;
  rows: RawWorkbookRow[];
};

type MappedWorkbookRow = RawWorkbookRow & {
  storeId: number | null;
  mappingStatus: "mapped" | "unmapped";
};

type CompRosterMismatch = {
  storeId: number;
  storeNumber: number;
  databaseComp: boolean;
  workbookComp: boolean;
};

type MappedWorkbookResult = {
  rows: MappedWorkbookRow[];
  compRosterMismatches: CompRosterMismatch[];
};

type WorkbookSourceCoverage = {
  sourceBackedMappedStoreDays: number;
  zeroValueWorkbookOnlyStoreDays: number;
};

type WorkbookImportManifest = {
  schemaVersion: 1;
  normalizedSha256: string;
  mappedStoreDays: number;
  mappedStoreCount: number;
  duplicateMappedRows: number;
  sourceBackedMappedStoreDays: number;
  zeroValueWorkbookOnlyStoreDays: number;
  mappedNetSales: string;
  mappedTransactions: number;
  compMappedRows: number;
  compStoreCount: number;
  compNetSales: string;
  compTransactions: number;
  unmappedLocationCount: number;
  unmappedNetSales: string;
  unmappedTransactions: number;
  compRosterMismatches: Array<Omit<CompRosterMismatch, "storeId">>;
};

type ImportOptions = {
  dryRun: boolean;
  allowProduction: boolean;
  allowRollback: boolean;
  syncCompRoster: boolean;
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

function requiredText(value: unknown, label: string): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`${label} is blank`);
  return text;
}

function excelDateToYmd(value: unknown, label: string): string {
  const unwrapped = unwrapCellValue(value as ExcelJS.CellValue);
  if (unwrapped instanceof Date && Number.isFinite(unwrapped.valueOf())) {
    return unwrapped.toISOString().slice(0, 10);
  }
  if (typeof unwrapped === "number" && Number.isFinite(unwrapped)) {
    const milliseconds = Math.round((unwrapped - 25_569) * 86_400_000);
    return new Date(milliseconds).toISOString().slice(0, 10);
  }
  const text = String(unwrapped ?? "").trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      return text;
    }
  }
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (usMatch) {
    const year = Number(usMatch[3]) + (usMatch[3]?.length === 2 ? 2000 : 0);
    const month = Number(usMatch[1]);
    const day = Number(usMatch[2]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      return date.toISOString().slice(0, 10);
    }
  }
  throw new Error(`${label} is not a supported Excel date`);
}

function decimalToCents(value: unknown, label: string): number {
  const unwrapped = unwrapCellValue(value as ExcelJS.CellValue);
  if (unwrapped == null) throw new Error(`${label} is blank`);
  const normalized =
    typeof unwrapped === "string"
      ? unwrapped.replace(/[$,\s]/g, "")
      : unwrapped;
  if (normalized === "") throw new Error(`${label} is blank`);
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label} must be a nonnegative number`);
  }
  return Math.round((parsed + Number.EPSILON) * 100);
}

function nonnegativeInteger(value: unknown, label: string): number {
  const unwrapped = unwrapCellValue(value as ExcelJS.CellValue);
  if (unwrapped == null) throw new Error(`${label} is blank`);
  const normalized = String(unwrapped).replace(/[,\s]/g, "");
  if (normalized === "") throw new Error(`${label} is blank`);
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a nonnegative integer`);
  }
  return parsed;
}

function slug(value: string): string {
  const normalized = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) throw new Error(`cannot normalize location: ${value}`);
  return normalized;
}

function parseLocation(
  value: unknown,
  label: string,
): {
  sourceLocation: string;
  sourceLocationKey: string;
  storeNumber: number | null;
} {
  const sourceLocation = requiredText(
    unwrapCellValue(value as ExcelJS.CellValue),
    label,
  );
  const match = /^0*(\d+)\s+/.exec(sourceLocation);
  if (!match) {
    return {
      sourceLocation,
      sourceLocationKey: `label:${slug(sourceLocation)}`,
      storeNumber: null,
    };
  }
  const storeNumber = Number(match[1]);
  if (!Number.isSafeInteger(storeNumber) || storeNumber <= 0) {
    throw new Error(`${label} has an invalid store number`);
  }
  return {
    sourceLocation,
    sourceLocationKey: `store:${storeNumber}`,
    storeNumber,
  };
}

function parseCompIndicator(value: ExcelJS.CellValue, label: string): boolean {
  let indicatorValue: unknown = unwrapCellValue(value);
  if (
    value != null &&
    typeof value === "object" &&
    "formula" in value &&
    !("result" in value)
  ) {
    const formula = String(value.formula ?? "");
    if (
      !/^IFERROR\(INDEX\('Summary - Sales vF'!\$B\$\d+:\$B\$\d+,MATCH\(DSRData\[\[#This Row\],\[Location\]\],'Summary - Sales vF'!\$D\$\d+:\$D\$\d+,0\)\),""\)$/.test(
        formula,
      )
    ) {
      throw new Error(`${label} has an unsupported uncached formula`);
    }
    // ExcelJS omits the cached result for this formula's blank (non-comp)
    // value. Populated comp rows carry the same formula plus result: "Comp".
    indicatorValue = "";
  }
  const compIndicator = String(indicatorValue ?? "").trim();
  if (compIndicator !== "" && compIndicator !== "Comp") {
    throw new Error(
      `${label} has unsupported comp indicator: ${compIndicator}`,
    );
  }
  return compIndicator === "Comp";
}

async function sha256File(filePath: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return digest.digest("hex");
}

function assertHeaders(sheet: ExcelJS.Worksheet): void {
  const expected = [
    [1, "Location"],
    [2, "Net Sales"],
    [3, "Check Count"],
    [4, "Date"],
    [12, "Comp Indicator"],
  ] as const;
  for (const [column, header] of expected) {
    const actual = String(
      unwrapCellValue(sheet.getCell(1, column).value) ?? "",
    ).trim();
    if (actual !== header) {
      throw new Error(
        `${SOURCE_SHEET} column ${column} must be ${header}; received ${actual || "blank"}`,
      );
    }
  }
}

export async function inspectDunnWorkbook(
  inputPath: string,
): Promise<InspectedDunnWorkbook> {
  const filePath = resolve(inputPath);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const summary = workbook.getWorksheet(SUMMARY_SHEET);
  const source = workbook.getWorksheet(SOURCE_SHEET);
  if (!summary) throw new Error(`missing worksheet: ${SUMMARY_SHEET}`);
  if (!source) throw new Error(`missing worksheet: ${SOURCE_SHEET}`);
  assertHeaders(source);

  const reportAsOf = excelDateToYmd(
    summary.getCell("D1").value,
    `${SUMMARY_SHEET}!D1`,
  );
  const comparisonThroughDate = excelDateToYmd(
    summary.getCell("D2").value,
    `${SUMMARY_SHEET}!D2`,
  );
  const comparisonStartDate = excelDateToYmd(
    summary.getCell("D5").value,
    `${SUMMARY_SHEET}!D5`,
  );
  if (
    comparisonStartDate > comparisonThroughDate ||
    comparisonThroughDate >= reportAsOf
  ) {
    throw new Error("workbook comparison dates are inconsistent");
  }
  const expectedComparisonThrough = new Date(`${reportAsOf}T00:00:00.000Z`);
  expectedComparisonThrough.setUTCDate(
    expectedComparisonThrough.getUTCDate() - 364,
  );
  if (
    comparisonThroughDate !==
    expectedComparisonThrough.toISOString().slice(0, 10)
  ) {
    throw new Error(
      "workbook comparison date must be exactly 52 weeks before the report date",
    );
  }

  const rows: RawWorkbookRow[] = [];
  source.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const locationValue = unwrapCellValue(row.getCell(1).value);
    const dateValue = unwrapCellValue(row.getCell(4).value);
    if (locationValue == null && dateValue == null) return;
    const businessDate = excelDateToYmd(
      row.getCell(4).value,
      `${SOURCE_SHEET}!D${rowNumber}`,
    );
    if (
      businessDate < comparisonStartDate ||
      businessDate > comparisonThroughDate
    ) {
      return;
    }
    const location = parseLocation(
      row.getCell(1).value,
      `${SOURCE_SHEET}!A${rowNumber}`,
    );
    const netSalesCents = decimalToCents(
      row.getCell(2).value,
      `${SOURCE_SHEET}!B${rowNumber}`,
    );
    rows.push({
      sourceRowNumber: rowNumber,
      ...location,
      businessDate,
      netSales: (netSalesCents / 100).toFixed(2),
      transCount: nonnegativeInteger(
        row.getCell(3).value,
        `${SOURCE_SHEET}!C${rowNumber}`,
      ),
      isComp: parseCompIndicator(
        row.getCell(12).value,
        `${SOURCE_SHEET}!L${rowNumber}`,
      ),
    });
  });
  if (rows.length === 0) throw new Error("workbook has no comparison rows");
  const comparisonDates = new Set(rows.map((row) => row.businessDate));
  if (
    !comparisonDates.has(comparisonStartDate) ||
    !comparisonDates.has(comparisonThroughDate)
  ) {
    throw new Error(
      "workbook rows do not cover both ends of the comparison window",
    );
  }
  const unexpectedUnmappedLocations = new Set(
    rows
      .filter(
        (row) =>
          row.storeNumber == null &&
          !ALLOWED_UNMAPPED_LOCATION_KEYS.has(row.sourceLocationKey),
      )
      .map((row) => row.sourceLocation),
  );
  if (unexpectedUnmappedLocations.size > 0) {
    throw new Error(
      `unexpected unnumbered workbook locations: ${[
        ...unexpectedUnmappedLocations,
      ]
        .sort()
        .join(", ")}`,
    );
  }

  const sourceSha256 = await sha256File(filePath);
  if (!SHA256_PATTERN.test(sourceSha256)) {
    throw new Error("workbook SHA-256 is invalid");
  }
  return {
    filePath,
    sourceFilename: basename(filePath),
    sourceSha256,
    reportAsOf,
    comparisonStartDate,
    comparisonThroughDate,
    rows,
  };
}

async function mapRows(
  client: PoolClient,
  rows: RawWorkbookRow[],
  lockStores: boolean,
): Promise<MappedWorkbookResult> {
  const result = await client.query<{
    id: string | number;
    store_number: string | number;
    comp: boolean;
  }>(
    `
      SELECT
        id,
        COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0')::int AS store_number,
        comp
      FROM public.stores
      WHERE brand_key = $1
        AND store_key ~ '^[0-9]+$'
      ${lockStores ? "FOR UPDATE" : ""}
    `,
    [BRAND_KEY],
  );
  const storeByNumber = new Map<number, { id: number; comp: boolean }>();
  for (const row of result.rows) {
    const storeNumber = Number(row.store_number);
    const storeId = Number(row.id);
    if (!Number.isSafeInteger(storeId) || storeId <= 0) {
      throw new Error(`Dunn store ${storeNumber} has an invalid database id`);
    }
    if (storeByNumber.has(storeNumber)) {
      throw new Error(
        `multiple Dunn stores normalize to workbook store number ${storeNumber}`,
      );
    }
    storeByNumber.set(storeNumber, { id: storeId, comp: row.comp });
  }
  const missingNumberedStores = new Set<number>();
  const workbookCompByStore = new Map<number, boolean>();
  for (const row of rows) {
    if (row.storeNumber == null) continue;
    const existing = workbookCompByStore.get(row.storeNumber);
    if (existing != null && existing !== row.isComp) {
      throw new Error(
        `workbook has inconsistent comp indicators for store ${row.storeNumber}`,
      );
    }
    workbookCompByStore.set(row.storeNumber, row.isComp);
  }
  const mapped = rows.map<MappedWorkbookRow>((row) => {
    const store =
      row.storeNumber == null
        ? null
        : (storeByNumber.get(row.storeNumber) ?? null);
    const storeId = store?.id ?? null;
    if (row.storeNumber != null && storeId == null) {
      missingNumberedStores.add(row.storeNumber);
    }
    return {
      ...row,
      storeId,
      mappingStatus: storeId == null ? "unmapped" : "mapped",
    };
  });
  if (missingNumberedStores.size > 0) {
    throw new Error(
      `numbered workbook stores are missing from public.stores: ${[
        ...missingNumberedStores,
      ]
        .sort((left, right) => left - right)
        .join(", ")}`,
    );
  }
  const compRosterMismatches = [...workbookCompByStore.entries()]
    .flatMap<CompRosterMismatch>(([storeNumber, workbookComp]) => {
      const store = storeByNumber.get(storeNumber);
      if (!store || store.comp === workbookComp) return [];
      return [
        {
          storeId: store.id,
          storeNumber,
          databaseComp: store.comp,
          workbookComp,
        },
      ];
    })
    .sort((left, right) => left.storeNumber - right.storeNumber);
  return { rows: mapped, compRosterMismatches };
}

function sumNetSales(rows: MappedWorkbookRow[]): string {
  const cents = rows.reduce(
    (total, row) => total + Math.round(Number(row.netSales) * 100),
    0,
  );
  return (cents / 100).toFixed(2);
}

export function buildDunnWorkbookImportManifest(
  rows: MappedWorkbookRow[],
  sourceCoverage: WorkbookSourceCoverage,
  compRosterMismatches: CompRosterMismatch[] = [],
): WorkbookImportManifest {
  const mapped = rows.filter((row) => row.mappingStatus === "mapped");
  const unmapped = rows.filter((row) => row.mappingStatus === "unmapped");
  const comp = mapped.filter((row) => row.isComp);
  const mappedStoreDays = new Set(
    mapped.map((row) => `${row.sourceLocationKey}\u0000${row.businessDate}`),
  );
  const normalized = rows
    .map((row) =>
      [
        row.sourceRowNumber,
        row.sourceLocationKey,
        row.storeNumber ?? "",
        row.mappingStatus,
        row.businessDate,
        row.netSales,
        row.transCount,
        row.isComp ? 1 : 0,
      ].join("|"),
    )
    .join("\n");
  if (
    sourceCoverage.sourceBackedMappedStoreDays +
      sourceCoverage.zeroValueWorkbookOnlyStoreDays !==
    mappedStoreDays.size
  ) {
    throw new Error(
      "workbook source coverage does not match mapped store-days",
    );
  }

  return {
    schemaVersion: 1,
    normalizedSha256: createHash("sha256").update(normalized).digest("hex"),
    mappedStoreDays: mappedStoreDays.size,
    mappedStoreCount: new Set(mapped.map((row) => row.sourceLocationKey)).size,
    duplicateMappedRows: mapped.length - mappedStoreDays.size,
    sourceBackedMappedStoreDays: sourceCoverage.sourceBackedMappedStoreDays,
    zeroValueWorkbookOnlyStoreDays:
      sourceCoverage.zeroValueWorkbookOnlyStoreDays,
    mappedNetSales: sumNetSales(mapped),
    mappedTransactions: mapped.reduce(
      (total, row) => total + row.transCount,
      0,
    ),
    compMappedRows: comp.length,
    compStoreCount: new Set(comp.map((row) => row.sourceLocationKey)).size,
    compNetSales: sumNetSales(comp),
    compTransactions: comp.reduce((total, row) => total + row.transCount, 0),
    unmappedLocationCount: new Set(unmapped.map((row) => row.sourceLocationKey))
      .size,
    unmappedNetSales: sumNetSales(unmapped),
    unmappedTransactions: unmapped.reduce(
      (total, row) => total + row.transCount,
      0,
    ),
    compRosterMismatches: compRosterMismatches.map(
      ({ storeNumber, databaseComp, workbookComp }) => ({
        storeNumber,
        databaseComp,
        workbookComp,
      }),
    ),
  };
}

async function analyzeSourceCoverage(
  client: PoolClient,
  rows: MappedWorkbookRow[],
): Promise<WorkbookSourceCoverage> {
  const keyByStoreDate = new Map<
    string,
    {
      store_id: number;
      store_number: number;
      business_date: string;
      has_nonzero: boolean;
    }
  >();
  for (const row of rows) {
    if (row.storeId == null || row.storeNumber == null) continue;
    const key = `${row.storeId}\u0000${row.businessDate}`;
    const existing = keyByStoreDate.get(key);
    const hasNonzero = row.netSales !== "0.00" || row.transCount !== 0;
    if (existing) existing.has_nonzero ||= hasNonzero;
    else {
      keyByStoreDate.set(key, {
        store_id: row.storeId,
        store_number: row.storeNumber,
        business_date: row.businessDate,
        has_nonzero: hasNonzero,
      });
    }
  }
  if (keyByStoreDate.size === 0) {
    return {
      sourceBackedMappedStoreDays: 0,
      zeroValueWorkbookOnlyStoreDays: 0,
    };
  }

  const result = await client.query<{
    store_number: string | number;
    business_date: string;
    has_nonzero: boolean;
  }>(
    `
      WITH workbook_keys AS (
        SELECT
          input.store_id,
          input.store_number,
          input.business_date,
          input.has_nonzero
        FROM jsonb_to_recordset($2::jsonb) AS input(
          store_id bigint,
          store_number integer,
          business_date date,
          has_nonzero boolean
        )
      )
      SELECT
        keys.store_number,
        keys.business_date::text,
        keys.has_nonzero
      FROM workbook_keys keys
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.plum_daily_store_sales scraped
        WHERE scraped.brand_key = $1
          AND scraped.store_id = keys.store_id
          AND scraped.business_date = keys.business_date
      )
        AND NOT EXISTS (
          SELECT 1
          FROM public.dunn_check_daily_store_sales checked
          WHERE checked.brand_key = $1
            AND checked.store_id = keys.store_id
            AND checked.business_date = keys.business_date
        )
      ORDER BY keys.store_number, keys.business_date
    `,
    [BRAND_KEY, JSON.stringify([...keyByStoreDate.values()])],
  );
  const nonzeroMissing = result.rows.filter((row) => row.has_nonzero);
  if (nonzeroMissing.length > 0) {
    const examples = nonzeroMissing
      .slice(0, 10)
      .map((row) => `#${row.store_number} on ${row.business_date}`)
      .join(", ");
    throw new Error(
      `${nonzeroMissing.length} nonzero workbook store-days have neither a Plum nor check source row and cannot be reconciled safely; examples: ${examples}`,
    );
  }
  return {
    sourceBackedMappedStoreDays: keyByStoreDate.size - result.rows.length,
    zeroValueWorkbookOnlyStoreDays: result.rows.length,
  };
}

async function syncCompRoster(
  client: PoolClient,
  mismatches: CompRosterMismatch[],
): Promise<void> {
  if (mismatches.length === 0) return;
  const result = await client.query(
    `
      UPDATE public.stores stores
      SET
        comp = input.workbook_comp,
        updated_at = now()
      FROM jsonb_to_recordset($1::jsonb) AS input(
        store_id bigint,
        workbook_comp boolean
      )
      WHERE stores.id = input.store_id
        AND stores.brand_key = $2
        AND stores.comp IS DISTINCT FROM input.workbook_comp
    `,
    [
      JSON.stringify(
        mismatches.map(({ storeId, workbookComp }) => ({
          store_id: storeId,
          workbook_comp: workbookComp,
        })),
      ),
      BRAND_KEY,
    ],
  );
  if (result.rowCount !== mismatches.length) {
    throw new Error(
      `expected to synchronize ${mismatches.length} Dunn comp roster entries; updated ${result.rowCount ?? 0}`,
    );
  }
}

async function insertRows(
  client: PoolClient,
  batchId: number,
  rows: MappedWorkbookRow[],
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    const batch = rows.slice(offset, offset + BATCH_SIZE).map((row) => ({
      source_row_number: row.sourceRowNumber,
      source_location: row.sourceLocation,
      source_location_key: row.sourceLocationKey,
      store_id: row.storeId,
      mapping_status: row.mappingStatus,
      business_date: row.businessDate,
      net_sales: row.netSales,
      trans_count: row.transCount,
      is_comp: row.isComp,
    }));
    await client.query(
      `
        INSERT INTO public.dunn_daily_report_reference_rows (
          batch_id,
          brand_key,
          source_row_number,
          source_location,
          source_location_key,
          store_id,
          mapping_status,
          business_date,
          net_sales,
          trans_count,
          is_comp
        )
        SELECT
          $1::bigint,
          $2::text,
          input.source_row_number,
          input.source_location,
          input.source_location_key,
          input.store_id,
          input.mapping_status,
          input.business_date,
          input.net_sales,
          input.trans_count,
          input.is_comp
        FROM jsonb_to_recordset($3::jsonb) AS input(
          source_row_number integer,
          source_location text,
          source_location_key text,
          store_id bigint,
          mapping_status text,
          business_date date,
          net_sales numeric(18, 2),
          trans_count integer,
          is_comp boolean
        )
      `,
      [batchId, BRAND_KEY, JSON.stringify(batch)],
    );
  }
}

export async function importDunnWorkbook(
  inspected: InspectedDunnWorkbook,
  options: ImportOptions,
): Promise<{
  batchId: number | null;
  mappedRows: number;
  unmappedRows: number;
  refreshedRows: number;
  existing: boolean;
  manifest: WorkbookImportManifest;
}> {
  const client = await pool.connect();
  let mappedRows: MappedWorkbookRow[] = [];
  let batchId: number | null = null;
  let existing = false;
  let refreshedRows = 0;
  let transactionOpen = false;
  try {
    if (!options.dryRun) {
      await client.query("BEGIN");
      transactionOpen = true;
      await lockDunnDailyReportReference(client);
    }
    const mapping = await mapRows(client, inspected.rows, !options.dryRun);
    mappedRows = mapping.rows;
    const mappedCount = mappedRows.filter((row) => row.storeId != null).length;
    const unmappedCount = mappedRows.length - mappedCount;
    const sourceCoverage = await analyzeSourceCoverage(client, mappedRows);
    const manifest = buildDunnWorkbookImportManifest(
      mappedRows,
      sourceCoverage,
      mapping.compRosterMismatches,
    );
    if (options.dryRun) {
      return {
        batchId: null,
        mappedRows: mappedCount,
        unmappedRows: unmappedCount,
        refreshedRows: 0,
        existing: false,
        manifest,
      };
    }

    if (mapping.compRosterMismatches.length > 0 && !options.syncCompRoster) {
      throw new Error(
        `workbook comp indicators differ from public.stores for: ${mapping.compRosterMismatches
          .map(({ storeNumber }) => storeNumber)
          .join(
            ", ",
          )}; review the dry-run manifest and rerun with --sync-comp-roster to apply them atomically`,
      );
    }
    const active = await client.query<{
      id: string | number;
      report_as_of: string;
      comparison_start_date: string;
      comparison_through_date: string;
    }>(
      `
        SELECT
          id,
          report_as_of::text,
          comparison_start_date::text,
          comparison_through_date::text
        FROM public.dunn_daily_report_reference_batches
        WHERE brand_key = $1
          AND status = 'active'
        FOR UPDATE
      `,
      [BRAND_KEY],
    );
    const activeBatch = active.rows[0];
    if (
      activeBatch &&
      activeBatch.report_as_of > inspected.reportAsOf &&
      !options.allowRollback
    ) {
      throw new Error(
        `refusing to replace newer active workbook ${activeBatch.report_as_of} with ${inspected.reportAsOf} without --allow-rollback`,
      );
    }
    if (options.syncCompRoster) {
      await syncCompRoster(client, mapping.compRosterMismatches);
    }
    const prior = await client.query<{ id: string | number; status: string }>(
      `
        SELECT id, status
        FROM public.dunn_daily_report_reference_batches
        WHERE brand_key = $1
          AND source_sha256 = $2
        FOR UPDATE
      `,
      [BRAND_KEY, inspected.sourceSha256],
    );
    const priorBatch = prior.rows[0];
    if (priorBatch?.status === "active") {
      batchId = Number(priorBatch.id);
      existing = true;
      if (mapping.compRosterMismatches.length > 0) {
        await client.query(
          `
            UPDATE public.dunn_daily_report_reference_batches
            SET manifest = $2::jsonb, updated_at = now()
            WHERE id = $1
          `,
          [batchId, JSON.stringify(manifest)],
        );
      }
      refreshedRows = await refreshDunnDailyStoreSalesWithinTransaction(
        client,
        inspected.comparisonStartDate,
        inspected.comparisonThroughDate,
      );
      await client.query("COMMIT");
      transactionOpen = false;
    } else {
      if (priorBatch) {
        batchId = Number(priorBatch.id);
        await client.query(
          `DELETE FROM public.dunn_daily_report_reference_rows WHERE batch_id = $1`,
          [batchId],
        );
        await client.query(
          `
            UPDATE public.dunn_daily_report_reference_batches
            SET
              report_as_of = $2,
              comparison_start_date = $3,
              comparison_through_date = $4,
              source_filename = $5,
              source_sheet = $6,
              load_scope = 'full_snapshot',
              status = 'pending',
              manifest = $7::jsonb,
              source_row_count = $8,
              mapped_row_count = $9,
              unmapped_row_count = $10,
              imported_at = now(),
              activated_at = NULL,
              updated_at = now()
            WHERE id = $1
          `,
          [
            batchId,
            inspected.reportAsOf,
            inspected.comparisonStartDate,
            inspected.comparisonThroughDate,
            inspected.sourceFilename,
            SOURCE_SHEET,
            JSON.stringify(manifest),
            mappedRows.length,
            mappedCount,
            unmappedCount,
          ],
        );
      } else {
        const inserted = await client.query<{ id: string | number }>(
          `
            INSERT INTO public.dunn_daily_report_reference_batches (
              brand_key,
              report_as_of,
              comparison_start_date,
              comparison_through_date,
              source_filename,
              source_sha256,
              source_sheet,
              load_scope,
              status,
              manifest,
              source_row_count,
              mapped_row_count,
              unmapped_row_count
            )
            VALUES (
              $1, $2, $3, $4, $5, $6, $7,
              'full_snapshot', 'pending', $8::jsonb, $9, $10, $11
            )
            RETURNING id
          `,
          [
            BRAND_KEY,
            inspected.reportAsOf,
            inspected.comparisonStartDate,
            inspected.comparisonThroughDate,
            inspected.sourceFilename,
            inspected.sourceSha256,
            SOURCE_SHEET,
            JSON.stringify(manifest),
            mappedRows.length,
            mappedCount,
            unmappedCount,
          ],
        );
        batchId = Number(inserted.rows[0]?.id);
      }
      if (!Number.isSafeInteger(batchId) || Number(batchId) <= 0) {
        throw new Error("workbook import did not create a valid batch id");
      }
      await insertRows(client, Number(batchId), mappedRows);
      await client.query(
        `
          UPDATE public.dunn_daily_report_reference_batches
          SET status = 'superseded', updated_at = now()
          WHERE brand_key = $1
            AND status = 'active'
            AND id <> $2
        `,
        [BRAND_KEY, batchId],
      );
      await client.query(
        `
          UPDATE public.dunn_daily_report_reference_batches
          SET status = 'active', activated_at = now(), updated_at = now()
          WHERE id = $1
        `,
        [batchId],
      );
      const refreshStartDate = activeBatch
        ? activeBatch.comparison_start_date < inspected.comparisonStartDate
          ? activeBatch.comparison_start_date
          : inspected.comparisonStartDate
        : inspected.comparisonStartDate;
      const refreshEndDate = activeBatch
        ? activeBatch.comparison_through_date > inspected.comparisonThroughDate
          ? activeBatch.comparison_through_date
          : inspected.comparisonThroughDate
        : inspected.comparisonThroughDate;
      refreshedRows = await refreshDunnDailyStoreSalesWithinTransaction(
        client,
        refreshStartDate,
        refreshEndDate,
      );
      await client.query("COMMIT");
      transactionOpen = false;
    }

    return {
      batchId,
      mappedRows: mappedCount,
      unmappedRows: unmappedCount,
      refreshedRows,
      existing,
      manifest,
    };
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original import error if rollback also fails.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

function isEnabled(value: unknown): boolean {
  return ["1", "true", "yes", "y", "on"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
}

export function parseDunnWorkbookImportArgs(argv: string[]): {
  filePath: string;
  options: ImportOptions;
} {
  let dryRun = false;
  let allowProduction = false;
  let allowRollback = false;
  let syncCompRoster = false;
  const positional: string[] = [];
  for (const argument of argv) {
    if (argument === "--dry-run") dryRun = true;
    else if (argument === "--allow-production") allowProduction = true;
    else if (argument === "--allow-rollback") allowRollback = true;
    else if (argument === "--sync-comp-roster") syncCompRoster = true;
    else if (argument.startsWith("--")) {
      throw new Error(`unknown argument: ${argument}`);
    } else positional.push(argument);
  }
  if (positional.length !== 1) {
    throw new Error(
      "usage: import_dunn_daily_report_workbook.ts <workbook.xlsx> [--dry-run] [--allow-production] [--allow-rollback] [--sync-comp-roster]",
    );
  }
  return {
    filePath: positional[0] as string,
    options: { dryRun, allowProduction, allowRollback, syncCompRoster },
  };
}

export function assertDunnWorkbookImportEnvironment(
  environment: NodeJS.ProcessEnv,
  options: Pick<ImportOptions, "dryRun" | "allowProduction">,
): void {
  if (options.dryRun) return;
  const targetEnvironment = String(
    environment.APP_ENV ?? environment.NODE_ENV ?? "development",
  )
    .trim()
    .toLowerCase()
    .replace(/^prod$/, "production");
  const appProduction = isEnabled(environment.APP_PRODUCTION);

  if (targetEnvironment === "staging") {
    if (appProduction) {
      throw new Error("APP_PRODUCTION must be false for a staging import");
    }
    if (options.allowProduction) {
      throw new Error("--allow-production cannot be used with APP_ENV=staging");
    }
    return;
  }
  if (targetEnvironment === "production" || appProduction) {
    if (!options.allowProduction) {
      throw new Error(
        "production workbook imports require the explicit --allow-production flag",
      );
    }
    return;
  }
  throw new Error(
    "workbook imports require APP_ENV=staging or an explicitly authorized production import",
  );
}

async function main(): Promise<void> {
  loadEnvironment();
  const { filePath, options } = parseDunnWorkbookImportArgs(
    process.argv.slice(2),
  );
  assertDunnWorkbookImportEnvironment(process.env, options);
  const inspected = await inspectDunnWorkbook(filePath);
  const result = await importDunnWorkbook(inspected, options);
  process.stdout.write(
    `${JSON.stringify(
      {
        sourceFilename: inspected.sourceFilename,
        sourceSha256: inspected.sourceSha256,
        reportAsOf: inspected.reportAsOf,
        comparisonStartDate: inspected.comparisonStartDate,
        comparisonThroughDate: inspected.comparisonThroughDate,
        sourceRows: inspected.rows.length,
        ...result,
        dryRun: options.dryRun,
      },
      null,
      2,
    )}\n`,
  );
}

if (require.main === module) {
  main()
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
