import {
  createCogsItemCostVersion,
  deleteCogsAttributionExclusion,
  deleteCogsComboParent,
  deleteCogsMappingNote,
  getBrandStoreByIdNum,
  getBrandStoresByIdNums,
  getCogsItemDbPricing,
  getCogsItemMetricSummary,
  getCogsItemById,
  listCogsAttributionExclusions,
  listCogsComboParents,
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
  resolveMappedStandalonePricesForSales,
  upsertCogsAttributionExclusion,
  upsertCogsComboParent,
  upsertCogsMappingNote,
  upsertCogsPosItemMapping,
  type CogsMappingStatus,
  type DbCogsAttributionExclusion,
  type DbCogsComboParent,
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
import { isAccessReportingContext } from "../accessV2/readBoundary";
import {
  allocateLargestRemainder,
  allocateMappedWeightedCombo,
  allocatePartiallyMappedWeightedCombo,
} from "./comboAttribution";

const DEFAULT_SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest_v2";
const DEFAULT_CATALOG_VERSION = (
  process.env.COGS_DEFAULT_CATALOG_VERSION ?? "v2"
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
const DEFAULT_ATTRIBUTION_EXCLUSION_LIMIT = Number.parseInt(
  process.env.COGS_ATTRIBUTION_EXCLUSION_LIMIT ?? "5000",
  10,
);
const COMBO_LOOKUP_CHUNK_SIZE = Number.parseInt(
  process.env.COGS_SALES_SYNC_CHUNK_SIZE ?? "5000",
  10,
);

type ComboAttributionMode =
  | "legacy_even_split"
  | "mapped_weighted"
  | "partial_weighted_keep_parent";

const COMBO_ATTRIBUTION_MODE_RAW = String(
  process.env.COGS_COMBO_ATTRIBUTION_MODE ?? "legacy_even_split",
)
  .trim()
  .toLowerCase();

const COMBO_ATTRIBUTION_MODE: ComboAttributionMode =
  COMBO_ATTRIBUTION_MODE_RAW === "mapped_weighted"
    ? "mapped_weighted"
    : COMBO_ATTRIBUTION_MODE_RAW === "partial_weighted_keep_parent"
      ? "partial_weighted_keep_parent"
      : "legacy_even_split";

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
  totalRawNetSalesCents: number;
  totalAttributedNetSalesCents: number;
  rowCount: number;
  distinctButtonCountForItemId: number;
  isZeroSales: boolean;
  isStandalone: boolean;
};

export type CogsMappedReviewRow = SavedCogsMapping & {
  totalQtySold: number;
  totalNetSalesCents: number;
  totalRawNetSalesCents: number;
  totalAttributedNetSalesCents: number;
  isStandalone: boolean;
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

export type CogsAttributionExclusion = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  itemId: string | null;
  buttonNameNorm: string;
  reason: string | null;
  updatedBy: number | null;
  updatedAt: string;
  createdAt: string;
};

export type CogsComboParent = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  itemId: string | null;
  buttonNameNorm: string;
  reason: string | null;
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
  matchedAttributedNetSalesCents: number;
  matchedComboParentNetSalesCents?: number | null;
  matchedComboSharePct?: number | null;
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
  rawNetSalesCents: number;
  attributedNetSalesCents: number;
  comboQtySold: number;
  comboAttributedNetSalesCents: number;
  comboAvgSalesCents: number | null;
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
  return "v2";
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

  return "v2";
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

function coerceAttributionExclusionLimit(
  limit: number | null | undefined,
): number {
  const fallback =
    Number.isFinite(DEFAULT_ATTRIBUTION_EXCLUSION_LIMIT) &&
    DEFAULT_ATTRIBUTION_EXCLUSION_LIMIT > 0
      ? DEFAULT_ATTRIBUTION_EXCLUSION_LIMIT
      : 5000;

  if (limit === null || limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }

  const normalized = Math.trunc(limit);
  if (normalized <= 0) return fallback;
  return Math.min(normalized, 20000);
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
  jnExpr: string;
  pjnExpr: string;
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

function toAthenaNullableNumber(
  value: string | null | undefined,
): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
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
    if (
      isAccessReportingContext() &&
      !athenaReceiptSourceConfigCache.config.brandExpr
    ) {
      throw new CogsValidationError(
        "Receipt details are unavailable because the source cannot enforce brand access.",
      );
    }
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
  if (isAccessReportingContext() && !brandCol) {
    throw new CogsValidationError(
      "Receipt details are unavailable because the source cannot enforce brand access.",
    );
  }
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
  const itemJnCol = pickFirstColumn(columns, ["item_jn", "jn"]);
  const pjnCol = pickFirstColumn(columns, ["pjn"]);
  const itemJsonCol = pickFirstColumn(columns, ["item_json"]);
  const checkIdCol = pickFirstColumn(columns, [
    "check_id",
    "checkidenno",
    "check_iden_no",
  ]);
  const checkNumCol = pickFirstColumn(columns, ["check_num", "checknum"]);
  const orderNumCol = pickFirstColumn(columns, ["order_num"]);
  const orderIdCol = pickFirstColumn(columns, ["order_id"]);
  const timeslipCol = pickFirstColumn(columns, ["timeslip_id", "timeslip"]);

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
  if (
    !checkIdCol &&
    !checkNumCol &&
    !orderNumCol &&
    !orderIdCol &&
    !timeslipCol
  ) {
    throw new CogsValidationError(
      `Athena table ${tableRef.tableSql} does not expose a check/receipt identifier column`,
    );
  }

  const receiptKeyExprParts: string[] = [];
  if (checkIdCol) {
    receiptKeyExprParts.push(
      `NULLIF(TRIM(CAST(${checkIdCol} AS varchar)), '')`,
    );
  }
  if (checkNumCol) {
    receiptKeyExprParts.push(
      `NULLIF(TRIM(CAST(${checkNumCol} AS varchar)), '')`,
    );
  }
  if (orderNumCol) {
    receiptKeyExprParts.push(
      `NULLIF(TRIM(CAST(${orderNumCol} AS varchar)), '')`,
    );
  }
  if (orderIdCol) {
    receiptKeyExprParts.push(
      `NULLIF(TRIM(CAST(${orderIdCol} AS varchar)), '')`,
    );
  }
  if (timeslipCol) {
    receiptKeyExprParts.push(
      `CASE WHEN NULLIF(TRIM(CAST(${timeslipCol} AS varchar)), '') IS NOT NULL
        THEN CONCAT(
          COALESCE(NULLIF(TRIM(CAST(${storeCol} AS varchar)), ''), '0'),
          '|',
          CAST(CAST(${dateCol} AS date) AS varchar),
          '|timeslip|',
          TRIM(CAST(${timeslipCol} AS varchar))
        )
      END`,
    );
  }

  const config: AthenaReceiptSourceConfig = {
    tableSql: tableRef.tableSql,
    brandExpr: brandCol ? `LOWER(TRIM(CAST(${brandCol} AS varchar)))` : null,
    partitionYyyymmExpr: yyyymmCol ? `CAST(${yyyymmCol} AS varchar)` : null,
    businessDateExpr: `CAST(${dateCol} AS date)`,
    storeIdNumExpr: `TRY_CAST(COALESCE(NULLIF(REGEXP_REPLACE(CAST(${storeCol} AS varchar), '^0+', ''), ''), '0') AS integer)`,
    receiptKeyExpr: `COALESCE(${receiptKeyExprParts.join(", ")})`,
    itemIdExpr: itemIdCol
      ? `COALESCE(NULLIF(TRIM(CAST(${itemIdCol} AS varchar)), ''), '')`
      : "''",
    buttonNameExpr: `COALESCE(NULLIF(TRIM(CAST(${buttonCol} AS varchar)), ''), '')`,
    buttonNameNormExpr: buttonNormCol
      ? `LOWER(TRIM(COALESCE(CAST(${buttonNormCol} AS varchar), '')))`
      : `LOWER(TRIM(COALESCE(CAST(${buttonCol} AS varchar), '')))`,
    qtyExpr: `COALESCE(TRY_CAST(${qtyCol} AS bigint), 0)`,
    netSalesCentsExpr: `COALESCE(TRY_CAST(${amountCol} AS bigint), 0)`,
    jnExpr: itemJnCol
      ? `TRY_CAST(${itemJnCol} AS integer)`
      : itemJsonCol
        ? `TRY_CAST(json_extract_scalar(${itemJsonCol}, '$.jn') AS integer)`
        : "NULL",
    pjnExpr: pjnCol
      ? `TRY_CAST(${pjnCol} AS integer)`
      : itemJsonCol
        ? `TRY_CAST(json_extract_scalar(${itemJsonCol}, '$.pjn') AS integer)`
        : "NULL",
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

function buildComboReceiptMappingPredicateSql(input: {
  mappings: DbCogsPosItemMap[];
  storeIdNumByStoreId: Map<number, number>;
}): string {
  const clauses: string[] = [];
  const seen = new Set<string>();

  for (const mapping of input.mappings) {
    const buttonNameNorm = normalizeButtonName(
      mapping.button_name_norm || mapping.button_name,
    );
    if (!buttonNameNorm) continue;

    const normalizedItemId = normalizeItemId(mapping.item_id);
    let storeScopeSql = "1 = 1";
    if (mapping.store_id !== null && mapping.store_id !== undefined) {
      const storeIdNum = input.storeIdNumByStoreId.get(
        Number(mapping.store_id),
      );
      if (!storeIdNum || storeIdNum <= 0) continue;
      storeScopeSql = `b.store_id_num = ${Math.trunc(storeIdNum)}`;
    }

    const pairSql = normalizedItemId
      ? `(b.item_id = ${sqlString(normalizedItemId)} AND b.button_name_norm = ${sqlString(buttonNameNorm)})`
      : `(b.button_name_norm = ${sqlString(buttonNameNorm)})`;

    const clause = `(${storeScopeSql} AND ${pairSql})`;
    if (seen.has(clause)) continue;
    seen.add(clause);
    clauses.push(clause);
  }

  if (clauses.length === 0) return "FALSE";
  return clauses.join("\n    OR ");
}

function chunkArray<T>(rows: T[], size: number): T[][] {
  if (size <= 0) return [rows];
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) {
    out.push(rows.slice(i, i + size));
  }
  return out;
}

function comboReceiptGroupKey(input: {
  storeId: number;
  businessDate: string;
  receiptKey: string;
  parentJn: number;
}): string {
  return `${input.storeId}|${input.businessDate}|${input.receiptKey}|${input.parentJn}`;
}

function comboReceiptParentKey(input: {
  storeId: number;
  businessDate: string;
  receiptKey: string;
  jn: number;
}): string {
  return `${input.storeId}|${input.businessDate}|${input.receiptKey}|${input.jn}`;
}

function comboReceiptLineLookupKey(input: {
  storeId: number;
  businessDate: string;
  itemId: string;
  buttonNameNorm: string;
}): string {
  return `${input.storeId}|${input.businessDate}|${input.itemId}|${input.buttonNameNorm}`;
}

function isExcludedAttributionPair(input: {
  itemId: string;
  buttonNameNorm: string;
  exclusionPairs: Set<string>;
}): boolean {
  const exact = `${input.itemId}|${input.buttonNameNorm}`;
  const wildcard = `|${input.buttonNameNorm}`;
  return input.exclusionPairs.has(exact) || input.exclusionPairs.has(wildcard);
}

function applyParentAttributedCentsForComboReceipts(input: {
  lineRows: Array<{
    rawNetSalesCents: number;
    attributedNetSalesCents: number;
  }>;
  parentIndexes: number[];
  totalAttributedCents: number;
}) {
  const totalAttributedCents = Math.max(
    0,
    Math.trunc(input.totalAttributedCents),
  );
  if (input.parentIndexes.length === 0) return;

  if (totalAttributedCents <= 0) {
    for (const index of input.parentIndexes) {
      input.lineRows[index].attributedNetSalesCents = 0;
    }
    return;
  }

  const allocations = allocateLargestRemainder({
    totalCents: totalAttributedCents,
    weightedValues: input.parentIndexes.map((index, idx) => ({
      lineId: String(idx),
      weightedValue: Math.max(
        1,
        Math.trunc(input.lineRows[index].rawNetSalesCents),
      ),
    })),
  });

  if (!allocations) {
    for (const index of input.parentIndexes) {
      input.lineRows[index].attributedNetSalesCents = 0;
    }
    input.lineRows[input.parentIndexes[0]].attributedNetSalesCents =
      totalAttributedCents;
    return;
  }

  for (let idx = 0; idx < input.parentIndexes.length; idx += 1) {
    const index = input.parentIndexes[idx];
    input.lineRows[index].attributedNetSalesCents =
      allocations.get(String(idx)) ?? 0;
  }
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
  const catalogVersion = row.catalog_version || "v2";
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
  const totalAttributedNetSalesCents = Number(
    row.total_attributed_net_sales_cents,
  );

  return {
    itemId: row.item_id,
    buttonNameNorm: row.button_name_norm,
    firstSeenDate: row.first_seen_date,
    lastSeenDate: row.last_seen_date,
    totalQtySold: Number(row.total_qty_sold),
    totalNetSalesCents: totalAttributedNetSalesCents,
    totalRawNetSalesCents: Number(row.total_raw_net_sales_cents),
    totalAttributedNetSalesCents,
    rowCount: Number(row.row_count),
    distinctButtonCountForItemId: Number(row.distinct_button_count_for_item_id),
    isZeroSales: Boolean(row.is_zero_sales),
    isStandalone: Boolean(row.is_standalone),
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
  const totalAttributedNetSalesCents = Number(
    row.total_attributed_net_sales_cents,
  );

  return {
    ...mapMappingRow(row),
    totalQtySold: Number(row.total_qty_sold),
    totalNetSalesCents: totalAttributedNetSalesCents,
    totalRawNetSalesCents: Number(row.total_raw_net_sales_cents),
    totalAttributedNetSalesCents,
    isStandalone: Boolean(row.is_standalone),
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

function mapCogsAttributionExclusionRow(
  row: DbCogsAttributionExclusion,
): CogsAttributionExclusion {
  return {
    id: Number(row.id),
    brandKey: row.brand_key,
    sourceSystem: row.source_system,
    itemId: normalizeItemId(row.item_id),
    buttonNameNorm: row.button_name_norm,
    reason:
      row.reason === null || row.reason === undefined
        ? null
        : String(row.reason),
    updatedBy:
      row.updated_by === null || row.updated_by === undefined
        ? null
        : Number(row.updated_by),
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  };
}

function mapCogsComboParentRow(row: DbCogsComboParent): CogsComboParent {
  return {
    id: Number(row.id),
    brandKey: row.brand_key,
    sourceSystem: row.source_system,
    itemId: normalizeItemId(row.item_id),
    buttonNameNorm: row.button_name_norm,
    reason:
      row.reason === null || row.reason === undefined
        ? null
        : String(row.reason),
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
    rawNetSalesCents: Number(row.raw_net_sales_cents),
    attributedNetSalesCents: Number(row.attributed_net_sales_cents),
    comboQtySold: Number(row.combo_qty_sold),
    comboAttributedNetSalesCents: Number(row.combo_attributed_net_sales_cents),
    comboAvgSalesCents: toNullableDecimal(row.combo_avg_sales_cents),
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

export async function getCogsAttributionExclusions(input: {
  brandKey: string;
  sourceSystem?: string | null;
  limit?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  rows: CogsAttributionExclusion[];
}> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const rows = await listCogsAttributionExclusions({
    brandKey: input.brandKey,
    sourceSystem,
    limit: coerceAttributionExclusionLimit(input.limit ?? null),
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    rows: rows.map(mapCogsAttributionExclusionRow),
  };
}

export async function saveCogsAttributionExclusion(input: {
  brandKey: string;
  sourceSystem?: string | null;
  itemId?: string | null;
  buttonName: string;
  reason?: string | null;
  updatedByUserId: number | null;
}): Promise<CogsAttributionExclusion> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const itemId = normalizeItemId(input.itemId ?? null);
  const itemIdKey = itemId ?? "";
  const buttonNameNorm = normalizeButtonName(String(input.buttonName ?? ""));
  if (!buttonNameNorm) {
    throw new CogsValidationError("buttonName is required");
  }

  const reason =
    input.reason === null || input.reason === undefined
      ? null
      : String(input.reason).trim() || null;

  const saved = await upsertCogsAttributionExclusion({
    brandKey: input.brandKey,
    sourceSystem,
    itemIdKey,
    buttonNameNorm,
    reason,
    updatedByUserId: input.updatedByUserId,
  });

  return mapCogsAttributionExclusionRow(saved);
}

export async function removeCogsAttributionExclusion(input: {
  brandKey: string;
  sourceSystem?: string | null;
  itemId?: string | null;
  buttonName: string;
}): Promise<number> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const itemId = normalizeItemId(input.itemId ?? null);
  const itemIdKey = itemId ?? "";
  const buttonNameNorm = normalizeButtonName(String(input.buttonName ?? ""));
  if (!buttonNameNorm) {
    throw new CogsValidationError("buttonName is required");
  }

  return deleteCogsAttributionExclusion({
    brandKey: input.brandKey,
    sourceSystem,
    itemIdKey,
    buttonNameNorm,
  });
}

export async function getCogsComboParents(input: {
  brandKey: string;
  sourceSystem?: string | null;
  limit?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  rows: CogsComboParent[];
}> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const rows = await listCogsComboParents({
    brandKey: input.brandKey,
    sourceSystem,
    limit: coerceAttributionExclusionLimit(input.limit ?? null),
  });

  return {
    brandKey: input.brandKey,
    sourceSystem,
    rows: rows.map(mapCogsComboParentRow),
  };
}

export async function saveCogsComboParent(input: {
  brandKey: string;
  sourceSystem?: string | null;
  itemId?: string | null;
  buttonName: string;
  reason?: string | null;
  updatedByUserId: number | null;
}): Promise<CogsComboParent> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const itemId = normalizeItemId(input.itemId ?? null);
  const itemIdKey = itemId ?? "";
  const buttonNameNorm = normalizeButtonName(String(input.buttonName ?? ""));
  if (!buttonNameNorm) {
    throw new CogsValidationError("buttonName is required");
  }

  const reason =
    input.reason === null || input.reason === undefined
      ? null
      : String(input.reason).trim() || null;

  const saved = await upsertCogsComboParent({
    brandKey: input.brandKey,
    sourceSystem,
    itemIdKey,
    buttonNameNorm,
    reason,
    updatedByUserId: input.updatedByUserId,
  });

  return mapCogsComboParentRow(saved);
}

export async function removeCogsComboParent(input: {
  brandKey: string;
  sourceSystem?: string | null;
  itemId?: string | null;
  buttonName: string;
}): Promise<number> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const itemId = normalizeItemId(input.itemId ?? null);
  const itemIdKey = itemId ?? "";
  const buttonNameNorm = normalizeButtonName(String(input.buttonName ?? ""));
  if (!buttonNameNorm) {
    throw new CogsValidationError("buttonName is required");
  }

  return deleteCogsComboParent({
    brandKey: input.brandKey,
    sourceSystem,
    itemIdKey,
    buttonNameNorm,
  });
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
  const itemFilterSql = itemId ? `AND b.item_id = ${sqlString(itemId)}` : "";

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
    ${source.jnExpr} AS jn,
    ${source.pjnExpr} AS pjn,
    ${source.orderTypeExpr} AS order_type,
    ${source.checkTsExpr} AS check_ts
  FROM ${source.tableSql}
  WHERE ${source.businessDateExpr} BETWEEN DATE ${sqlString(input.startDate)} AND DATE ${sqlString(input.endDate)}
    AND ${source.storeIdNumExpr} IN (${storeIdsSql})
    ${partitionFilterSql}
    ${brandFilterSql}
),
parent_amounts AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    jn,
    line_net_sales_cents AS parent_amount_cents
  FROM base
  WHERE receipt_key IS NOT NULL
    AND jn IS NOT NULL
),
parent_child_units AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    pjn AS parent_jn,
    SUM(CASE WHEN line_qty > 0 THEN line_qty ELSE 1 END) AS total_child_units
  FROM base
  WHERE receipt_key IS NOT NULL
    AND pjn IS NOT NULL
  GROUP BY 1, 2, 3, 4
),
aggregated AS (
  SELECT
    CAST(b.store_id_num AS integer) AS store_id_num,
    CAST(b.business_date AS varchar) AS business_date,
    CAST(b.receipt_key AS varchar) AS receipt_key,
    MAX(b.order_type) AS order_type,
    MAX(b.check_ts) AS check_ts,
    COALESCE(SUM(b.line_qty), 0) AS matched_qty,
    COALESCE(SUM(b.line_net_sales_cents), 0) AS matched_net_sales_cents,
    COALESCE(
      CAST(
        ROUND(
          SUM(
            CASE
              WHEN b.line_net_sales_cents > 0 THEN CAST(b.line_net_sales_cents AS double)
              WHEN b.pjn IS NOT NULL
                AND COALESCE(pa.parent_amount_cents, 0) > 0
                AND COALESCE(pcu.total_child_units, 0) > 0
              THEN
                CAST(pa.parent_amount_cents AS double)
                * CAST(CASE WHEN b.line_qty > 0 THEN b.line_qty ELSE 1 END AS double)
                / CAST(pcu.total_child_units AS double)
              ELSE CAST(b.line_net_sales_cents AS double)
            END
          ),
          0
        ) AS bigint
      ),
      0
    ) AS matched_attributed_net_sales_cents
  FROM base b
  LEFT JOIN parent_amounts pa
    ON pa.store_id_num = b.store_id_num
   AND pa.business_date = b.business_date
   AND pa.receipt_key = b.receipt_key
   AND pa.jn = b.pjn
  LEFT JOIN parent_child_units pcu
    ON pcu.store_id_num = b.store_id_num
   AND pcu.business_date = b.business_date
   AND pcu.receipt_key = b.receipt_key
   AND pcu.parent_jn = b.pjn
  WHERE b.receipt_key IS NOT NULL
    AND b.button_name_norm = ${sqlString(buttonNameNorm)}
    ${itemFilterSql}
  GROUP BY b.store_id_num, b.business_date, b.receipt_key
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
    matched_attributed_net_sales_cents,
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
  matched_net_sales_cents,
  matched_attributed_net_sales_cents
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
    .map((row): CogsMappingReceiptExample | null => {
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
        matchedAttributedNetSalesCents: toAthenaInt(
          row.matched_attributed_net_sales_cents,
        ),
        matchedComboParentNetSalesCents: toAthenaNullableNumber(
          row.matched_combo_parent_net_sales_cents,
        ),
        matchedComboSharePct: toAthenaNullableNumber(
          row.matched_combo_share_pct,
        ),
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

export async function getCogsComboItemReceiptExamples(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate: string;
  endDate: string;
  sourceSystem?: string | null;
  cogsItemId: number;
  limit?: number | null;
  offset?: number | null;
}): Promise<{
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  cogsItemId: number;
  rows: CogsMappingReceiptExample[];
}> {
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new CogsValidationError("startDate cannot be greater than endDate");
  }

  const sourceSystem = normalizeSourceSystem(input.sourceSystem);
  const storeIdNums = normalizeStoreIdNumsForSql(input.storeIdNums);
  const cogsItemId = parseNullableInt(input.cogsItemId);
  if (!cogsItemId || cogsItemId <= 0) {
    throw new CogsValidationError("cogsItemId must be a positive integer");
  }

  if (storeIdNums.length === 0) {
    return {
      brandKey: input.brandKey,
      sourceSystem,
      startDate: input.startDate,
      endDate: input.endDate,
      cogsItemId,
      rows: [],
    };
  }

  const cogsItem = await getCogsItemById(cogsItemId);
  if (!cogsItem || cogsItem.brand_key !== input.brandKey) {
    throw new CogsValidationError("cogsItemId does not exist for the brand");
  }

  const [mappings, stores] = await Promise.all([
    listMappingsByCogsItem({
      brandKey: input.brandKey,
      sourceSystem,
      cogsItemId,
      status: "approved",
    }),
    getBrandStoresByIdNums(input.brandKey, storeIdNums),
  ]);

  const storeIdNumByStoreId = new Map<number, number>(
    stores.map((store) => [store.store_id, store.store_id_num]),
  );
  const storeIdByStoreIdNum = new Map<number, number>(
    stores.map((store) => [store.store_id_num, store.store_id]),
  );
  const storeNameByIdNum = new Map<number, string>(
    stores.map((store) => [store.store_id_num, store.store_name]),
  );

  const inScopeMappings = mappings.filter((mapping) => {
    if (mapping.store_id === null || mapping.store_id === undefined) {
      return true;
    }
    return storeIdNumByStoreId.has(Number(mapping.store_id));
  });
  if (inScopeMappings.length === 0) {
    return {
      brandKey: input.brandKey,
      sourceSystem,
      startDate: input.startDate,
      endDate: input.endDate,
      cogsItemId,
      rows: [],
    };
  }

  const mappingPredicateSql = buildComboReceiptMappingPredicateSql({
    mappings: inScopeMappings,
    storeIdNumByStoreId,
  });
  if (!mappingPredicateSql || mappingPredicateSql === "FALSE") {
    return {
      brandKey: input.brandKey,
      sourceSystem,
      startDate: input.startDate,
      endDate: input.endDate,
      cogsItemId,
      rows: [],
    };
  }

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

  if (COMBO_ATTRIBUTION_MODE === "legacy_even_split") {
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
    ${source.jnExpr} AS jn,
    ${source.pjnExpr} AS pjn,
    ${source.orderTypeExpr} AS order_type,
    ${source.checkTsExpr} AS check_ts
  FROM ${source.tableSql}
  WHERE ${source.businessDateExpr} BETWEEN DATE ${sqlString(input.startDate)} AND DATE ${sqlString(input.endDate)}
    AND ${source.storeIdNumExpr} IN (${storeIdsSql})
    ${partitionFilterSql}
    ${brandFilterSql}
),
parent_amounts AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    jn,
    line_net_sales_cents AS parent_amount_cents
  FROM base
  WHERE receipt_key IS NOT NULL
    AND jn IS NOT NULL
),
parent_child_units AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    pjn AS parent_jn,
    SUM(CASE WHEN line_qty > 0 THEN line_qty ELSE 1 END) AS total_child_units
  FROM base
  WHERE receipt_key IS NOT NULL
    AND pjn IS NOT NULL
  GROUP BY 1, 2, 3, 4
),
matched_lines AS (
  SELECT
    CAST(b.store_id_num AS integer) AS store_id_num,
    CAST(b.business_date AS varchar) AS business_date,
    CAST(b.receipt_key AS varchar) AS receipt_key,
    b.pjn,
    b.order_type,
    b.check_ts,
    b.line_qty,
    b.line_net_sales_cents,
    COALESCE(pa.parent_amount_cents, 0) AS combo_parent_amount_cents,
    CASE
      WHEN b.line_net_sales_cents > 0 THEN CAST(b.line_net_sales_cents AS double)
      WHEN b.pjn IS NOT NULL
        AND COALESCE(pa.parent_amount_cents, 0) > 0
        AND COALESCE(pcu.total_child_units, 0) > 0
      THEN
        CAST(pa.parent_amount_cents AS double)
        * CAST(CASE WHEN b.line_qty > 0 THEN b.line_qty ELSE 1 END AS double)
        / CAST(pcu.total_child_units AS double)
      ELSE CAST(b.line_net_sales_cents AS double)
    END AS attributed_sales_cents_line
  FROM base b
  LEFT JOIN parent_amounts pa
    ON pa.store_id_num = b.store_id_num
   AND pa.business_date = b.business_date
   AND pa.receipt_key = b.receipt_key
   AND pa.jn = b.pjn
  LEFT JOIN parent_child_units pcu
    ON pcu.store_id_num = b.store_id_num
   AND pcu.business_date = b.business_date
   AND pcu.receipt_key = b.receipt_key
   AND pcu.parent_jn = b.pjn
  WHERE b.receipt_key IS NOT NULL
    AND (
      ${mappingPredicateSql}
    )
),
matched_combo_lines AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    pjn,
    order_type,
    check_ts,
    line_qty,
    line_net_sales_cents,
    combo_parent_amount_cents,
    attributed_sales_cents_line
  FROM matched_lines
  WHERE line_net_sales_cents <= 0
    AND attributed_sales_cents_line > 0
),
matched_combo_parents AS (
  SELECT DISTINCT
    store_id_num,
    business_date,
    receipt_key,
    pjn,
    combo_parent_amount_cents
  FROM matched_combo_lines
  WHERE pjn IS NOT NULL
    AND combo_parent_amount_cents > 0
),
parent_totals AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    COALESCE(SUM(combo_parent_amount_cents), 0) AS matched_combo_parent_net_sales_cents
  FROM matched_combo_parents
  GROUP BY 1, 2, 3
),
aggregated AS (
  SELECT
    mcl.store_id_num,
    mcl.business_date,
    mcl.receipt_key,
    MAX(mcl.order_type) AS order_type,
    MAX(mcl.check_ts) AS check_ts,
    COALESCE(SUM(CASE WHEN mcl.line_qty > 0 THEN mcl.line_qty ELSE 0 END), 0) AS matched_qty,
    COALESCE(SUM(mcl.line_net_sales_cents), 0) AS matched_net_sales_cents,
    COALESCE(
      CAST(
        ROUND(
          SUM(mcl.attributed_sales_cents_line),
          0
        ) AS bigint
      ),
      0
    ) AS matched_attributed_net_sales_cents,
    COALESCE(pt.matched_combo_parent_net_sales_cents, 0) AS matched_combo_parent_net_sales_cents
  FROM matched_combo_lines mcl
  LEFT JOIN parent_totals pt
    ON pt.store_id_num = mcl.store_id_num
   AND pt.business_date = mcl.business_date
   AND pt.receipt_key = mcl.receipt_key
  GROUP BY
    mcl.store_id_num,
    mcl.business_date,
    mcl.receipt_key,
    pt.matched_combo_parent_net_sales_cents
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
    matched_attributed_net_sales_cents,
    matched_combo_parent_net_sales_cents,
    CASE
      WHEN matched_combo_parent_net_sales_cents > 0
      THEN ROUND(
        (
          CAST(matched_attributed_net_sales_cents AS double)
          / CAST(matched_combo_parent_net_sales_cents AS double)
        ) * 100,
        2
      )
      ELSE NULL
    END AS matched_combo_share_pct,
    ROW_NUMBER() OVER (
      ORDER BY
        matched_attributed_net_sales_cents DESC,
        matched_qty DESC,
        business_date DESC,
        receipt_key ASC
    ) AS row_num
  FROM aggregated
  WHERE matched_attributed_net_sales_cents > 0
)
SELECT
  store_id_num,
  business_date,
  receipt_key,
  order_type,
  check_ts,
  matched_qty,
  matched_net_sales_cents,
  matched_attributed_net_sales_cents,
  matched_combo_parent_net_sales_cents,
  matched_combo_share_pct
