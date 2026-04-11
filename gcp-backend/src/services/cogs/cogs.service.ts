import {
  createCogsItemCostVersion,
  deleteCogsMappingNote,
  getBrandStoreByIdNum,
  getBrandStoresByIdNums,
  getCogsItemDbPricing,
  getCogsItemMetricSummary,
  getCogsItemById,
  listMappingsByCogsItem,
  listCogsMappingNotes,
  listCogsItems,
  listMappedRowsForReview,
  listReviewCandidates,
  getStoreItemCogsMetrics,
  getStoreDayCogsMetrics,
  listUnmappedItemSales,
  normalizeButtonName,
  normalizeItemId,
  resetMappingsAndCogsFact,
  rebuildFactStoreDayItemCogs,
  upsertCogsMappingNote,
  upsertCogsPosItemMapping,
  type CogsMappingStatus,
  type DbCogsItemListRow,
  type DbCogsItemCost,
  type DbCogsItemDbPricingRow,
  type DbCogsMappingNote,
  type DbCogsMappedReviewRow,
  type DbCogsPosItemMap,
  type DbCogsReviewCandidateRow,
  type DbCogsItemMetricSummaryRow,
  type DbCogsStoreItemBreakdownRow,
  type DbCogsStoreDayByDayRow,
  type DbCogsStoreDayByStoreRow,
  type DbCogsStoreDaySummaryRow,
  type DbCogsUnmappedItemRow,
} from "../../repositories/cogs.repo";
import { runAthenaQuery } from "../athena/athena.service";

const DEFAULT_SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest";
const DEFAULT_CATALOG_VERSION = (
  process.env.COGS_DEFAULT_CATALOG_VERSION ?? "v1"
)
  .trim()
  .toLowerCase();
const SUPPORTED_CATALOG_VERSIONS = new Set(["v1", "v2"]);
const DEFAULT_LOOKBACK_DAYS = Number.parseInt(
  process.env.COGS_DEFAULT_LOOKBACK_DAYS ?? "30",
  10,
);
const DEFAULT_UNMAPPED_LIMIT = Number.parseInt(
  process.env.COGS_DEFAULT_UNMAPPED_LIMIT ?? "500",
  10,
);
const MAX_UNMAPPED_LIMIT = Number.parseInt(
  process.env.COGS_MAX_UNMAPPED_LIMIT ?? "5000",
  10,
);
const DEFAULT_ITEM_LIST_LIMIT = Number.parseInt(
  process.env.COGS_ITEM_LIST_LIMIT ?? "500",
  10,
);
const COGS_ATHENA_ITEMS_TABLE =
  process.env.COGS_ATHENA_ITEMS_TABLE ?? "gcp_bronze.plum_items_latest";
const DEFAULT_RECEIPT_EXAMPLE_LIMIT = Number.parseInt(
  process.env.COGS_RECEIPT_EXAMPLE_LIMIT ?? "3",
  10,
);
const MAX_RECEIPT_EXAMPLE_LIMIT = Number.parseInt(
  process.env.COGS_MAX_RECEIPT_EXAMPLE_LIMIT ?? "10",
  10,
);
const DEFAULT_MAPPING_NOTES_LIMIT = Number.parseInt(
  process.env.COGS_MAPPING_NOTES_LIMIT ?? "2000",
  10,
);

export type CogsUnmappedItem = {
  brandKey: string;
  sourceSystem: string;
  storeId: number;
  storeIdNum: number | null;
  storeName: string;
  itemId: string;
  buttonNameNorm: string;
  firstSeenDate: string;
  lastSeenDate: string;
  totalQtySold: number;
  totalNetSalesCents: number;
  rowCount: number;
};

export type CogsItemOption = {
  id: number;
  canonicalName: string;
  category: string | null;
  catalogVersion: string;
  isActive: boolean;
};

export type CogsReviewCandidate = {
  itemId: string;
  buttonNameNorm: string;
  firstSeenDate: string;
  lastSeenDate: string;
  totalQtySold: number;
  totalNetSalesCents: number;
  rowCount: number;
  distinctButtonCountForItemId: number;
  isZeroSales: boolean;
};

export type CogsMappedReviewRow = SavedCogsMapping & {
  totalQtySold: number;
  totalNetSalesCents: number;
};

export type CogsMappingNote = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  itemId: string | null;
  buttonNameNorm: string;
  note: string;
  updatedBy: number | null;
  updatedAt: string;
  createdAt: string;
};

export type CogsMappingReceiptExample = {
  receiptKey: string;
  businessDate: string;
  storeIdNum: number;
  storeName: string | null;
  matchedQty: number;
  matchedNetSalesCents: number;
  orderType: string | null;
  checkTs: string | null;
};

export type CogsReceiptLine = {
  itemId: string;
  buttonName: string;
  buttonNameNorm: string;
  qty: number;
  netSalesCents: number;
};

export type CogsReceiptRawRow = Record<string, string | null>;

export type CogsReceiptDetail = {
  receiptKey: string;
  businessDate: string;
  storeIdNum: number;
  storeName: string | null;
  orderType: string | null;
  checkTs: string | null;
  totalQty: number;
  totalNetSalesCents: number;
  lines: CogsReceiptLine[];
  rawRows: CogsReceiptRawRow[];
};

export type CogsStoreDayMetricSummary = {
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
};

export type CogsStoreDayByDay = {
  businessDate: string;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
};

export type CogsStoreDayByStore = {
  storeId: number;
  storeIdNum: number;
  storeName: string;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
};

export type CogsStoreDayMetricResponse = {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  summary: CogsStoreDayMetricSummary;
  byDay: CogsStoreDayByDay[];
  byStore: CogsStoreDayByStore[];
};

export type CogsStoreItemBreakdownRow = {
  storeId: number;
  storeIdNum: number;
  storeName: string;
  cogsItemId: number;
  cogsItemName: string;
  cogsItemCategory: string | null;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
  avgSalesCents: number | null;
  avgCostCents: number | null;
  grossMarginCents: number;
  grossMarginPct: number | null;
  dbSellingPriceCents: number | null;
  dbCostCents: number | null;
};

export type CogsStoreItemBreakdownResponse = {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNum: number;
  rows: CogsStoreItemBreakdownRow[];
};

export type CogsItemMetricSummary = {
  cogsItemId: number;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
  avgSalesCents: number | null;
  avgCostCents: number | null;
  dbSellingPriceCents: number | null;
  dbCostCents: number | null;
  grossMarginCents: number;
  grossMarginPct: number | null;
};

export type CogsItemMetricSummaryResponse = {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  cogsItemId: number;
  summary: CogsItemMetricSummary;
};

export type SavedCogsMapping = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  storeId: number | null;
  itemId: string | null;
  buttonName: string;
  buttonNameNorm: string;
  cogsItemId: number | null;
  status: CogsMappingStatus;
  confidence: number | null;
  firstSeenDate: string | null;
  lastSeenDate: string | null;
  reviewedBy: number | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SavedCogsItemCost = {
  id: number;
  cogsItemId: number;
  storeId: number | null;
  costCents: number;
  effectiveStart: string;
  effectiveEnd: string | null;
  source: string;
  notes: string | null;
  createdBy: number | null;
  createdAt: string;
};

