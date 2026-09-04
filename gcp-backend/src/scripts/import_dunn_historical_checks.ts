import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

import type { Pool } from "pg";

import {
  DUNN_HISTORICAL_SOURCE_SYSTEM,
  parseDunnHistoricalCheck,
  parseDunnHistoricalReceipt,
  reconcileDunnHistoricalParent,
  type CanonicalDunnHistoricalCheck,
  type CanonicalDunnHistoricalReceipt,
} from "../services/dunn/dunnHistoricalCheckImport";

const BRAND_KEY = "dunn_brothers";
const DEFAULT_MANIFEST_PATH = path.resolve(
  __dirname,
  "../../../scratch/dunn_historical_checks/raw/s3-manifest.json",
);
const DEFAULT_BATCH_SIZE = 500;
const HASH = /^[0-9a-f]{64}$/;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const CHECK_KEY =
  /^raw\/historical_data\/dunn_brothers\/checks\/(\d{4}-(?:0[1-9]|1[0-2]))\.ndjson$/;
const RECEIPT_KEY =
  /^raw\/historical_data\/dunn_brothers\/items_raw\/(\d{4}-(?:0[1-9]|1[0-2]))\.ndjson$/;
const EXPECTED_SOURCE_STORE_IDS = new Set([
  "2",
  "6",
  "7",
  "20",
  "22",
  "23",
  "29",
  "31",
  "33",
  "41",
  "42",
  "47",
  "51",
  "52",
  "65",
  "71",
  "92",
  "94",
  "97",
  "109",
  "110",
  "120",
  "144",
  "150",
  "152",
  "159",
  "160",
  "171",
  "177",
  "186",
  "190",
  "199",
  "208",
  "217",
  "219",
  "220",
  "221",
  "225",
  "227",
  "232",
  "235",
  "236",
  "237",
  "238",
  "239",
  "241",
  "247",
  "248",
  "249",
  "250",
  "251",
  "252",
  "253",
]);

type JsonObject = Record<string, unknown>;

type ImportOptions = {
  manifestPath: string;
  months: string[];
  all: boolean;
  dryRun: boolean;
  batchSize: number;
  allowProduction: boolean;
};

type ManifestObject = {
  key: string;
  etag: string | null;
  versionId: string | null;
  sourceBytes: number;
  lastModified: string | null;
  localFile: string;
  sha256: string;
  lineCount: number;
  downloadedAt: string;
};

type DownloadManifest = {
  schemaVersion: number;
  bucket: string;
  objects: ManifestObject[];
};

type SourcePair = {
  month: string;
  checks: ManifestObject;
  receipts: ManifestObject;
};

type ParentCheck = Pick<
  CanonicalDunnHistoricalCheck,
  | "sourceStoreId"
  | "sourceCheckId"
  | "businessDate"
  | "checkNumber"
  | "referenceNumber"
  | "amountDueCents"
  | "amountPaidCents"
  | "netSalesCents"
>;

type MonthPreflight = {
  month: string;
  startDate: string;
  endDate: string;
  sourceStoreIds: string[];
  checkRows: number;
  receiptRows: number;
  importedCheckRows: number;
  importedReceiptRows: number;
  quarantinedCheckRows: number;
  quarantinedReceiptRows: number;
  checksWithoutReceipts: number;
  unverifiableReceiptTotals: number;
  refundReceiptTotalExceptions: number;
  nonRefundReceiptTotalExceptions: number;
  receiptBytes: number;
  maxReceiptBytes: number;
};

type ImportCounts = {
  inserted: number;
  updated: number;
  processed: number;
  missing?: number;
};

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function argumentValue(argv: string[], index: number, label: string): string {
  const value = argv[index + 1]?.trim();
  if (!value || value.startsWith("--")) {
    throw new Error(`${label} requires a value`);
  }
  return value;
}

export function parseImportOptions(argv: string[]): ImportOptions {
  const options: ImportOptions = {
    manifestPath: DEFAULT_MANIFEST_PATH,
    months: [],
    all: false,
    dryRun: false,
    batchSize: DEFAULT_BATCH_SIZE,
    allowProduction: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--manifest") {
      options.manifestPath = path.resolve(argumentValue(argv, index, arg));
      index += 1;
    } else if (arg === "--month") {
      const month = argumentValue(argv, index, arg);
      if (!MONTH.test(month)) throw new Error("--month must use YYYY-MM");
      options.months.push(month);
      index += 1;
    } else if (arg === "--all") {
      options.all = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--allow-production") {
      options.allowProduction = true;
    } else if (arg === "--batch-size") {
      const raw = argumentValue(argv, index, arg);
      if (!/^[1-9]\d*$/.test(raw)) {
        throw new Error("--batch-size must be a positive integer");
      }
      options.batchSize = Number(raw);
      if (
        !Number.isSafeInteger(options.batchSize) ||
        options.batchSize > 2_000
      ) {
        throw new Error("--batch-size cannot exceed 2000");
      }
      index += 1;
    } else if (arg === "--help") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (options.all && options.months.length > 0) {
    throw new Error("Use either --all or --month, not both");
  }
  if (!options.all && options.months.length === 0) {
    throw new Error("Select at least one --month, or use --all");
  }
  options.months = [...new Set(options.months)].sort();
  return options;
}