FROM ranked
WHERE row_num > ${offset}
  AND row_num <= ${offset + limit}
ORDER BY row_num ASC
`.trim();

    const rawRows = await runAthenaQuery(sql);
    const rows: CogsMappingReceiptExample[] = rawRows
      .map((row): CogsMappingReceiptExample | null => {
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
          matchedAttributedNetSalesCents: toAthenaInt(
            row.matched_attributed_net_sales_cents,
          ),
          matchedComboParentNetSalesCents: toAthenaNullableNumber(
            row.matched_combo_parent_net_sales_cents,
          ),
          matchedComboSharePct: toAthenaNullableNumber(
            row.matched_combo_share_pct,
          ),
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
      cogsItemId,
      rows,
    };
  }

  const lineSql = `
WITH base AS (
  SELECT
    ${source.storeIdNumExpr} AS store_id_num,
    ${source.businessDateExpr} AS business_date,
    ${source.receiptKeyExpr} AS receipt_key,
    ${source.itemIdExpr} AS item_id,
    ${source.buttonNameNormExpr} AS button_name_norm,
    ${source.qtyExpr} AS line_qty,
    ${source.netSalesCentsExpr} AS line_net_sales_cents,
    ${source.jnExpr} AS jn,
    ${source.pjnExpr} AS pjn,
    ${source.orderTypeExpr} AS order_type,
    ${source.checkTsExpr} AS check_ts
  FROM ${source.tableSql}
  WHERE ${source.businessDateExpr} BETWEEN DATE ${sqlString(input.startDate)} AND DATE ${sqlString(input.endDate)}
    AND ${source.storeIdNumExpr} IN (${storeIdsSql})
    ${partitionFilterSql}
    ${brandFilterSql}
),
target_receipts AS (
  SELECT DISTINCT
    CAST(b.store_id_num AS integer) AS store_id_num,
    CAST(b.business_date AS varchar) AS business_date,
    CAST(b.receipt_key AS varchar) AS receipt_key
  FROM base b
  WHERE b.receipt_key IS NOT NULL
    AND b.pjn IS NOT NULL
    AND b.line_net_sales_cents <= 0
    AND (
      ${mappingPredicateSql}
    )
),
scoped AS (
  SELECT
    CAST(b.store_id_num AS integer) AS store_id_num,
    CAST(b.business_date AS varchar) AS business_date,
    CAST(b.receipt_key AS varchar) AS receipt_key,
    b.item_id,
    b.button_name_norm,
    b.line_qty,
    b.line_net_sales_cents,
    b.jn,
    b.pjn,
    b.order_type,
    b.check_ts,
    CASE WHEN (
      ${mappingPredicateSql}
    ) THEN 1 ELSE 0 END AS is_target_line_int
  FROM base b
  JOIN target_receipts tr
    ON tr.store_id_num = CAST(b.store_id_num AS integer)
   AND tr.business_date = CAST(b.business_date AS varchar)
   AND tr.receipt_key = CAST(b.receipt_key AS varchar)
  WHERE b.receipt_key IS NOT NULL
),
parent_amounts AS (
  SELECT
    store_id_num,
    business_date,
    receipt_key,
    jn,
    SUM(line_net_sales_cents) AS parent_amount_cents
  FROM scoped
  WHERE jn IS NOT NULL
    AND pjn IS NULL
  GROUP BY 1, 2, 3, 4
)
SELECT
  s.store_id_num,
  s.business_date,
  s.receipt_key,
  s.item_id,
  s.button_name_norm,
  s.line_qty,
  s.line_net_sales_cents,
  s.jn,
  s.pjn,
  s.order_type,
  s.check_ts,
  s.is_target_line_int,
  COALESCE(pa.parent_amount_cents, 0) AS parent_amount_cents