export type RebuildCogsFactResult = {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  deletedRows: number;
  upsertedRows: number;
};

export type ResetCogsMappingsResult = {
  brandKey: string;
  sourceSystem: string;
  deletedMappings: number;
  deletedCogsFactRows: number;
};

export type LinkCogsMappingsResult = {
  brandKey: string;
  sourceSystemFrom: string;
  sourceSystemTo: string;
  sourceCogsItemId: number;
  targetCogsItemId: number;
  sourceRows: number;
  copiedRows: number;
};

export class CogsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CogsValidationError";
  }
}

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toYmd(d);
}

function yesterdayYmd(): string {
  const now = new Date();
  now.setUTCDate(now.getUTCDate() - 1);
  return toYmd(now);
}

function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value;
  }
  if (typeof value === "string") {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseNullableInt(value: unknown): number | null {
  const n = parseNullableNumber(value);
  if (n === null || !Number.isInteger(n)) return null;
  return n;
}

function toNullablePct(value: string | null): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function assertYmd(value: string, field: string): void {
  if (!isYmd(value)) {
    throw new CogsValidationError(`${field} must be YYYY-MM-DD`);
  }
}

function normalizeSourceSystem(raw: string | null | undefined): string {
  const value = String(raw ?? "").trim();
  return value.length > 0 ? value : DEFAULT_SOURCE_SYSTEM;
}

function normalizeSalesSourceSystem(
  raw: string | null | undefined,
  mappingSourceSystem: string,
): string {
  const value = String(raw ?? "").trim();
  return value.length > 0 ? value : mappingSourceSystem;
}

function sourceSystemToCatalogVersion(sourceSystem: string): string {
  const normalized = sourceSystem.trim().toLowerCase();
  if (normalized.endsWith("_v2") || normalized.includes("v2")) return "v2";
  return "v1";
}

function normalizeCatalogVersion(
  raw: string | null | undefined,
  sourceSystemFallback?: string | null,
): string {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();

  if (value.length > 0) {
    if (!SUPPORTED_CATALOG_VERSIONS.has(value)) {
      throw new CogsValidationError("catalogVersion must be one of: v1, v2");
    }
    return value;
  }

  if (sourceSystemFallback && sourceSystemFallback.trim().length > 0) {
    return sourceSystemToCatalogVersion(sourceSystemFallback);
  }

  if (SUPPORTED_CATALOG_VERSIONS.has(DEFAULT_CATALOG_VERSION)) {
    return DEFAULT_CATALOG_VERSION;
  }

  return "v1";
}

function toDisplayCogsItemName(
  canonicalName: string,
  catalogVersion?: string | null,
): string {
  if (!canonicalName) return canonicalName;

  const version = String(catalogVersion ?? "")
    .trim()
    .toLowerCase();
  if (!version) {
    return canonicalName.replace(/^v\d+::/i, "");
  }
  if (version === "v1") return canonicalName;

  const prefix = `${version}::`;
  if (canonicalName.toLowerCase().startsWith(prefix)) {
    return canonicalName.slice(prefix.length);
  }

  return canonicalName;
}

function coerceLimit(limit: number | null | undefined): number {
  const fallback =
    Number.isFinite(DEFAULT_UNMAPPED_LIMIT) && DEFAULT_UNMAPPED_LIMIT > 0
      ? DEFAULT_UNMAPPED_LIMIT
      : 500;

  if (limit === null || limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }

  const normalized = Math.trunc(limit);
  if (normalized <= 0) return fallback;

  const max =
    Number.isFinite(MAX_UNMAPPED_LIMIT) && MAX_UNMAPPED_LIMIT > 0
      ? MAX_UNMAPPED_LIMIT
      : 5000;

  return Math.min(normalized, max);
}

function coerceMinNetSalesCents(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 0;
  }
  const normalized = Math.trunc(value);
  if (normalized < 0) return 0;
  return normalized;
}

function coerceItemListLimit(limit: number | null | undefined): number {
  const fallback =
    Number.isFinite(DEFAULT_ITEM_LIST_LIMIT) && DEFAULT_ITEM_LIST_LIMIT > 0
      ? DEFAULT_ITEM_LIST_LIMIT
      : 500;

  if (limit === null || limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }

  const normalized = Math.trunc(limit);
  if (normalized <= 0) return fallback;

  return Math.min(normalized, 2000);
}

function coerceMappingNotesLimit(limit: number | null | undefined): number {
  const fallback =
    Number.isFinite(DEFAULT_MAPPING_NOTES_LIMIT) &&
    DEFAULT_MAPPING_NOTES_LIMIT > 0
      ? DEFAULT_MAPPING_NOTES_LIMIT
      : 2000;

  if (limit === null || limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }

  const normalized = Math.trunc(limit);
  if (normalized <= 0) return fallback;
  return Math.min(normalized, 10000);
}

type AthenaReceiptSourceConfig = {
  tableSql: string;
  brandExpr: string | null;
  partitionYyyymmExpr: string | null;
  businessDateExpr: string;
  storeIdNumExpr: string;
  receiptKeyExpr: string;
  itemIdExpr: string;
  buttonNameExpr: string;
  buttonNameNormExpr: string;
  qtyExpr: string;
  netSalesCentsExpr: string;
  orderTypeExpr: string;
  checkTsExpr: string;
};

let athenaReceiptSourceConfigCache: {
  tableRef: string;
  config: AthenaReceiptSourceConfig;
} | null = null;

function sanitizeAthenaIdentifier(value: string, field: string): string {
  const trimmed = String(value ?? "").trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    throw new CogsValidationError(
      `${field} contains unsupported characters: "${trimmed}"`,
    );
  }
  return trimmed;
}

function parseAthenaTableRef(raw: string): {
  schema: string;
  table: string;
  tableSql: string;
} {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    throw new CogsValidationError("COGS_ATHENA_ITEMS_TABLE is not configured");
  }

  const parts = trimmed.split(".").filter(Boolean);
  const fallbackSchema =
    process.env.ATHENA_DATABASE && process.env.ATHENA_DATABASE.trim()
      ? process.env.ATHENA_DATABASE.trim()
      : "gcp_bronze";

  const schemaRaw =
    parts.length >= 2 ? parts[parts.length - 2] : fallbackSchema;
  const tableRaw = parts.length >= 2 ? parts[parts.length - 1] : parts[0];

  const schema = sanitizeAthenaIdentifier(schemaRaw, "Athena table schema");
  const table = sanitizeAthenaIdentifier(tableRaw, "Athena table name");
  return {
    schema,
    table,
    tableSql: `${schema}.${table}`,
  };
}