function printUsage(): void {
  console.log(`
Validate or import directly downloaded Dunn QU historical checks.

Usage:
  npm run dunn:historical-checks:validate -- --month 2025-12
  npm run dunn:historical-checks:import:staging -- --month 2025-12
  npm run dunn:historical-checks:import:staging -- --all

Options:
  --manifest <path>   Download manifest (default: ignored scratch directory)
  --month <YYYY-MM>   Import one month; repeat to select multiple months
  --all               Import every complete month in the manifest
  --dry-run           Validate source and joins without connecting to Postgres
  --batch-size <n>    Database batch size, 1-2000 (default: 500)
  --allow-production  Required in addition to APP_ENV=production for a production import
  --help              Show this help
`);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} must be a nonempty string`);
  }
  return value;
}

function nonnegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error(`${label} must be a nonnegative safe integer`);
  }
  return Number(value);
}

function validateManifestObject(value: unknown, index: number): ManifestObject {
  if (!isObject(value))
    throw new Error(`manifest.objects[${index}] is invalid`);
  const key = requiredString(value.key, `manifest.objects[${index}].key`);
  const localFile = requiredString(
    value.localFile,
    `manifest.objects[${index}].localFile`,
  );
  const sha256 = requiredString(
    value.sha256,
    `manifest.objects[${index}].sha256`,
  );
  if (!HASH.test(sha256)) {
    throw new Error(`manifest.objects[${index}].sha256 is invalid`);
  }
  const optionalString = (candidate: unknown): string | null =>
    typeof candidate === "string" && candidate.trim() ? candidate : null;
  return {
    key,
    etag: optionalString(value.etag),
    versionId: optionalString(value.versionId),
    sourceBytes: nonnegativeInteger(
      value.sourceBytes,
      `manifest.objects[${index}].sourceBytes`,
    ),
    lastModified: optionalString(value.lastModified),
    localFile,
    sha256,
    lineCount: nonnegativeInteger(
      value.lineCount,
      `manifest.objects[${index}].lineCount`,
    ),
    downloadedAt: requiredString(
      value.downloadedAt,
      `manifest.objects[${index}].downloadedAt`,
    ),
  };
}

async function loadManifest(manifestPath: string): Promise<DownloadManifest> {
  const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  if (!isObject(parsed) || parsed.schemaVersion !== 1) {
    throw new Error("Download manifest schemaVersion must be 1");
  }
  if (!Array.isArray(parsed.objects)) {
    throw new Error("Download manifest objects must be an array");
  }
  return {
    schemaVersion: 1,
    bucket: requiredString(parsed.bucket, "manifest.bucket"),
    objects: parsed.objects.map(validateManifestObject),
  };
}

function selectSourcePairs(
  manifest: DownloadManifest,
  options: ImportOptions,
): SourcePair[] {
  const checks = new Map<string, ManifestObject>();
  const receipts = new Map<string, ManifestObject>();
  for (const object of manifest.objects) {
    const checkMatch = CHECK_KEY.exec(object.key);
    const receiptMatch = RECEIPT_KEY.exec(object.key);
    const target = checkMatch ? checks : receiptMatch ? receipts : null;
    const month = checkMatch?.[1] ?? receiptMatch?.[1];
    if (!target || !month) continue;
    if (target.has(month)) throw new Error(`Duplicate ${month} source object`);
    target.set(month, object);
  }
  const available = [...new Set([...checks.keys(), ...receipts.keys()])].sort();
  const selected = options.all ? available : options.months;
  if (selected.length === 0) throw new Error("Manifest has no source months");
  return selected.map((month) => {
    const check = checks.get(month);
    const receipt = receipts.get(month);
    if (!check || !receipt) {
      throw new Error(`${month} requires both checks and items_raw objects`);
    }
    return { month, checks: check, receipts: receipt };
  });
}

function safeLocalPath(manifestPath: string, localFile: string): string {
  const root = path.dirname(path.resolve(manifestPath));
  const resolved = path.resolve(root, localFile);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Manifest localFile escapes its directory: ${localFile}`);
  }
  return resolved;
}

async function inspectFile(filePath: string): Promise<{
  bytes: number;
  sha256: string;
  lineCount: number;
}> {
  const file = await stat(filePath);
  if (!file.isFile()) throw new Error(`${filePath} is not a regular file`);
  const hash = createHash("sha256");
  let bytes = 0;
  let newlines = 0;
  let finalByte: number | null = null;
  for await (const rawChunk of createReadStream(filePath)) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    hash.update(chunk);
    bytes += chunk.length;
    let position = -1;
    while ((position = chunk.indexOf(0x0a, position + 1)) !== -1) {
      newlines += 1;
    }
    if (chunk.length > 0) finalByte = chunk[chunk.length - 1];
  }
  return {
    bytes,
    sha256: hash.digest("hex"),
    lineCount: bytes === 0 ? 0 : newlines + (finalByte === 0x0a ? 0 : 1),
  };
}