FROM scoped s
LEFT JOIN parent_amounts pa
  ON pa.store_id_num = s.store_id_num
 AND pa.business_date = s.business_date
 AND pa.receipt_key = s.receipt_key
 AND pa.jn = s.pjn
ORDER BY
  s.business_date DESC,
  s.store_id_num ASC,
  s.receipt_key ASC,
  COALESCE(s.pjn, s.jn) ASC,
  s.jn ASC
`.trim();

  const [rawLineRows, attributionExclusions] = await Promise.all([
    runAthenaQuery(lineSql),
    listCogsAttributionExclusions({
      brandKey: input.brandKey,
      sourceSystem,
      limit: 20000,
    }),
  ]);

  type ComboReceiptLine = {
    storeId: number;
    storeIdNum: number;
    businessDate: string;
    receiptKey: string;
    itemId: string;
    buttonNameNorm: string;
    qty: number;
    rawNetSalesCents: number;
    attributedNetSalesCents: number;
    jn: number | null;
    pjn: number | null;
    orderType: string | null;
    checkTs: string | null;
    isTargetLine: boolean;
    resolvedCogsItemId: number | null;
    parentAmountCents: number;
  };

  const exclusionPairs = new Set<string>(
    attributionExclusions
      .map((row) => ({
        itemId: normalizeItemId(row.item_id) ?? "",
        buttonNameNorm: normalizeButtonName(row.button_name_norm),
      }))
      .filter((row) => row.buttonNameNorm.length > 0)
      .map((row) => `${row.itemId}|${row.buttonNameNorm}`),
  );

  const lineRows: ComboReceiptLine[] = rawLineRows
    .map((row): ComboReceiptLine | null => {
      const storeIdNum = toAthenaInt(row.store_id_num);
      const businessDate = toAthenaNullableString(row.business_date);
      const receiptKey = toAthenaNullableString(row.receipt_key);
      if (!businessDate || !receiptKey || storeIdNum <= 0) return null;

      const storeId = storeIdByStoreIdNum.get(storeIdNum);
      if (!storeId) return null;

      const itemId = normalizeItemId(row.item_id) ?? "";
      const buttonNameNorm = normalizeButtonName(
        String(row.button_name_norm ?? ""),
      );
      if (!buttonNameNorm) return null;

      if (
        isExcludedAttributionPair({
          itemId,
          buttonNameNorm,
          exclusionPairs,
        })
      ) {
        return null;
      }

      return {
        storeId,
        storeIdNum,
        businessDate,
        receiptKey,
        itemId,
        buttonNameNorm,
        qty: toAthenaInt(row.line_qty),
        rawNetSalesCents: toAthenaInt(row.line_net_sales_cents),
        attributedNetSalesCents: toAthenaInt(row.line_net_sales_cents),
        jn: parseNullableInt(toAthenaNullableString(row.jn)),
        pjn: parseNullableInt(toAthenaNullableString(row.pjn)),
        orderType: toAthenaNullableString(row.order_type),
        checkTs: toAthenaNullableString(row.check_ts),
        isTargetLine: toAthenaInt(row.is_target_line_int) > 0,
        resolvedCogsItemId: null,
        parentAmountCents: toAthenaInt(row.parent_amount_cents),
      };
    })
    .filter((row): row is ComboReceiptLine => row !== null);

  if (lineRows.length === 0) {
    return {
      brandKey: input.brandKey,
      sourceSystem,
      startDate: input.startDate,
      endDate: input.endDate,
      cogsItemId,
      rows: [],
    };
  }

  const comboChildrenByGroup = new Map<string, number[]>();
  const parentIndexesByKey = new Map<string, number[]>();
  for (let index = 0; index < lineRows.length; index += 1) {
    const row = lineRows[index];
    if (row.jn !== null && row.pjn === null) {
      const parentKey = comboReceiptParentKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        receiptKey: row.receiptKey,
        jn: row.jn,
      });
      const current = parentIndexesByKey.get(parentKey) ?? [];
      current.push(index);
      parentIndexesByKey.set(parentKey, current);
    }
    if (row.pjn !== null) {
      const groupKey = comboReceiptGroupKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        receiptKey: row.receiptKey,
        parentJn: row.pjn,
      });
      const current = comboChildrenByGroup.get(groupKey) ?? [];
      current.push(index);
      comboChildrenByGroup.set(groupKey, current);
    }
  }

  const comboLookupRows = new Map<
    string,
    {
      storeId: number;
      businessDate: string;
      itemId: string;
      buttonNameNorm: string;
    }
  >();
  for (const indexes of comboChildrenByGroup.values()) {
    for (const index of indexes) {
      const row = lineRows[index];
      const lookupKey = comboReceiptLineLookupKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
      });
      if (!comboLookupRows.has(lookupKey)) {
        comboLookupRows.set(lookupKey, {
          storeId: row.storeId,
          businessDate: row.businessDate,
          itemId: row.itemId,
          buttonNameNorm: row.buttonNameNorm,
        });
      }
    }
  }

  const resolvedByLookupKey = new Map<
    string,
    { cogsItemId: number | null; sellingPriceCents: number | null }
  >();
  const lookupBatches = chunkArray(
    [...comboLookupRows.values()],
    Math.max(1, COMBO_LOOKUP_CHUNK_SIZE),
  );
  for (const lookupBatch of lookupBatches) {
    const resolvedBatch = await resolveMappedStandalonePricesForSales({
      brandKey: input.brandKey,
      sourceSystem,
      rows: lookupBatch,
    });
    for (const resolved of resolvedBatch) {
      const lookupKey = comboReceiptLineLookupKey({
        storeId: resolved.store_id,
        businessDate: resolved.business_date,
        itemId: resolved.item_id,
        buttonNameNorm: resolved.button_name_norm,
      });
      resolvedByLookupKey.set(lookupKey, {
        cogsItemId: resolved.cogs_item_id,
        sellingPriceCents: resolved.selling_price_cents,
      });
    }
  }

  for (const row of lineRows) {
    const lookupKey = comboReceiptLineLookupKey({
      storeId: row.storeId,
      businessDate: row.businessDate,
      itemId: row.itemId,
      buttonNameNorm: row.buttonNameNorm,
    });
    row.resolvedCogsItemId =
      resolvedByLookupKey.get(lookupKey)?.cogsItemId ?? null;
  }

  for (const [groupKey, indexes] of comboChildrenByGroup.entries()) {
    const children = indexes.map((index) => lineRows[index]);
    const parentAmountCents = children.reduce(
      (max, row) => Math.max(max, row.parentAmountCents),
      0,
    );

    const childInputs = children.map((row, idx) => {
      const lookupKey = comboReceiptLineLookupKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        itemId: row.itemId,
        buttonNameNorm: row.buttonNameNorm,
      });
      const resolved = resolvedByLookupKey.get(lookupKey);
      return {
        lineId: String(idx),
        qtySold: row.qty,
        isMapped: (resolved?.cogsItemId ?? null) !== null,
        standalonePriceCents: resolved?.sellingPriceCents ?? null,
      };
    });

    const strictAllocations =
      COMBO_ATTRIBUTION_MODE === "mapped_weighted"
        ? allocateMappedWeightedCombo({
            parentAmountCents,
            children: childInputs,
          })
        : null;

    const partialAllocations =
      COMBO_ATTRIBUTION_MODE === "partial_weighted_keep_parent"
        ? allocatePartiallyMappedWeightedCombo({
            parentAmountCents,
            children: childInputs,
          })
        : null;

    const childAllocations =
      COMBO_ATTRIBUTION_MODE === "mapped_weighted"
        ? strictAllocations
        : (partialAllocations?.childAllocations ?? null);

    if (!childAllocations) continue;

    for (let idx = 0; idx < children.length; idx += 1) {
      const allocated = childAllocations.get(String(idx));
      if (allocated !== undefined) {
        lineRows[indexes[idx]].attributedNetSalesCents = allocated;
      }
    }

    const parts = groupKey.split("|");
    const parentJn = Number.parseInt(parts[parts.length - 1] ?? "", 10);
    if (!Number.isFinite(parentJn)) continue;

    const parentKey = comboReceiptParentKey({
      storeId: children[0].storeId,
      businessDate: children[0].businessDate,
      receiptKey: children[0].receiptKey,
      jn: parentJn,
    });
    const parentIndexes = parentIndexesByKey.get(parentKey) ?? [];
    const parentAttributedCents =
      COMBO_ATTRIBUTION_MODE === "mapped_weighted"
        ? 0
        : (partialAllocations?.parentRemainderCents ?? 0);
    applyParentAttributedCentsForComboReceipts({
      lineRows,
      parentIndexes,
      totalAttributedCents: parentAttributedCents,
    });
  }

  const receiptAgg = new Map<
    string,
    {
      storeIdNum: number;
      businessDate: string;
      receiptKey: string;
      orderType: string | null;
      checkTs: string | null;
      matchedQty: number;
      matchedNetSalesCents: number;
      matchedAttributedNetSalesCents: number;
      parentTotals: Map<string, number>;
    }
  >();

  for (const row of lineRows) {
    if (!row.isTargetLine) continue;
    if (row.resolvedCogsItemId !== cogsItemId) continue;
    if (row.pjn === null) continue;
    if (row.rawNetSalesCents > 0) continue;
    if (row.attributedNetSalesCents <= 0) continue;

    const receiptKey = `${row.storeIdNum}|${row.businessDate}|${row.receiptKey}`;
    const current = receiptAgg.get(receiptKey) ?? {
      storeIdNum: row.storeIdNum,
      businessDate: row.businessDate,
      receiptKey: row.receiptKey,
      orderType: row.orderType,
      checkTs: row.checkTs,
      matchedQty: 0,
      matchedNetSalesCents: 0,
      matchedAttributedNetSalesCents: 0,
      parentTotals: new Map<string, number>(),
    };

    current.orderType = current.orderType ?? row.orderType;
    current.checkTs = current.checkTs ?? row.checkTs;
    current.matchedQty += row.qty > 0 ? row.qty : 0;
    current.matchedNetSalesCents += row.rawNetSalesCents;
    current.matchedAttributedNetSalesCents += row.attributedNetSalesCents;

    if (row.parentAmountCents > 0) {
      const parentKey = comboReceiptParentKey({
        storeId: row.storeId,
        businessDate: row.businessDate,
        receiptKey: row.receiptKey,
        jn: row.pjn,
      });
      if (!current.parentTotals.has(parentKey)) {
        current.parentTotals.set(parentKey, row.parentAmountCents);
      }
    }

    receiptAgg.set(receiptKey, current);
  }

  const rows: CogsMappingReceiptExample[] = [...receiptAgg.values()]
    .map((entry) => {
      const matchedComboParentNetSalesCents = [
        ...entry.parentTotals.values(),
      ].reduce((sum, value) => sum + value, 0);
      const matchedComboSharePct =
        matchedComboParentNetSalesCents > 0
          ? Math.round(
              (entry.matchedAttributedNetSalesCents /
                matchedComboParentNetSalesCents) *
                10000,
            ) / 100
          : null;

      return {
        receiptKey: entry.receiptKey,
        businessDate: entry.businessDate,
        storeIdNum: entry.storeIdNum,
        storeName: storeNameByIdNum.get(entry.storeIdNum) ?? null,
        matchedQty: entry.matchedQty,
        matchedNetSalesCents: entry.matchedNetSalesCents,
        matchedAttributedNetSalesCents: entry.matchedAttributedNetSalesCents,
        matchedComboParentNetSalesCents,
        matchedComboSharePct,
        orderType: entry.orderType,
        checkTs: entry.checkTs,
      };
    })
    .filter((row) => row.matchedAttributedNetSalesCents > 0)
    .sort((a, b) => {
      if (
        b.matchedAttributedNetSalesCents !== a.matchedAttributedNetSalesCents
      ) {
        return (
          b.matchedAttributedNetSalesCents - a.matchedAttributedNetSalesCents
        );
      }
      if (b.matchedQty !== a.matchedQty) return b.matchedQty - a.matchedQty;
      if (b.businessDate !== a.businessDate) {
        return b.businessDate.localeCompare(a.businessDate);
      }
      return a.receiptKey.localeCompare(b.receiptKey);
    })
    .slice(offset, offset + limit);

  return {
    brandKey: input.brandKey,
    sourceSystem,
    startDate: input.startDate,
    endDate: input.endDate,
    cogsItemId,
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