function sqlString(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function coerceReceiptExampleLimit(limit: number | null | undefined): number {
  const fallback =
    Number.isFinite(DEFAULT_RECEIPT_EXAMPLE_LIMIT) &&
    DEFAULT_RECEIPT_EXAMPLE_LIMIT > 0
      ? Math.trunc(DEFAULT_RECEIPT_EXAMPLE_LIMIT)
      : 3;

  if (limit === null || limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }

  const normalized = Math.trunc(limit);
  if (normalized <= 0) return fallback;

  const max =
    Number.isFinite(MAX_RECEIPT_EXAMPLE_LIMIT) && MAX_RECEIPT_EXAMPLE_LIMIT > 0
      ? Math.trunc(MAX_RECEIPT_EXAMPLE_LIMIT)
      : 10;

  return Math.min(normalized, max);
}

function coerceReceiptExampleOffset(offset: number | null | undefined): number {
  if (offset === null || offset === undefined || !Number.isFinite(offset)) {
    return 0;
  }
  const normalized = Math.trunc(offset);
  if (normalized < 0) return 0;
  return normalized;
}

function toAthenaNumber(value: string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n;
}

function toAthenaInt(value: string | null | undefined): number {
  const n = toAthenaNumber(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toAthenaNullableString(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function pickFirstColumn(
  columns: Set<string>,
  candidates: string[],
): string | null {
  for (const candidate of candidates) {
    if (columns.has(candidate)) return candidate;
  }
  return null;
}

function normalizeStoreIdNumsForSql(storeIdNums: number[]): number[] {
  return [...new Set(storeIdNums)]
    .map((value) => Math.trunc(value))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
}

function yyyymmFromYmd(ymd: string): string {
  return String(ymd).slice(0, 7);
}

function yyyymmRange(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  const [startY, startM] = startDate.split("-").map(Number);
  const [endY, endM] = endDate.split("-").map(Number);

  if (
    !Number.isFinite(startY) ||
    !Number.isFinite(startM) ||
    !Number.isFinite(endY) ||
    !Number.isFinite(endM)
  ) {
    return out;
  }

  let y = startY;
  let m = startM;
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

async function resolveAthenaReceiptSourceConfig(): Promise<AthenaReceiptSourceConfig> {
  if (
    athenaReceiptSourceConfigCache &&
    athenaReceiptSourceConfigCache.tableRef === COGS_ATHENA_ITEMS_TABLE
  ) {
    return athenaReceiptSourceConfigCache.config;
  }

  const tableRef = parseAthenaTableRef(COGS_ATHENA_ITEMS_TABLE);
  const columnsSql = `
SELECT lower(column_name) AS column_name
FROM information_schema.columns
WHERE table_schema = ${sqlString(tableRef.schema)}
  AND table_name = ${sqlString(tableRef.table)}
`.trim();

  const columnRows = await runAthenaQuery(columnsSql);
  const columns = new Set<string>();
  for (const row of columnRows) {
    const rawValue =
      row.column_name ?? row.col_name ?? Object.values(row)[0] ?? null;
    const columnName = String(rawValue ?? "")
      .trim()
      .toLowerCase();
    if (columnName) {
      columns.add(sanitizeAthenaIdentifier(columnName, "Athena column name"));
    }
  }

  if (columns.size === 0) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} returned no columns`,
    );
  }

  const brandCol = pickFirstColumn(columns, [
    "restaurant",
    "brand_key",
    "brand",
  ]);
  const dateCol = pickFirstColumn(columns, ["busi_date", "business_date"]);
  const storeCol = pickFirstColumn(columns, [
    "site_id",
    "store_id",
    "location_id",
  ]);
  const itemIdCol = pickFirstColumn(columns, ["item_id", "menu_item_id"]);
  const buttonCol = pickFirstColumn(columns, [
    "button_name",
    "item_name",
    "menu_item_name",
  ]);
  const buttonNormCol = pickFirstColumn(columns, ["button_name_norm"]);
  const qtyCol = pickFirstColumn(columns, ["qty", "quantity", "item_qty"]);
  const amountCol = pickFirstColumn(columns, [
    "amount",
    "net_sales_cents",
    "net_amount_cents",
  ]);
  const yyyymmCol = pickFirstColumn(columns, ["yyyymm"]);
  const orderTypeCol = pickFirstColumn(columns, ["order_type"]);
  const checkTsCol = pickFirstColumn(columns, ["check_ts", "opened_time"]);
  const receiptKeyCols = [
    "check_id",
    "checkidenno",
    "check_iden_no",
    "check_num",
    "checknum",
    "order_num",
    "order_id",
  ].filter((candidate) => columns.has(candidate));

  if (!dateCol) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} does not expose a business date column`,
    );
  }
  if (!storeCol) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} does not expose a store identifier column`,
    );
  }
  if (!buttonCol) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} does not expose a button-name column`,
    );
  }
  if (!qtyCol || !amountCol) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} is missing qty/amount columns needed for receipt examples`,
    );
  }
  if (receiptKeyCols.length === 0) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} does not expose a check/receipt identifier column`,
    );
  }

  const config: AthenaReceiptSourceConfig = {
    tableSql: tableRef.tableSql,
    brandExpr: brandCol ? `LOWER(TRIM(CAST(${brandCol} AS varchar)))` : null,
    partitionYyyymmExpr: yyyymmCol ? `CAST(${yyyymmCol} AS varchar)` : null,
    businessDateExpr: `CAST(${dateCol} AS date)`,
    storeIdNumExpr: `TRY_CAST(COALESCE(NULLIF(REGEXP_REPLACE(CAST(${storeCol} AS varchar), '^0+', ''), ''), '0') AS integer)`,
    receiptKeyExpr: `COALESCE(${receiptKeyCols
      .map((column) => `NULLIF(TRIM(CAST(${column} AS varchar)), '')`)
      .join(", ")})`,
    itemIdExpr: itemIdCol
      ? `COALESCE(NULLIF(TRIM(CAST(${itemIdCol} AS varchar)), ''), '')`
      : "''",
    buttonNameExpr: `COALESCE(NULLIF(TRIM(CAST(${buttonCol} AS varchar)), ''), '')`,
    buttonNameNormExpr: buttonNormCol
      ? `LOWER(TRIM(COALESCE(CAST(${buttonNormCol} AS varchar), '')))`
      : `LOWER(TRIM(COALESCE(CAST(${buttonCol} AS varchar), '')))`,
    qtyExpr: `COALESCE(TRY_CAST(${qtyCol} AS bigint), 0)`,
    netSalesCentsExpr: `COALESCE(TRY_CAST(${amountCol} AS bigint), 0)`,
    orderTypeExpr: orderTypeCol
      ? `NULLIF(TRIM(CAST(${orderTypeCol} AS varchar)), '')`
      : "NULL",
    checkTsExpr: checkTsCol ? `CAST(${checkTsCol} AS varchar)` : "NULL",
  };

  athenaReceiptSourceConfigCache = {
    tableRef: COGS_ATHENA_ITEMS_TABLE,
    config,
  };

  return config;
}

function mapUnmappedRow(row: DbCogsUnmappedItemRow): CogsUnmappedItem {
  return {
    brandKey: row.brand_key,
    sourceSystem: row.source_system,
    storeId: row.store_id,
    storeIdNum: row.store_id_num,
    storeName: row.store_name,
    itemId: row.item_id,
    buttonNameNorm: row.button_name_norm,
    firstSeenDate: row.first_seen_date,
    lastSeenDate: row.last_seen_date,
    totalQtySold: row.total_qty_sold,
    totalNetSalesCents: row.total_net_sales_cents,
    rowCount: row.row_count,
  };
}