async function verifySourceObject(
  manifestPath: string,
  object: ManifestObject,
): Promise<string> {
  const filePath = safeLocalPath(manifestPath, object.localFile);
  const actual = await inspectFile(filePath);
  if (actual.bytes !== object.sourceBytes) {
    throw new Error(`${object.key} byte count differs from its manifest`);
  }
  if (actual.lineCount !== object.lineCount) {
    throw new Error(`${object.key} line count differs from its manifest`);
  }
  if (actual.sha256 !== object.sha256) {
    throw new Error(`${object.key} SHA-256 differs from its manifest`);
  }
  return filePath;
}

async function forEachNdjsonRow(
  filePath: string,
  callback: (row: JsonObject, lineNumber: number) => Promise<void> | void,
): Promise<number> {
  const input = createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber += 1;
    if (!line.trim())
      throw new Error(`${path.basename(filePath)}:${lineNumber} is blank`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(
        `${path.basename(filePath)}:${lineNumber} is invalid JSON`,
      );
    }
    if (!isObject(parsed)) {
      throw new Error(
        `${path.basename(filePath)}:${lineNumber} must be an object`,
      );
    }
    try {
      await callback(parsed, lineNumber);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${path.basename(filePath)}:${lineNumber}: ${message}`);
    }
  }
  return lineNumber;
}

function identity(value: {
  sourceStoreId: string;
  businessDate: string;
  sourceCheckId: string;
}): string {
  return `${value.sourceStoreId}\u001f${value.businessDate}\u001f${value.sourceCheckId}`;
}

function validateEnvelope(
  row: JsonObject,
  month: string,
  kind: "checks" | "receipts",
  lineNumber: number,
): void {
  if (row._month !== month) {
    throw new Error(`${kind} ${month}:${lineNumber} has a different _month`);
  }
  if (kind === "receipts" && row._type !== "check_ticket_raw") {
    throw new Error(`${kind} ${month}:${lineNumber} has an unexpected _type`);
  }
}

async function preflightMonth(
  pair: SourcePair,
  manifestPath: string,
): Promise<MonthPreflight> {
  const checkPath = await verifySourceObject(manifestPath, pair.checks);
  const receiptPath = await verifySourceObject(manifestPath, pair.receipts);
  const parents = new Map<string, ParentCheck>();
  const stores = new Set<string>();
  let checkRows = 0;
  let receiptRows = 0;
  let quarantinedCheckRows = 0;
  let quarantinedReceiptRows = 0;
  let startDate: string | null = null;
  let endDate: string | null = null;

  await forEachNdjsonRow(checkPath, (row, lineNumber) => {
    checkRows += 1;
    validateEnvelope(row, pair.month, "checks", lineNumber);
    const check = parseDunnHistoricalCheck(row);
    if (!check.businessDate.startsWith(`${pair.month}-`)) {
      throw new Error(
        `checks ${pair.month}:${lineNumber} date is outside its month`,
      );
    }
    if (check.excludedAsLab) {
      quarantinedCheckRows += 1;
      return;
    }
    if (!EXPECTED_SOURCE_STORE_IDS.has(check.sourceStoreId)) {
      throw new Error(
        `checks ${pair.month}:${lineNumber} has an unknown store key`,
      );
    }
    if (!check.qa.grossEqualsNetPlusDiscounts) {
      throw new Error(
        `checks ${pair.month}:${lineNumber} fails gross = net + discounts`,
      );
    }
    if (!check.qa.paidEqualsDuePlusTips) {
      throw new Error(
        `checks ${pair.month}:${lineNumber} fails paid = due + tips`,
      );
    }
    const key = identity(check);
    if (parents.has(key)) {
      throw new Error(
        `checks ${pair.month}:${lineNumber} has a duplicate CheckId identity`,
      );
    }
    // Keep only the fields needed for the receipt join. The largest source
    // months contain hundreds of thousands of checks, so retaining the full
    // parsed source projection here would needlessly increase heap usage.
    parents.set(key, {
      sourceStoreId: check.sourceStoreId,
      sourceCheckId: check.sourceCheckId,
      businessDate: check.businessDate,
      checkNumber: check.checkNumber,
      referenceNumber: check.referenceNumber,
      amountDueCents: check.amountDueCents,
      amountPaidCents: check.amountPaidCents,
      netSalesCents: check.netSalesCents,
    });
    stores.add(check.sourceStoreId);
    startDate =
      startDate === null || check.businessDate < startDate
        ? check.businessDate
        : startDate;
    endDate =
      endDate === null || check.businessDate > endDate
        ? check.businessDate
        : endDate;
  });

  const importedCheckRows = parents.size;
  let importedReceiptRows = 0;
  let unverifiableReceiptTotals = 0;
  let refundReceiptTotalExceptions = 0;
  let nonRefundReceiptTotalExceptions = 0;
  let receiptBytes = 0;
  let maxReceiptBytes = 0;
  await forEachNdjsonRow(receiptPath, (row, lineNumber) => {
    receiptRows += 1;
    validateEnvelope(row, pair.month, "receipts", lineNumber);
    const receipt = parseDunnHistoricalReceipt(row);
    if (!receipt.businessDate.startsWith(`${pair.month}-`)) {
      throw new Error(
        `receipts ${pair.month}:${lineNumber} date is outside its month`,
      );
    }
    if (receipt.excludedAsLab) {
      quarantinedReceiptRows += 1;
      return;
    }
    if (!EXPECTED_SOURCE_STORE_IDS.has(receipt.sourceStoreId)) {
      throw new Error(
        `receipts ${pair.month}:${lineNumber} has an unknown store key`,
      );
    }
    const key = identity(receipt);
    const check = parents.get(key);
    if (!check) {
      throw new Error(
        `receipts ${pair.month}:${lineNumber} is duplicated or has no parent check`,
      );
    }
    const reconciliation = reconcileDunnHistoricalParent(check, receipt);
    if (
      !reconciliation.identityMatches ||
      !reconciliation.locationMatches ||
      !reconciliation.dateMatches ||
      !reconciliation.checkNumberMatches ||
      !reconciliation.referenceNumberMatches
    ) {
      throw new Error(
        `receipts ${pair.month}:${lineNumber} parent fields differ from its check`,
      );
    }
    if (reconciliation.receiptTotalEqualsAmountDue === null) {
      unverifiableReceiptTotals += 1;
    } else if (!reconciliation.receiptTotalEqualsAmountDue) {
      if (BigInt(check.netSalesCents) < 0n) refundReceiptTotalExceptions += 1;
      else nonRefundReceiptTotalExceptions += 1;
    }
    const bytes = Buffer.byteLength(receipt.receiptText, "utf8");
    receiptBytes += bytes;
    maxReceiptBytes = Math.max(maxReceiptBytes, bytes);
    importedReceiptRows += 1;
    // Deleting reconciled parents keeps memory bounded and makes a duplicate
    // receipt fail on its second occurrence.
    parents.delete(key);
  });

  // The historical items_raw export is incomplete in some months. Checks are
  // still authoritative and importable; the detail API returns receipt=null
  // for these explicitly counted gaps.
  const checksWithoutReceipts = parents.size;
  if (
    checkRows !== pair.checks.lineCount ||
    receiptRows !== pair.receipts.lineCount
  ) {
    throw new Error(`${pair.month} parsed row count differs from its manifest`);
  }
  if (startDate === null || endDate === null) {
    throw new Error(`${pair.month} contains no importable check rows`);
  }

  return {
    month: pair.month,
    startDate,
    endDate,
    sourceStoreIds: [...stores].sort(
      (left, right) => Number(left) - Number(right),
    ),
    checkRows,
    receiptRows,
    importedCheckRows,
    importedReceiptRows,
    quarantinedCheckRows,
    quarantinedReceiptRows,
    checksWithoutReceipts,
    unverifiableReceiptTotals,
    refundReceiptTotalExceptions,
    nonRefundReceiptTotalExceptions,
    receiptBytes,
    maxReceiptBytes,
  };
}

function sourceManifestMetadata(
  manifest: DownloadManifest,
  object: ManifestObject,
  summary: MonthPreflight,
): JsonObject {
  return {
    bucket: manifest.bucket,
    key: object.key,
    etag: object.etag,
    versionId: object.versionId,
    bytes: object.sourceBytes,
    lineCount: object.lineCount,
    downloadedAt: object.downloadedAt,
    sourceLastModified: object.lastModified,
    month: summary.month,
    qa: {
      importableChecks: summary.importedCheckRows,
      importableReceipts: summary.importedReceiptRows,
      quarantinedChecks: summary.quarantinedCheckRows,
      quarantinedReceipts: summary.quarantinedReceiptRows,
      checksWithoutReceipts: summary.checksWithoutReceipts,
      unverifiableReceiptTotals: summary.unverifiableReceiptTotals,
      refundReceiptTotalExceptions: summary.refundReceiptTotalExceptions,
      nonRefundReceiptTotalExceptions: summary.nonRefundReceiptTotalExceptions,
      sanitizedReceiptBytes: summary.receiptBytes,
      maxSanitizedReceiptBytes: summary.maxReceiptBytes,
    },
  };
}

async function beginImportRun(input: {
  pool: Pool;
  manifest: DownloadManifest;
  object: ManifestObject;
  kind: "checks" | "receipts";
  summary: MonthPreflight;
}): Promise<{ runId: string; completed: boolean }> {
  const existing = await input.pool.query<{
    id: string;
    status: string;
    started_at: Date | string;
  }>(
    `
      SELECT id::text, status, started_at
      FROM public.dunn_historical_check_import_runs
      WHERE brand_key = $1
        AND source_system = $2
        AND source_kind = $3
        AND source_object_key = $4
        AND source_object_sha256 = $5
      LIMIT 1
    `,
    [
      BRAND_KEY,
      DUNN_HISTORICAL_SOURCE_SYSTEM,
      input.kind,
      input.object.key,
      input.object.sha256,
    ],
  );
  const found = existing.rows[0];
  if (found?.status === "completed") {
    return { runId: found.id, completed: true };
  }
  if (found?.status === "loading") {
    throw new Error(`${input.object.key} already has a loading import run`);
  }
  const metadata = sourceManifestMetadata(
    input.manifest,
    input.object,
    input.summary,
  );
  if (found) {
    const reset = await input.pool.query<{ id: string }>(
      `
        UPDATE public.dunn_historical_check_import_runs
        SET target_start_date = $2::date,
            target_end_date = $3::date,
            status = 'loading',
            manifest = $4::jsonb,
            source_row_count = $5,
            inserted_record_count = 0,
            updated_record_count = 0,
            quarantined_record_count = 0,
            failed_record_count = 0,
            started_at = now(),
            source_extracted_at = $6::timestamptz,
            finished_at = NULL,
            error_text = NULL
        WHERE id = $1::bigint
        RETURNING id::text
      `,
      [
        found.id,
        input.summary.startDate,
        input.summary.endDate,
        JSON.stringify(metadata),
        input.object.lineCount,
        input.object.downloadedAt,
      ],
    );
    return { runId: reset.rows[0].id, completed: false };
  }
  const inserted = await input.pool.query<{ id: string }>(
    `
      INSERT INTO public.dunn_historical_check_import_runs (
        brand_key,
        source_system,
        source_kind,
        source_object_key,
        source_object_version,
        source_object_sha256,
        target_start_date,
        target_end_date,
        manifest,
        source_row_count,
        source_extracted_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7::date, $8::date, $9::jsonb, $10,
        $11::timestamptz
      )
      RETURNING id::text
    `,
    [
      BRAND_KEY,
      DUNN_HISTORICAL_SOURCE_SYSTEM,
      input.kind,
      input.object.key,
      input.object.versionId,
      input.object.sha256,
      input.summary.startDate,
      input.summary.endDate,
      JSON.stringify(metadata),
      input.object.lineCount,
      input.object.downloadedAt,
    ],
  );
  return { runId: inserted.rows[0].id, completed: false };
}

async function finishImportRun(input: {
  pool: Pool;
  runId: string;
  inserted: number;
  updated: number;
  quarantined: number;
}): Promise<void> {
  await input.pool.query(
    `
      UPDATE public.dunn_historical_check_import_runs
      SET status = 'completed',
          inserted_record_count = $2,
          updated_record_count = $3,
          quarantined_record_count = $4,
          failed_record_count = 0,
          finished_at = now(),
          error_text = NULL
      WHERE id = $1::bigint
    `,
    [input.runId, input.inserted, input.updated, input.quarantined],
  );
}

async function failImportRun(pool: Pool, runId: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  await pool.query(
    `
      UPDATE public.dunn_historical_check_import_runs
      SET status = 'failed',
          failed_record_count = 1,
          finished_at = now(),
          error_text = left($2, 4000)
      WHERE id = $1::bigint
    `,
    [runId, message],
  );
}

async function loadStoreMap(pool: Pool): Promise<Map<string, string>> {
  const result = await pool.query<{ id: string; store_key: string }>(
    `
      SELECT id::text, store_key
      FROM public.stores
      WHERE brand_key = $1
    `,
    [BRAND_KEY],
  );
  return new Map(result.rows.map((row) => [row.store_key, row.id]));
}

async function upsertCheckBatch(
  pool: Pool,
  runId: string,
  rows: Array<CanonicalDunnHistoricalCheck & { storeId: string }>,
): Promise<ImportCounts> {
  if (rows.length === 0) return { inserted: 0, updated: 0, processed: 0 };
  const result = await pool.query<{
    inserted: string;
    updated: string;
    processed: string;
  }>(
    `
      WITH input AS MATERIALIZED (
        SELECT *
        FROM jsonb_to_recordset($1::jsonb) AS value (
          "sourceStoreId" text,
          "sourceCheckId" text,
          "storeId" bigint,
          "businessDate" date,
          "referenceNumber" text,
          "checkNumber" text,
          "status" text,
          "checkTimestamp" timestamp,
          "terminalName" text,
          "orderTypeName" text,
          "orderChannelName" text,
          "itemsSoldCount" integer,
          "grossSalesCents" bigint,
          "discountsCents" bigint,
          "netSalesCents" bigint,
          "taxesCents" bigint,
          "serviceChargesCents" bigint,
          "tipsCents" bigint,
          "amountDueCents" bigint,
          "amountPaidCents" bigint,
          "sourceRecordSha256" text
        )
      ),
      existing AS MATERIALIZED (
        SELECT COUNT(*)::bigint AS count
        FROM public.dunn_historical_checks historical_check
        INNER JOIN input
          ON historical_check.brand_key = $2
         AND historical_check.source_system = $3
         AND historical_check.source_store_id = input."sourceStoreId"
         AND historical_check.business_date = input."businessDate"
         AND historical_check.source_check_id = input."sourceCheckId"
      ),
      upserted AS (
        INSERT INTO public.dunn_historical_checks (
          brand_key, source_system, source_store_id, source_check_id, store_id,
          business_date, reference_number, check_number, status, check_ts,
          terminal_name, order_type_name, order_channel_name, items_sold_count,
          gross_sales_cents, discounts_cents, net_sales_cents, taxes_cents,
          service_charges_cents, tips_cents, amount_due_cents,
          amount_paid_cents, source_record_sha256, first_import_run_id,
          last_import_run_id
        )
        SELECT
          $2, $3, input."sourceStoreId", input."sourceCheckId",
          input."storeId", input."businessDate", input."referenceNumber",
          input."checkNumber", input."status", input."checkTimestamp",
          input."terminalName", input."orderTypeName",
          input."orderChannelName", input."itemsSoldCount",
          input."grossSalesCents", input."discountsCents",
          input."netSalesCents", input."taxesCents",
          input."serviceChargesCents", input."tipsCents",
          input."amountDueCents", input."amountPaidCents",
          input."sourceRecordSha256", $4::bigint, $4::bigint
        FROM input
        ON CONFLICT (
          brand_key, source_system, source_store_id, business_date,
          source_check_id
        ) DO UPDATE SET
          store_id = EXCLUDED.store_id,
          reference_number = EXCLUDED.reference_number,
          check_number = EXCLUDED.check_number,
          status = EXCLUDED.status,
          check_ts = EXCLUDED.check_ts,
          terminal_name = EXCLUDED.terminal_name,
          order_type_name = EXCLUDED.order_type_name,
          order_channel_name = EXCLUDED.order_channel_name,
          items_sold_count = EXCLUDED.items_sold_count,
          gross_sales_cents = EXCLUDED.gross_sales_cents,
          discounts_cents = EXCLUDED.discounts_cents,
          net_sales_cents = EXCLUDED.net_sales_cents,
          taxes_cents = EXCLUDED.taxes_cents,
          service_charges_cents = EXCLUDED.service_charges_cents,
          tips_cents = EXCLUDED.tips_cents,
          amount_due_cents = EXCLUDED.amount_due_cents,
          amount_paid_cents = EXCLUDED.amount_paid_cents,
          source_record_sha256 = EXCLUDED.source_record_sha256,
          last_import_run_id = EXCLUDED.last_import_run_id,
          last_seen_at = now()
        RETURNING 1
      )
      SELECT
        ((SELECT COUNT(*) FROM input) - (SELECT count FROM existing))::text AS inserted,
        (SELECT count FROM existing)::text AS updated,
        (SELECT COUNT(*) FROM upserted)::text AS processed
    `,
    [JSON.stringify(rows), BRAND_KEY, DUNN_HISTORICAL_SOURCE_SYSTEM, runId],
  );
  const counts = result.rows[0];
  return {
    inserted: Number(counts.inserted),
    updated: Number(counts.updated),
    processed: Number(counts.processed),
  };
}

async function upsertReceiptBatch(
  pool: Pool,
  runId: string,
  rows: Array<CanonicalDunnHistoricalReceipt & { storeId: string }>,
): Promise<ImportCounts> {
  if (rows.length === 0)
    return { inserted: 0, updated: 0, processed: 0, missing: 0 };
  const result = await pool.query<{
    inserted: string;
    updated: string;
    processed: string;
    missing: string;
  }>(
    `
      WITH input AS MATERIALIZED (
        SELECT *
        FROM jsonb_to_recordset($1::jsonb) AS value (
          "sourceStoreId" text,
          "sourceCheckId" text,
          "storeId" bigint,
          "businessDate" date,
          "receiptPayload" jsonb,
          "payloadSchemaVersion" integer,
          "receiptText" text,
          "textSanitizerVersion" text,
          "sourcePayloadSha256" text
        )
      ),
      resolved AS MATERIALIZED (
        SELECT input.*, historical_check.id AS historical_check_id
        FROM input
        INNER JOIN public.dunn_historical_checks historical_check
          ON historical_check.brand_key = $2
         AND historical_check.source_system = $3
         AND historical_check.source_store_id = input."sourceStoreId"
         AND historical_check.business_date = input."businessDate"
         AND historical_check.source_check_id = input."sourceCheckId"
         AND historical_check.store_id = input."storeId"
      ),
      existing AS MATERIALIZED (
        SELECT COUNT(*)::bigint AS count
        FROM public.dunn_historical_check_receipts receipt
        INNER JOIN resolved
          ON receipt.historical_check_id = resolved.historical_check_id
      ),
      upserted AS (
        INSERT INTO public.dunn_historical_check_receipts (
          historical_check_id, brand_key, store_id, receipt_payload,
          payload_schema_version, receipt_text, text_sanitizer_version,
          source_payload_sha256, first_import_run_id, last_import_run_id
        )
        SELECT
          resolved.historical_check_id, $2, resolved."storeId",
          resolved."receiptPayload", resolved."payloadSchemaVersion",
          resolved."receiptText", resolved."textSanitizerVersion",
          resolved."sourcePayloadSha256", $4::bigint, $4::bigint
        FROM resolved
        ON CONFLICT (historical_check_id) DO UPDATE SET
          brand_key = EXCLUDED.brand_key,
          store_id = EXCLUDED.store_id,
          receipt_payload = EXCLUDED.receipt_payload,
          payload_schema_version = EXCLUDED.payload_schema_version,
          receipt_text = EXCLUDED.receipt_text,
          text_sanitizer_version = EXCLUDED.text_sanitizer_version,
          source_payload_sha256 = EXCLUDED.source_payload_sha256,
          last_import_run_id = EXCLUDED.last_import_run_id,
          last_seen_at = now()
        RETURNING 1
      )
      SELECT
        ((SELECT COUNT(*) FROM resolved) - (SELECT count FROM existing))::text AS inserted,
        (SELECT count FROM existing)::text AS updated,
        (SELECT COUNT(*) FROM upserted)::text AS processed,
        ((SELECT COUNT(*) FROM input) - (SELECT COUNT(*) FROM resolved))::text AS missing
    `,
    [JSON.stringify(rows), BRAND_KEY, DUNN_HISTORICAL_SOURCE_SYSTEM, runId],
  );
  const counts = result.rows[0];
  return {
    inserted: Number(counts.inserted),
    updated: Number(counts.updated),
    processed: Number(counts.processed),
    missing: Number(counts.missing),
  };
}

async function importCheckObject(input: {
  pool: Pool;
  manifestPath: string;
  object: ManifestObject;
  month: string;
  runId: string;
  storeMap: Map<string, string>;
  batchSize: number;
}): Promise<ImportCounts> {
  const filePath = safeLocalPath(input.manifestPath, input.object.localFile);
  const total: ImportCounts = { inserted: 0, updated: 0, processed: 0 };
  let batch: Array<CanonicalDunnHistoricalCheck & { storeId: string }> = [];
  const flush = async () => {
    const counts = await upsertCheckBatch(input.pool, input.runId, batch);
    total.inserted += counts.inserted;
    total.updated += counts.updated;
    total.processed += counts.processed;
    batch = [];
  };
  await forEachNdjsonRow(filePath, async (row, lineNumber) => {
    validateEnvelope(row, input.month, "checks", lineNumber);
    const check = parseDunnHistoricalCheck(row);
    if (check.excludedAsLab) return;
    const storeId = input.storeMap.get(check.sourceStoreId);
    if (!storeId)
      throw new Error(
        `No target database store maps source #${check.sourceStoreId}`,
      );
    batch.push({ ...check, storeId });
    if (batch.length >= input.batchSize) await flush();
  });
  if (batch.length > 0) await flush();
  return total;
}

