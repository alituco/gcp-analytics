import {
  createCogsItemCostVersion,
  getBrandStoreByIdNum,
  getCogsItemById,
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
  upsertCogsPosItemMapping,
  type CogsMappingStatus,
  type DbCogsItemListRow,
  type DbCogsItemCost,
  type DbCogsMappedReviewRow,
  type DbCogsPosItemMap,
  type DbCogsReviewCandidateRow,
  type DbCogsStoreItemBreakdownRow,
  type DbCogsStoreDayByDayRow,
  type DbCogsStoreDayByStoreRow,
  type DbCogsStoreDaySummaryRow,
  type DbCogsUnmappedItemRow,
} from "../../repositories/cogs.repo";

const DEFAULT_SOURCE_SYSTEM =
  process.env.COGS_DEFAULT_SOURCE_SYSTEM ?? "plum_items_latest";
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
};

export type CogsStoreItemBreakdownResponse = {
  brandKey: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIdNum: number;
  rows: CogsStoreItemBreakdownRow[];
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
  return {
    id: Number(row.id),
    canonicalName: row.canonical_name,
    category: row.category,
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
    cogsItemName: row.cogs_item_name,
    cogsItemCategory: row.cogs_item_category,
    qtySold: Number(row.qty_sold),
    salesCents: Number(row.sales_cents),
    cogsCents: Number(row.cogs_cents),
    foodCostPct: toNullablePct(row.food_cost_pct),
    avgSalesCents: toNullableDecimal(row.avg_sales_cents),
    avgCostCents: toNullableDecimal(row.avg_cost_cents),
    grossMarginCents: Number(row.gross_margin_cents),
    grossMarginPct: toNullablePct(row.gross_margin_pct),
  };
}

export async function getCogsUnmappedItems(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate?: string | null;
  endDate?: string | null;
  sourceSystem?: string | null;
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
  const limit = coerceLimit(input.limit ?? null);

  const rows = await listUnmappedItemSales({
    brandKey: input.brandKey,
    sourceSystem,
    startDate,
    endDate,
    storeIdNums: input.storeIdNums,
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
}): Promise<{
  brandKey: string;
  rows: CogsItemOption[];
}> {
  const rows = await listCogsItems({
    brandKey: input.brandKey,
    search: (input.search ?? "").trim() || null,
    limit: coerceItemListLimit(input.limit ?? null),
  });

  return {
    brandKey: input.brandKey,
    rows: rows.map(mapCogsItemRow),
  };
}

export async function getCogsReviewCandidates(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate?: string | null;
  endDate?: string | null;
  sourceSystem?: string | null;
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
  const limit = coerceLimit(input.limit ?? null);

  const rows = await listReviewCandidates({
    brandKey: input.brandKey,
    sourceSystem,
    startDate,
    endDate,
    storeIdNums: input.storeIdNums,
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

export async function getCogsMappingsForReview(input: {
  brandKey: string;
  storeIdNums: number[];
  startDate?: string | null;
  endDate?: string | null;
  sourceSystem?: string | null;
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
    sourceSystem,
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
  startDate: string;
  endDate: string;
  storeIdNum: number;
}): Promise<CogsStoreItemBreakdownResponse> {
  const sourceSystem = normalizeSourceSystem(input.sourceSystem);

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
    sourceSystem,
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