function mapCogsItemRow(row: DbCogsItemListRow): CogsItemOption {
  const catalogVersion = row.catalog_version || "v1";
  return {
    id: Number(row.id),
    canonicalName: toDisplayCogsItemName(row.canonical_name, catalogVersion),
    category: row.category,
    catalogVersion,
    isActive: Boolean(row.is_active),
  };
}

function mapReviewCandidateRow(
  row: DbCogsReviewCandidateRow,
): CogsReviewCandidate {
  return {
    itemId: row.item_id,
    buttonNameNorm: row.button_name_norm,
    firstSeenDate: row.first_seen_date,
    lastSeenDate: row.last_seen_date,
    totalQtySold: Number(row.total_qty_sold),
    totalNetSalesCents: Number(row.total_net_sales_cents),
    rowCount: Number(row.row_count),
    distinctButtonCountForItemId: Number(row.distinct_button_count_for_item_id),
    isZeroSales: Boolean(row.is_zero_sales),
  };
}

function mapMappingRow(row: DbCogsPosItemMap): SavedCogsMapping {
  return {
    id: Number(row.id),
    brandKey: row.brand_key,
    sourceSystem: row.source_system,
    storeId: row.store_id,
    itemId: row.item_id,
    buttonName: row.button_name,
    buttonNameNorm: row.button_name_norm,
    cogsItemId: row.cogs_item_id,
    status: row.status,
    confidence:
      row.confidence === null || row.confidence === undefined
        ? null
        : Number(row.confidence),
    firstSeenDate: row.first_seen_date,
    lastSeenDate: row.last_seen_date,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMappedReviewRow(row: DbCogsMappedReviewRow): CogsMappedReviewRow {
  return {
    ...mapMappingRow(row),
    totalQtySold: Number(row.total_qty_sold),
    totalNetSalesCents: Number(row.total_net_sales_cents),
  };
}

function mapCogsMappingNoteRow(row: DbCogsMappingNote): CogsMappingNote {
  const itemId = normalizeItemId(row.item_id);
  return {
    id: Number(row.id),
    brandKey: row.brand_key,
    sourceSystem: row.source_system,
    itemId,
    buttonNameNorm: row.button_name_norm,
    note: row.note,
    updatedBy:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  };
}

function mapCostRow(row: DbCogsItemCost): SavedCogsItemCost {
  return {
    id: Number(row.id),
    cogsItemId: Number(row.cogs_item_id),
    storeId: row.store_id,
    costCents: Number(row.cost_cents),
    effectiveStart: row.effective_start,
    effectiveEnd: row.effective_end,
    source: row.source,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

function mapSummaryRow(
  row: DbCogsStoreDaySummaryRow,
): CogsStoreDayMetricSummary {
  return {
    qtySold: Number(row.qty_sold),
    salesCents: Number(row.sales_cents),
    cogsCents: Number(row.cogs_cents),
    foodCostPct: toNullablePct(row.food_cost_pct),
  };
}

function mapByDayRow(row: DbCogsStoreDayByDayRow): CogsStoreDayByDay {
  return {
    businessDate: row.business_date,
    qtySold: Number(row.qty_sold),
    salesCents: Number(row.sales_cents),
    cogsCents: Number(row.cogs_cents),
    foodCostPct: toNullablePct(row.food_cost_pct),
  };
}

function mapByStoreRow(row: DbCogsStoreDayByStoreRow): CogsStoreDayByStore {
  return {
    storeId: Number(row.store_id),
    storeIdNum: Number(row.store_id_num),
    storeName: row.store_name,
    qtySold: Number(row.qty_sold),
    salesCents: Number(row.sales_cents),
    cogsCents: Number(row.cogs_cents),
    foodCostPct: toNullablePct(row.food_cost_pct),
  };
}

function toNullableDecimal(value: string | null): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function mapStoreItemBreakdownRow(
  row: DbCogsStoreItemBreakdownRow,
): CogsStoreItemBreakdownRow {
  return {
    storeId: Number(row.store_id),
    storeIdNum: Number(row.store_id_num),
    storeName: row.store_name,
    cogsItemId: Number(row.cogs_item_id),
    cogsItemName: toDisplayCogsItemName(row.cogs_item_name),
    cogsItemCategory: row.cogs_item_category,
    qtySold: Number(row.qty_sold),
    salesCents: Number(row.sales_cents),
    cogsCents: Number(row.cogs_cents),
    foodCostPct: toNullablePct(row.food_cost_pct),
    avgSalesCents: toNullableDecimal(row.avg_sales_cents),
    avgCostCents: toNullableDecimal(row.avg_cost_cents),
    grossMarginCents: Number(row.gross_margin_cents),
    grossMarginPct: toNullablePct(row.gross_margin_pct),
    dbSellingPriceCents:
      row.db_selling_price_cents === null ||
      row.db_selling_price_cents === undefined
        ? null
        : Number(row.db_selling_price_cents),
    dbCostCents:
      row.db_cost_cents === null || row.db_cost_cents === undefined
        ? null
        : Number(row.db_cost_cents),
  };
}

function mapItemMetricSummaryRow(
  row: DbCogsItemMetricSummaryRow,
): CogsItemMetricSummary {
  return {
    cogsItemId: Number(row.cogs_item_id),
    qtySold: Number(row.qty_sold),
    salesCents: Number(row.sales_cents),
    cogsCents: Number(row.cogs_cents),
    foodCostPct: toNullablePct(row.food_cost_pct),
    avgSalesCents: toNullableDecimal(row.avg_sales_cents),
    avgCostCents: toNullableDecimal(row.avg_cost_cents),
    dbSellingPriceCents: null,
    dbCostCents: null,
    grossMarginCents: Number(row.gross_margin_cents),
    grossMarginPct: toNullablePct(row.gross_margin_pct),
  };
}

function mapItemDbPricingRow(row: DbCogsItemDbPricingRow | null): {
  dbSellingPriceCents: number | null;
  dbCostCents: number | null;
} {
  if (!row) {
    return {
      dbSellingPriceCents: null,
      dbCostCents: null,
    };
  }

  return {
    dbSellingPriceCents:
      row.selling_price_cents === null || row.selling_price_cents === undefined
        ? null
        : Number(row.selling_price_cents),
    dbCostCents:
      row.cost_cents === null || row.cost_cents === undefined
        ? null
        : Number(row.cost_cents),
  };
}

export async function getCogsUnmappedItems(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate?: string | null;
  endDate?: string | null;
  sourceSystem?: string | null;
  salesSourceSystem?: string | null;
  minNetSalesCents?: number | null;
  limit?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  rows: CogsUnmappedItem[];
}> {
  const lookback = Number.isFinite(DEFAULT_LOOKBACK_DAYS)
    ? Math.max(1, DEFAULT_LOOKBACK_DAYS)
    : 30;

  const endDate = (input.endDate ?? "").trim() || yesterdayYmd();
  const startDate =
    (input.startDate ?? "").trim() || addDays(endDate, -(lookback - 1));

  assertYmd(startDate, "startDate");
  assertYmd(endDate, "endDate");
  if (startDate > endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const salesSourceSystem = normalizeSalesSourceSystem(
    input.salesSourceSystem,
    sourceSystem,
  );
  const minNetSalesCents = coerceMinNetSalesCents(
    input.minNetSalesCents ?? null,
  );
  const limit = coerceLimit(input.limit ?? null);

  const rows = await listUnmappedItemSales({
    brandKey: input.brandKey,
    mappingSourceSystem: sourceSystem,
    salesSourceSystem,
    startDate,
    endDate,
    storeIdNums: input.storeIdNums,
    minNetSalesCents,
    limit,
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate,
    endDate,
    rows: rows.map(mapUnmappedRow),
  };
}

export async function getCogsItems(input: {
  brandKey: string;
  search?: string | null;
  limit?: number | null;
  catalogVersion?: string | null;
  sourceSystem?: string | null;
}): Promise<{
  brandKey: string;
  catalogVersion: string;
  rows: CogsItemOption[];
}> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const catalogVersion = normalizeCatalogVersion(
    input.catalogVersion,
    sourceSystem,
  );

  const rows = await listCogsItems({
    brandKey: input.brandKey,
    catalogVersion,
    search: (input.search ?? "").trim() || null,
    limit: coerceItemListLimit(input.limit ?? null),
  });

  return {
    brandKey: input.brandKey,
    catalogVersion,
    rows: rows.map(mapCogsItemRow),
  };
}

export async function getCogsReviewCandidates(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate?: string | null;
  endDate?: string | null;
  sourceSystem?: string | null;
  salesSourceSystem?: string | null;
  isZeroSales?: boolean | null;
  limit?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  rows: CogsReviewCandidate[];
}> {
  const lookback = Number.isFinite(DEFAULT_LOOKBACK_DAYS)
    ? Math.max(1, DEFAULT_LOOKBACK_DAYS)
    : 30;

  const endDate = (input.endDate ?? "").trim() || yesterdayYmd();
  const startDate =
    (input.startDate ?? "").trim() || addDays(endDate, -(lookback - 1));

  assertYmd(startDate, "startDate");
  assertYmd(endDate, "endDate");
  if (startDate > endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const salesSourceSystem = normalizeSalesSourceSystem(
    input.salesSourceSystem,
    sourceSystem,
  );
  const limit = coerceLimit(input.limit ?? null);

  const rows = await listReviewCandidates({
    brandKey: input.brandKey,
    mappingSourceSystem: sourceSystem,
    salesSourceSystem,
    startDate,
    endDate,
    storeIdNums: input.storeIdNums,
    isZeroSales: input.isZeroSales ?? null,
    limit,
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate,
    endDate,
    rows: rows.map(mapReviewCandidateRow),
  };
}

export async function getCogsMappingNotes(input: {
  brandKey: string;
  sourceSystem?: string | null;
  limit?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  rows: CogsMappingNote[];
}> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const rows = await listCogsMappingNotes({
    brandKey: input.brandKey,
    sourceSystem,
    limit: coerceMappingNotesLimit(input.limit ?? null),
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    rows: rows.map(mapCogsMappingNoteRow),
  };
}

export async function saveCogsMappingNote(input: {
  brandKey: string;
  sourceSystem?: string | null;
  itemId?: string | null;
  buttonName: string;
  note: string;
  updatedByUserId: number;
}): Promise<CogsMappingNote | null> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const itemId = normalizeItemId(input.itemId ?? null);
  const itemIdKey = itemId ?? "";
  const buttonNameNorm = normalizeButtonName(String(input.buttonName ?? ""));
  if (!buttonNameNorm) {
    throw new CogsValidationError("buttonName is required");
  }

  const note = String(input.note ?? "").trim();
  if (!note) {
    await deleteCogsMappingNote({
      brandKey: input.brandKey,
      sourceSystem,
      itemIdKey,
      buttonNameNorm,
    });
    return null;
  }

  const saved = await upsertCogsMappingNote({
    brandKey: input.brandKey,
    sourceSystem,
    itemIdKey,
    buttonNameNorm,
    note,
    updatedByUserId: input.updatedByUserId,
  });

  return mapCogsMappingNoteRow(saved);
}

export async function getCogsMappingsForReview(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate?: string | null;
  endDate?: string | null;
  sourceSystem?: string | null;
  salesSourceSystem?: string | null;
  cogsItemId?: number | null;
  status?: CogsMappingStatus | null;
  limit?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  rows: CogsMappedReviewRow[];
}> {
  const lookback = Number.isFinite(DEFAULT_LOOKBACK_DAYS)
    ? Math.max(1, DEFAULT_LOOKBACK_DAYS)
    : 30;

  const endDate = (input.endDate ?? "").trim() || yesterdayYmd();
  const startDate =
    (input.startDate ?? "").trim() || addDays(endDate, -(lookback - 1));

  assertYmd(startDate, "startDate");
  assertYmd(endDate, "endDate");
  if (startDate > endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const salesSourceSystem = normalizeSalesSourceSystem(
    input.salesSourceSystem,
    sourceSystem,
  );
  const cogsItemId = parseNullableInt(input.cogsItemId ?? null);
  if (cogsItemId !== null && cogsItemId <= 0) {
    throw new CogsValidationError("cogsItemId must be a positive integer");
  }

  const status = (input.status ?? null) as CogsMappingStatus | null;
  if (status && !["approved", "unmapped", "rejected"].includes(status)) {
    throw new CogsValidationError(
      "status must be one of: approved, unmapped, rejected",
    );
  }

  const rows = await listMappedRowsForReview({
    brandKey: input.brandKey,
    mappingSourceSystem: sourceSystem,
    salesSourceSystem,
    startDate,
    endDate,
    storeIdNums: input.storeIdNums,
    cogsItemId,
    status,
    limit: coerceLimit(input.limit ?? null),
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate,
    endDate,
    rows: rows.map(mapMappedReviewRow),
  };
}

export async function getCogsMappingReceiptExamples(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate: string;
  endDate: string;
  sourceSystem?: string | null;
  itemId?: string | null;
  buttonName: string;
  limit?: number | null;
  offset?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  itemId: string | null;
  buttonNameNorm: string;
  rows: CogsMappingReceiptExample[];
}> {
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const storeIdNums = normalizeStoreIdNumsForSql(input.storeIdNums);
  if (storeIdNums.length === 0) {
    return {
      brandKey: input.brandKey,
      sourceSystem,
      startDate: input.startDate,
      endDate: input.endDate,
      itemId: normalizeItemId(input.itemId ?? null),
      buttonNameNorm: normalizeButtonName(String(input.buttonName ?? "")),
      rows: [],
    };
  }

  const buttonNameNorm = normalizeButtonName(String(input.buttonName ?? ""));
  if (!buttonNameNorm) {
    throw new CogsValidationError("buttonName is required");
  }

  const itemId = normalizeItemId(input.itemId ?? null);
  const limit = coerceReceiptExampleLimit(input.limit ?? null);
  const offset = coerceReceiptExampleOffset(input.offset ?? null);
  const source = await resolveAthenaReceiptSourceConfig();
  const storeIdsSql = storeIdNums.join(", ");
  const partitionValues = yyyymmRange(input.startDate, input.endDate);
  const partitionFilterSql =
    source.partitionYyyymmExpr && partitionValues.length > 0
      ? `AND ${source.partitionYyyymmExpr} IN (${partitionValues
          .map(sqlString)
          .join(", ")})`
      : "";
  const brandFilterSql = source.brandExpr
    ? `AND ${source.brandExpr} = ${sqlString(input.brandKey.toLowerCase())}`
    : "";
  const itemFilterSql = itemId ? `AND item_id = ${sqlString(itemId)}` : "";

  const sql = `
WITH base AS (
  SELECT
    ${source.storeIdNumExpr} AS store_id_num,
    ${source.businessDateExpr} AS business_date,
    ${source.receiptKeyExpr} AS receipt_key,
    ${source.itemIdExpr} AS item_id,
    ${source.buttonNameNormExpr} AS button_name_norm,
    ${source.qtyExpr} AS line_qty,
    ${source.netSalesCentsExpr} AS line_net_sales_cents,
    ${source.orderTypeExpr} AS order_type,
    ${source.checkTsExpr} AS check_ts
  FROM ${source.tableSql}
  WHERE ${source.businessDateExpr} BETWEEN DATE ${sqlString(input.startDate)} AND DATE ${sqlString(input.endDate)}
    AND ${source.storeIdNumExpr} IN (${storeIdsSql})
    ${partitionFilterSql}
    ${brandFilterSql}
),
aggregated AS (
  SELECT
    CAST(store_id_num AS integer) AS store_id_num,
    CAST(business_date AS varchar) AS business_date,
    CAST(receipt_key AS varchar) AS receipt_key,
    MAX(order_type) AS order_type,
    MAX(check_ts) AS check_ts,
    COALESCE(SUM(line_qty), 0) AS matched_qty,
    COALESCE(SUM(line_net_sales_cents), 0) AS matched_net_sales_cents
  FROM base
  WHERE receipt_key IS NOT NULL
    AND button_name_norm = ${sqlString(buttonNameNorm)}
    ${itemFilterSql}
  GROUP BY store_id_num, business_date, receipt_key
),
ranked AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    order_type,
    check_ts,
    matched_qty,
    matched_net_sales_cents,
    ROW_NUMBER() OVER (
      ORDER BY
        matched_net_sales_cents DESC,
        matched_qty DESC,
        business_date DESC,
        receipt_key ASC
    ) AS row_num
  FROM aggregated
)
SELECT
  store_id_num,
  business_date,
  receipt_key,
  order_type,
  check_ts,
  matched_qty,
  matched_net_sales_cents
FROM ranked
WHERE row_num > ${offset}
  AND row_num <= ${offset + limit}
ORDER BY row_num ASC
`.trim();

  const rawRows = await runAthenaQuery(sql);
  const stores = await getBrandStoresByIdNums(input.brandKey, storeIdNums);
  const storeNameByIdNum = new Map<number, string>(
    stores.map((store) => [store.store_id_num, store.store_name]),
  );

  const rows: CogsMappingReceiptExample[] = rawRows
    .map((row) => {
      const storeIdNum = toAthenaInt(row.store_id_num);
      const receiptKey = toAthenaNullableString(row.receipt_key);
      const businessDate = toAthenaNullableString(row.business_date);
      if (!receiptKey || !businessDate || storeIdNum <= 0) return null;

      return {
        receiptKey,
        businessDate,
        storeIdNum,
        storeName: storeNameByIdNum.get(storeIdNum) ?? null,
        matchedQty: toAthenaInt(row.matched_qty),
        matchedNetSalesCents: toAthenaInt(row.matched_net_sales_cents),
        orderType: toAthenaNullableString(row.order_type),
        checkTs: toAthenaNullableString(row.check_ts),
      };
    })
    .filter((row): row is CogsMappingReceiptExample => row !== null);

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    itemId,
    buttonNameNorm,
    rows,
  };
}

export async function getCogsReceiptDetail(input: {
  brandKey: string;
  storeIdNums: number[];
  sourceSystem?: string | null;
  businessDate: string;
  storeIdNum: number;
  receiptKey: string;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  businessDate: string;
  storeIdNum: number;
  receiptKey: string;
  receipt: CogsReceiptDetail | null;
}> {
  assertYmd(input.businessDate, "businessDate");

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const parsedStoreIdNum = parseNullableInt(input.storeIdNum);
  if (!parsedStoreIdNum || parsedStoreIdNum <= 0) {
    throw new CogsValidationError("storeIdNum must be a positive integer");
  }

  const receiptKey = String(input.receiptKey ?? "").trim();
  if (!receiptKey) {
    throw new CogsValidationError("receiptKey is required");
  }

  const scopedStoreIds = normalizeStoreIdNumsForSql(input.storeIdNums);
  if (!scopedStoreIds.includes(parsedStoreIdNum)) {
    throw new CogsValidationError(
      `storeIdNum ${parsedStoreIdNum} is outside your accessible scope`,
    );
  }

  const source = await resolveAthenaReceiptSourceConfig();
  const partitionFilterSql = source.partitionYyyymmExpr
    ? `AND ${source.partitionYyyymmExpr} = ${sqlString(
        yyyymmFromYmd(input.businessDate),
      )}`
    : "";
  const brandFilterSql = source.brandExpr
    ? `AND ${source.brandExpr} = ${sqlString(input.brandKey.toLowerCase())}`
    : "";

  const whereSql = `
${source.businessDateExpr} = DATE ${sqlString(input.businessDate)}
  AND ${source.storeIdNumExpr} = ${parsedStoreIdNum}
  AND ${source.receiptKeyExpr} = ${sqlString(receiptKey)}
  ${partitionFilterSql}
  ${brandFilterSql}
`.trim();

  const detailSql = `
SELECT
  t.*,
  ${source.itemIdExpr} AS __cogs_item_id,
  ${source.buttonNameExpr} AS __cogs_button_name,
  ${source.buttonNameNormExpr} AS __cogs_button_name_norm,
  ${source.qtyExpr} AS __cogs_qty,
  ${source.netSalesCentsExpr} AS __cogs_net_sales_cents,
  ${source.orderTypeExpr} AS __cogs_order_type,
  ${source.checkTsExpr} AS __cogs_check_ts
FROM ${source.tableSql} t
WHERE ${whereSql}
`.trim();

  const detailRows = await runAthenaQuery(detailSql);
  if (detailRows.length === 0) {
    return {
      brandKey: input.brandKey,
      sourceSystem,
      businessDate: input.businessDate,
      storeIdNum: parsedStoreIdNum,
      receiptKey,
      receipt: null,
    };
  }

  let orderType: string | null = null;
  let checkTs: string | null = null;
  let totalQty = 0;
  let totalNetSalesCents = 0;
  const lineBuckets = new Map<
    string,
    {
      itemId: string;
      buttonName: string;
      buttonNameNorm: string;
      qty: number;
      netSalesCents: number;
    }
  >();
  const rawRows: CogsReceiptRawRow[] = detailRows.map((row) => {
    const qty = toAthenaInt(row.__cogs_qty);
    const netSalesCents = toAthenaInt(row.__cogs_net_sales_cents);
    totalQty += qty;
    totalNetSalesCents += netSalesCents;

    const rowOrderType = toAthenaNullableString(row.__cogs_order_type);
    if (!orderType && rowOrderType) {
      orderType = rowOrderType;
    }
    const rowCheckTs = toAthenaNullableString(row.__cogs_check_ts);
    if (!checkTs && rowCheckTs) {
      checkTs = rowCheckTs;
    }

    const itemId = toAthenaNullableString(row.__cogs_item_id) ?? "";
    const buttonName = toAthenaNullableString(row.__cogs_button_name) ?? "";
    const buttonNameNorm =
      toAthenaNullableString(row.__cogs_button_name_norm) ?? "";
    const lineKey = `${itemId}::${buttonNameNorm}::${buttonName}`;
    const existing = lineBuckets.get(lineKey);
    if (existing) {
      existing.qty += qty;
      existing.netSalesCents += netSalesCents;
    } else {
      lineBuckets.set(lineKey, {
        itemId,
        buttonName,
        buttonNameNorm,
        qty,
        netSalesCents,
      });
    }

    const raw: CogsReceiptRawRow = {};
    for (const [key, value] of Object.entries(row)) {
      if (!key.startsWith("__cogs_")) {
        raw[key] = value ?? null;
      }
    }
    return raw;
  });

  const lines: CogsReceiptLine[] = [...lineBuckets.values()].sort((a, b) => {
    if (a.netSalesCents !== b.netSalesCents) {
      return b.netSalesCents - a.netSalesCents;
    }
    if (a.qty !== b.qty) {
      return b.qty - a.qty;
    }
    return a.buttonName.localeCompare(b.buttonName);
  });

  const store = await getBrandStoreByIdNum(input.brandKey, parsedStoreIdNum);
  return {
    brandKey: input.brandKey,
    sourceSystem,
    businessDate: input.businessDate,
    storeIdNum: parsedStoreIdNum,
    receiptKey,
    receipt: {
      receiptKey,
      businessDate: input.businessDate,
      storeIdNum: parsedStoreIdNum,
      storeName: store?.store_name ?? null,
      orderType,
      checkTs,
      totalQty,
      totalNetSalesCents,
      lines,
      rawRows,
    },
  };
}

export async function resetCogsMappings(input: {
  brandKey: string;
  sourceSystem?: string | null;
}): Promise<ResetCogsMappingsResult> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const result = await resetMappingsAndCogsFact({
    brandKey: input.brandKey,
    sourceSystem,
  });
  return {
    brandKey: input.brandKey,
    sourceSystem,
    deletedMappings: result.deletedMappings,
    deletedCogsFactRows: result.deletedCogsFactRows,
  };
}

export async function saveCogsMapping(input: {
  brandKey: string;
  sourceSystem?: string | null;
  storeIdNum?: number | null;
  itemId?: string | null;
  buttonName: string;
  cogsItemId?: number | null;
  status: CogsMappingStatus;
  confidence?: number | null;
  firstSeenDate?: string | null;
  lastSeenDate?: string | null;
  reviewedByUserId: number;
}): Promise<SavedCogsMapping> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const itemId = normalizeItemId(input.itemId ?? null);
  const buttonName = String(input.buttonName ?? "").trim();
  if (!buttonName) {
    throw new CogsValidationError("buttonName is required");
  }
  const buttonNameNorm = normalizeButtonName(buttonName);

  if (!itemId && !buttonNameNorm) {
    throw new CogsValidationError("itemId or buttonName is required");
  }

  const status = input.status;
  if (!status || !["approved", "unmapped", "rejected"].includes(status)) {
    throw new CogsValidationError(
      "status must be one of: approved, unmapped, rejected",
    );
  }

  const cogsItemId = parseNullableInt(input.cogsItemId ?? null);
  if (status === "approved" && (!cogsItemId || cogsItemId <= 0)) {
    throw new CogsValidationError("approved mappings require cogsItemId");
  }

  if (cogsItemId && cogsItemId > 0) {
    const cogsItem = await getCogsItemById(cogsItemId);
    if (!cogsItem || cogsItem.brand_key !== input.brandKey) {
      throw new CogsValidationError(
        "cogsItemId does not exist for the selected brand",
      );
    }
  }

  const confidence = parseNullableNumber(input.confidence ?? null);
  if (confidence !== null && (confidence < 0 || confidence > 1)) {
    throw new CogsValidationError("confidence must be between 0 and 1");
  }

  const firstSeenDate = (input.firstSeenDate ?? "").trim() || null;
  if (firstSeenDate) assertYmd(firstSeenDate, "firstSeenDate");

  const lastSeenDate = (input.lastSeenDate ?? "").trim() || null;
  if (lastSeenDate) assertYmd(lastSeenDate, "lastSeenDate");

  if (firstSeenDate && lastSeenDate && firstSeenDate > lastSeenDate) {
    throw new CogsValidationError(
      "firstSeenDate cannot be greater than lastSeenDate",
    );
  }

  let storeId: number | null = null;
  if (input.storeIdNum !== null && input.storeIdNum !== undefined) {
    const storeIdNum = parseNullableInt(input.storeIdNum);
    if (!storeIdNum || storeIdNum <= 0) {
      throw new CogsValidationError("storeIdNum must be a positive integer");
    }

    const store = await getBrandStoreByIdNum(input.brandKey, storeIdNum);
    if (!store) {
      throw new CogsValidationError(
        `storeIdNum ${storeIdNum} does not exist for brand ${input.brandKey}`,
      );
    }
    storeId = store.store_id;
  }

  const saved = await upsertCogsPosItemMapping({
    brandKey: input.brandKey,
    sourceSystem,
    storeId,
    itemId,
    buttonName,
    buttonNameNorm,
    cogsItemId: cogsItemId && cogsItemId > 0 ? cogsItemId : null,
    status,
    confidence,
    firstSeenDate,
    lastSeenDate,
    reviewedByUserId: input.reviewedByUserId,
  });

  return mapMappingRow(saved);
}

export async function linkCogsMappingsFromItem(input: {
  brandKey: string;
  sourceSystemFrom?: string | null;
  sourceSystemTo?: string | null;
  sourceCogsItemId: number;
  targetCogsItemId: number;
  reviewedByUserId: number;
}): Promise<LinkCogsMappingsResult> {
  const sourceSystemFrom = normalizeSourceSystem(input.sourceSystemFrom);
  const sourceSystemToRaw = String(input.sourceSystemTo ?? "").trim();
  const sourceSystemTo =
    sourceSystemToRaw.length > 0 ? sourceSystemToRaw : sourceSystemFrom;

  const sourceCogsItemId = parseNullableInt(input.sourceCogsItemId);
  const targetCogsItemId = parseNullableInt(input.targetCogsItemId);
  if (!sourceCogsItemId || sourceCogsItemId <= 0) {
    throw new CogsValidationError(
      "sourceCogsItemId must be a positive integer",
    );
  }
  if (!targetCogsItemId || targetCogsItemId <= 0) {
    throw new CogsValidationError(
      "targetCogsItemId must be a positive integer",
    );
  }
  if (
    sourceSystemFrom === sourceSystemTo &&
    sourceCogsItemId === targetCogsItemId
  ) {
    throw new CogsValidationError(
      "source and target item cannot be identical for the same source system",
    );
  }

  const [sourceItem, targetItem] = await Promise.all([
    getCogsItemById(sourceCogsItemId),
    getCogsItemById(targetCogsItemId),
  ]);
  if (!sourceItem || sourceItem.brand_key !== input.brandKey) {
    throw new CogsValidationError(
      "sourceCogsItemId does not exist for the selected brand",
    );
  }
  if (!targetItem || targetItem.brand_key !== input.brandKey) {
    throw new CogsValidationError(
      "targetCogsItemId does not exist for the selected brand",
    );
  }

  const sourceRows = await listMappingsByCogsItem({
    brandKey: input.brandKey,
    sourceSystem: sourceSystemFrom,
    cogsItemId: sourceCogsItemId,
    status: "approved",
  });

  let copiedRows = 0;
  for (const row of sourceRows) {
    await upsertCogsPosItemMapping({
      brandKey: input.brandKey,
      sourceSystem: sourceSystemTo,
      storeId: row.store_id ?? null,
      itemId: normalizeItemId(row.item_id),
      buttonName: row.button_name,
      buttonNameNorm:
        String(row.button_name_norm ?? "").trim().length > 0
          ? row.button_name_norm
          : normalizeButtonName(row.button_name),
      cogsItemId: targetCogsItemId,
      status: "approved",
      confidence: parseNullableNumber(row.confidence),
      firstSeenDate: row.first_seen_date,
      lastSeenDate: row.last_seen_date,
      reviewedByUserId: input.reviewedByUserId,
    });
    copiedRows += 1;
  }

  return {
    brandKey: input.brandKey,
    sourceSystemFrom,
    sourceSystemTo,
    sourceCogsItemId,
    targetCogsItemId,
    sourceRows: sourceRows.length,
    copiedRows,
  };
}

export async function saveCogsCostVersion(input: {
  brandKey: string;
  cogsItemId: number;
  storeIdNum?: number | null;
  costCents: number;
  effectiveStart: string;
  source?: string | null;
  notes?: string | null;
  createdByUserId: number;
}): Promise<SavedCogsItemCost> {
  const cogsItemId = parseNullableInt(input.cogsItemId);
  if (!cogsItemId || cogsItemId <= 0) {
    throw new CogsValidationError("cogsItemId must be a positive integer");
  }

  const cogsItem = await getCogsItemById(cogsItemId);
  if (!cogsItem || cogsItem.brand_key !== input.brandKey) {
    throw new CogsValidationError("cogsItemId does not exist for the brand");
  }

  const costCents = parseNullableInt(input.costCents);
  if (costCents === null || costCents < 0) {
    throw new CogsValidationError("costCents must be a non-negative integer");
  }

  const effectiveStart = String(input.effectiveStart ?? "").trim();
  assertYmd(effectiveStart, "effectiveStart");

  let storeId: number | null = null;
  if (input.storeIdNum !== null && input.storeIdNum !== undefined) {
    const storeIdNum = parseNullableInt(input.storeIdNum);
    if (!storeIdNum || storeIdNum <= 0) {
      throw new CogsValidationError("storeIdNum must be a positive integer");
    }

    const store = await getBrandStoreByIdNum(input.brandKey, storeIdNum);
    if (!store) {
      throw new CogsValidationError(
        `storeIdNum ${storeIdNum} does not exist for brand ${input.brandKey}`,
      );
    }
    storeId = store.store_id;
  }

  const source = String(input.source ?? "").trim() || "manual";
  const notes =
    input.notes === null || input.notes === undefined
      ? null
      : String(input.notes).trim() || null;

  const saved = await createCogsItemCostVersion({
    cogsItemId,
    storeId,
    costCents,
    effectiveStart,
    source,
    notes,
    createdByUserId: input.createdByUserId,
  });

  return mapCostRow(saved);
}

export async function getCogsStoreDay(input: {
  brandKey: string;
  sourceSystem?: string | null;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
}): Promise<CogsStoreDayMetricResponse> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);

  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const metrics = await getStoreDayCogsMetrics({
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    storeIdNums: input.storeIdNums,
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    summary: mapSummaryRow(metrics.summary),
    byDay: metrics.byDay.map(mapByDayRow),
    byStore: metrics.byStore.map(mapByStoreRow),
  };
}

export async function getCogsStoreItems(input: {
  brandKey: string;
  sourceSystem?: string | null;
  salesSourceSystem?: string | null;
  startDate: string;
  endDate: string;
  storeIdNum: number;
}): Promise<CogsStoreItemBreakdownResponse> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const salesSourceSystem = normalizeSalesSourceSystem(
    input.salesSourceSystem,
    sourceSystem,
  );

  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const parsedStoreIdNum = parseNullableInt(input.storeIdNum);
  if (!parsedStoreIdNum || parsedStoreIdNum <= 0) {
    throw new CogsValidationError("storeIdNum must be a positive integer");
  }

  const rows = await getStoreItemCogsMetrics({
    brandKey: input.brandKey,
    mappingSourceSystem: sourceSystem,
    salesSourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    storeIdNum: parsedStoreIdNum,
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    storeIdNum: parsedStoreIdNum,
    rows: rows.map(mapStoreItemBreakdownRow),
  };
}

export async function getCogsItemSummary(input: {
  brandKey: string;
  sourceSystem?: string | null;
  salesSourceSystem?: string | null;
  startDate: string;
  endDate: string;
  storeIdNums: number[];
  cogsItemId: number;
}): Promise<CogsItemMetricSummaryResponse> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const salesSourceSystem = normalizeSalesSourceSystem(
    input.salesSourceSystem,
    sourceSystem,
  );

  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const cogsItemId = parseNullableInt(input.cogsItemId);
  if (!cogsItemId || cogsItemId <= 0) {
    throw new CogsValidationError("cogsItemId must be a positive integer");
  }

  const cogsItem = await getCogsItemById(cogsItemId);
  if (!cogsItem || cogsItem.brand_key !== input.brandKey) {
    throw new CogsValidationError("cogsItemId does not exist for the brand");
  }

  const preferredStoreIdNum =
    input.storeIdNums.length === 1 ? input.storeIdNums[0] : null;

  const [summaryRow, dbPricingRow] = await Promise.all([
    getCogsItemMetricSummary({
      brandKey: input.brandKey,
      mappingSourceSystem: sourceSystem,
      salesSourceSystem,
      startDate: input.startDate,
      endDate: input.endDate,
      storeIdNums: input.storeIdNums,
      cogsItemId,
    }),
    getCogsItemDbPricing({
      brandKey: input.brandKey,
      cogsItemId,
      asOfDate: input.endDate,
      preferredStoreIdNum,
    }),
  ]);

  const summary = mapItemMetricSummaryRow(summaryRow);
  const dbPricing = mapItemDbPricingRow(dbPricingRow);

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    cogsItemId,
    summary: {
      ...summary,
      dbSellingPriceCents: dbPricing.dbSellingPriceCents,
      dbCostCents: dbPricing.dbCostCents,
    },
  };
}

export async function rebuildCogsFactForDateRange(input: {
  brandKey: string;
  sourceSystem?: string | null;
  startDate: string;
  endDate: string;
}): Promise<RebuildCogsFactResult> {
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const result = await rebuildFactStoreDayItemCogs({
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    deletedRows: result.deletedRows,
    upsertedRows: result.upsertedRows,
  };
}