async function importReceiptObject(input: {
  pool: Pool;
  manifestPath: string;
  object: ManifestObject;
  month: string;
  runId: string;
  storeMap: Map<string, string>;
  batchSize: number;
}): Promise<ImportCounts> {
  const filePath = safeLocalPath(input.manifestPath, input.object.localFile);
  const total: ImportCounts = {
    inserted: 0,
    updated: 0,
    processed: 0,
    missing: 0,
  };
  let batch: Array<CanonicalDunnHistoricalReceipt & { storeId: string }> = [];
  const flush = async () => {
    const counts = await upsertReceiptBatch(input.pool, input.runId, batch);
    total.inserted += counts.inserted;
    total.updated += counts.updated;
    total.processed += counts.processed;
    total.missing = (total.missing ?? 0) + (counts.missing ?? 0);
    batch = [];
  };
  await forEachNdjsonRow(filePath, async (row, lineNumber) => {
    validateEnvelope(row, input.month, "receipts", lineNumber);
    const receipt = parseDunnHistoricalReceipt(row);
    if (receipt.excludedAsLab) return;
    const storeId = input.storeMap.get(receipt.sourceStoreId);
    if (!storeId)
      throw new Error(
        `No target database store maps source #${receipt.sourceStoreId}`,
      );
    batch.push({ ...receipt, storeId });
    if (batch.length >= input.batchSize) await flush();
  });
  if (batch.length > 0) await flush();
  if ((total.missing ?? 0) > 0) {
    throw new Error(
      `${total.missing} receipts could not resolve a parent check`,
    );
  }
  return total;
}

