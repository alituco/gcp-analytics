import type { DbRustyAuthoritativeDailySalesTrafficRow } from "../../repositories/plumIngestion.repo";
import type { HorizonDay } from "../sales/comparableHorizons";

// Dashboard aggregates only consume resolved fields. The report/export
// reader also supplies source metadata that the dashboard doesn't need.
export type RustyDashboardDailyRow = Pick<
  DbRustyAuthoritativeDailySalesTrafficRow,
  "store_key" | "business_date" | "net_sales" | "trans_count" | "no_data"
>;

export type RustyAuthoritativeDailyTotals = {
  netSalesCents: number;
  checkCount: number;
};

export type RustyAuthoritativeStoreTotals = RustyAuthoritativeDailyTotals & {
  storeId: string;
};

export type RustyHourlyCoverageRow = {
  storeId: string;
  businessDate: string;
  netSalesCents: number;
  checkCount: number;
};

export type RustyDaypartCoverageReason =
  | "no_hourly_data"
  | "partial_hourly_data";

export type RustyDaypartExcludedStore = {
  storeId: string;
  storeName: string;
  salesDays: number;
  coveredDays: number;
  missingCurrentDays: number;
  firstMissingDate: string;
  lastMissingDate: string;
  reason: RustyDaypartCoverageReason;
};

export type RustyDaypartCoverage = {
  isComplete: boolean;
  excludedStores: RustyDaypartExcludedStore[];
};

type RowFilter = {
  startDate?: string;
  endDate?: string;
  storeIds?: Iterable<number>;
};

function normalizeStoreId(raw: string | number): string {
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return text;
  return text.replace(/^0+/, "") || "0";
}

function moneyToCents(raw: string | number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
}

function allowedStoreIds(storeIds?: Iterable<number>): Set<string> | null {
  if (!storeIds) return null;
  return new Set(
    [...storeIds]
      .filter((storeId) => Number.isFinite(storeId) && storeId > 0)
      .map((storeId) => String(Math.trunc(storeId))),
  );
}

function matchesFilter(
  row: RustyDashboardDailyRow,
  filter: RowFilter,
  storeIdSet: Set<string> | null,
): boolean {
  if (row.no_data) return false;
  if (filter.startDate && row.business_date < filter.startDate) return false;
  if (filter.endDate && row.business_date > filter.endDate) return false;
  return !storeIdSet || storeIdSet.has(normalizeStoreId(row.store_key));
}

export function rustyHorizonDays(rows: RustyDashboardDailyRow[]): HorizonDay[] {
  return rows
    .filter((row) => !row.no_data)
    .map((row) => ({
      storeKey: normalizeStoreId(row.store_key),
      date: row.business_date,
      netCents: moneyToCents(row.net_sales),
      checks: Math.max(0, Math.round(Number(row.trans_count) || 0)),
    }));
}

export function aggregateRustyAuthoritativeRows(
  rows: RustyDashboardDailyRow[],
  filter: RowFilter = {},
): RustyAuthoritativeDailyTotals {
  const storeIdSet = allowedStoreIds(filter.storeIds);
  return rows.reduce<RustyAuthoritativeDailyTotals>(
    (totals, row) => {
      if (!matchesFilter(row, filter, storeIdSet)) return totals;
      totals.netSalesCents += moneyToCents(row.net_sales);
      totals.checkCount += Math.max(
        0,
        Math.round(Number(row.trans_count) || 0),
      );
      return totals;
    },
    { netSalesCents: 0, checkCount: 0 },
  );
}

export function aggregateRustyAuthoritativeRowsByDate(
  rows: RustyDashboardDailyRow[],
): Map<string, RustyAuthoritativeDailyTotals> {
  const byDate = new Map<string, RustyAuthoritativeDailyTotals>();
  for (const row of rows) {
    if (row.no_data) continue;
    const totals = byDate.get(row.business_date) ?? {
      netSalesCents: 0,
      checkCount: 0,
    };
    totals.netSalesCents += moneyToCents(row.net_sales);
    totals.checkCount += Math.max(0, Math.round(Number(row.trans_count) || 0));
    byDate.set(row.business_date, totals);
  }
  return byDate;
}

export function aggregateRustyAuthoritativeRowsByStore(
  rows: RustyDashboardDailyRow[],
): Map<string, RustyAuthoritativeStoreTotals> {
  const byStore = new Map<string, RustyAuthoritativeStoreTotals>();
  for (const row of rows) {
    if (row.no_data) continue;
    const storeId = normalizeStoreId(row.store_key);
    const totals = byStore.get(storeId) ?? {
      storeId,
      netSalesCents: 0,
      checkCount: 0,
    };
    totals.netSalesCents += moneyToCents(row.net_sales);
    totals.checkCount += Math.max(0, Math.round(Number(row.trans_count) || 0));
    byStore.set(storeId, totals);
  }
  return byStore;
}

export function getValidRustyStoreIds(
  rows: RustyDashboardDailyRow[],
  allowedIds?: Iterable<number>,
): Set<number> {
  const allowed = allowedStoreIds(allowedIds);
  const out = new Set<number>();
  for (const row of rows) {
    if (row.no_data) continue;
    const storeId = normalizeStoreId(row.store_key);
    if (allowed && !allowed.has(storeId)) continue;
    const parsed = Number.parseInt(storeId, 10);
    if (Number.isFinite(parsed) && parsed > 0) out.add(parsed);
  }
  return out;
}

export function buildRustyDaypartCoverage(input: {
  dailyRows: RustyDashboardDailyRow[];
  hourlyRows: RustyHourlyCoverageRow[];
  storeNames: Map<string, string>;
}): RustyDaypartCoverage {
  const usableHourlyDates = new Set(
    input.hourlyRows
      .filter((row) => row.netSalesCents > 0 || row.checkCount > 0)
      .map((row) => `${normalizeStoreId(row.storeId)}:${row.businessDate}`),
  );
  const salesDatesByStore = new Map<string, Set<string>>();

  for (const row of input.dailyRows) {
    if (row.no_data || moneyToCents(row.net_sales) <= 0) continue;
    const storeId = normalizeStoreId(row.store_key);
    const dates = salesDatesByStore.get(storeId) ?? new Set<string>();
    dates.add(row.business_date);
    salesDatesByStore.set(storeId, dates);
  }

  const excludedStores: RustyDaypartExcludedStore[] = [];
  for (const [storeId, salesDates] of salesDatesByStore) {
    const missingDates = [...salesDates]
      .filter((date) => !usableHourlyDates.has(`${storeId}:${date}`))
      .sort();
    if (missingDates.length === 0) continue;

    const salesDays = salesDates.size;
    excludedStores.push({
      storeId,
      storeName: input.storeNames.get(storeId) ?? `Store #${storeId}`,
      salesDays,
      coveredDays: salesDays - missingDates.length,
      missingCurrentDays: missingDates.length,
      firstMissingDate: missingDates[0],
      lastMissingDate: missingDates[missingDates.length - 1],
      reason:
        missingDates.length === salesDays
          ? "no_hourly_data"
          : "partial_hourly_data",
    });
  }

  excludedStores.sort(
    (a, b) =>
      b.missingCurrentDays / b.salesDays - a.missingCurrentDays / a.salesDays ||
      a.storeName.localeCompare(b.storeName, "en-US", {
        numeric: true,
        sensitivity: "base",
      }),
  );

  return {
    isComplete: excludedStores.length === 0,
    excludedStores,
  };
}