async function importPair(input: {
  pool: Pool;
  manifest: DownloadManifest;
  manifestPath: string;
  pair: SourcePair;
  summary: MonthPreflight;
  storeMap: Map<string, string>;
  batchSize: number;
}): Promise<void> {
  for (const sourceStoreId of input.summary.sourceStoreIds) {
    if (!input.storeMap.has(sourceStoreId)) {
      throw new Error(
        `Target database has no Dunn store row for source #${sourceStoreId}`,
      );
    }
  }

  const checkRun = await beginImportRun({
    pool: input.pool,
    manifest: input.manifest,
    object: input.pair.checks,
    kind: "checks",
    summary: input.summary,
  });
  if (checkRun.completed) {
    console.log(`${input.pair.month} checks already imported; no-op.`);
  } else {
    try {
      const counts = await importCheckObject({
        pool: input.pool,
        manifestPath: input.manifestPath,
        object: input.pair.checks,
        month: input.pair.month,
        runId: checkRun.runId,
        storeMap: input.storeMap,
        batchSize: input.batchSize,
      });
      if (counts.processed !== input.summary.importedCheckRows) {
        throw new Error("Imported check count differs from preflight");
      }
      await finishImportRun({
        pool: input.pool,
        runId: checkRun.runId,
        inserted: counts.inserted,
        updated: counts.updated,
        quarantined: input.summary.quarantinedCheckRows,
      });
      console.log(
        `${input.pair.month} checks: ${counts.inserted} inserted, ${counts.updated} updated.`,
      );
    } catch (error) {
      await failImportRun(input.pool, checkRun.runId, error);
      throw error;
    }
  }

  const receiptRun = await beginImportRun({
    pool: input.pool,
    manifest: input.manifest,
    object: input.pair.receipts,
    kind: "receipts",
    summary: input.summary,
  });
  if (receiptRun.completed) {
    console.log(`${input.pair.month} receipts already imported; no-op.`);
    return;
  }
  try {
    const counts = await importReceiptObject({
      pool: input.pool,
      manifestPath: input.manifestPath,
      object: input.pair.receipts,
      month: input.pair.month,
      runId: receiptRun.runId,
      storeMap: input.storeMap,
      batchSize: input.batchSize,
    });
    if (counts.processed !== input.summary.importedReceiptRows) {
      throw new Error("Imported receipt count differs from preflight");
    }
    await finishImportRun({
      pool: input.pool,
      runId: receiptRun.runId,
      inserted: counts.inserted,
      updated: counts.updated,
      quarantined: input.summary.quarantinedReceiptRows,
    });
    console.log(
      `${input.pair.month} receipts: ${counts.inserted} inserted, ${counts.updated} updated.`,
    );
  } catch (error) {
    await failImportRun(input.pool, receiptRun.runId, error);
    throw error;
  }
}

async function main(): Promise<void> {
  const options = parseImportOptions(process.argv.slice(2));
  const manifest = await loadManifest(options.manifestPath);
  const pairs = selectSourcePairs(manifest, options);
  console.log(
    `Preflighting ${pairs.length} complete source month(s) directly from local S3 downloads.`,
  );

  const summaries: MonthPreflight[] = [];
  for (const pair of pairs) {
    const summary = await preflightMonth(pair, options.manifestPath);
    summaries.push(summary);
    console.log(
      `${pair.month}: ${summary.importedCheckRows} checks, ${summary.importedReceiptRows} receipts, ` +
        `${summary.checksWithoutReceipts} without receipts, ` +
        `${summary.quarantinedCheckRows + summary.quarantinedReceiptRows} lab row(s) quarantined, ` +
        `${summary.unverifiableReceiptTotals} legacy receipt total(s) unavailable, ` +
        `${summary.refundReceiptTotalExceptions} refund and ` +
        `${summary.nonRefundReceiptTotalExceptions} other receipt total exception(s).`,
    );
  }

  if (options.dryRun) {
    console.log(
      "Validation complete; no database connection or write occurred.",
    );
    return;
  }
  const targetEnvironment = String(process.env.APP_ENV ?? "")
    .trim()
    .toLowerCase();
  if (targetEnvironment === "production" && !options.allowProduction) {
    throw new Error(
      "Production import requires the explicit --allow-production flag",
    );
  }
  if (!new Set(["staging", "production"]).has(targetEnvironment)) {
    throw new Error(
      "Database import requires APP_ENV=staging or APP_ENV=production",
    );
  }

  const { pool } = await import("../config/db");
  try {
    const storeMap = await loadStoreMap(pool);
    for (let index = 0; index < pairs.length; index += 1) {
      await importPair({
        pool,
        manifest,
        manifestPath: options.manifestPath,
        pair: pairs[index],
        summary: summaries[index],
        storeMap,
        batchSize: options.batchSize,
      });
    }
  } finally {
    await pool.end();
  }
  console.log(`${targetEnvironment} historical check import complete.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
