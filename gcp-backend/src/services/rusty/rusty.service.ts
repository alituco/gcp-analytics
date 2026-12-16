import { hourlyDayCount } from "../../utils/hourlyWeekday";
import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../accessV2/sqlScope";
import { getAccessExecution } from "../accessV2/runtime";
import { useSharedSales } from "../sales/dashboardSources";
import {
  momosCoversRequestedStores,
  momosReadableStoreNumbers,
} from "../accessV2/momosScope";
/**
 * Rusty Taco service layer.
 *
 * Only opted-in sales dashboards use shared facts. Report, export, annual
 * and royalty calculations keep their existing readers.
 */
import { pool } from "../../config/db";
import { getMomosRatingsMap } from "../momos/momos.service";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";
import { getRustyAuthoritativeDailySalesTrafficForDates } from "../../repositories/plumIngestion.repo";
import {
  getDaypartForHour,
  getDaypartProfile,
} from "../dayparts/daypartProfiles";
import {
  aggregateRustyAuthoritativeRows,
  aggregateRustyAuthoritativeRowsByDate,
  aggregateRustyAuthoritativeRowsByStore,
  buildRustyDaypartCoverage,
  type RustyDashboardDailyRow,
  type RustyDaypartCoverage,
  type RustyHourlyCoverageRow,
} from "./rustyAuthoritativeDashboardMetrics";

import type {
  KpiResponse,
  DailyDataPointResponse,
  TimeHorizonResponse,
  StorePerformanceResponse,
  SalesChannelResponse,
  QuartileResponse,
  SegmentResponse,
  DaypartSalesResponse,
  RustyDashboardResponse,
} from "../../models/rusty.types";

const BRAND_KEY = "rusty_taco";
const CORPORATE_STORE_ID = 536;

// ── helpers ─────────────────────────────────────────────────────────────────

/** cents → dollars, rounded to 2 decimals */
function c2d(cents: number): number {
  return Math.round(cents) / 100;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function nullableNum(v: string | number | null | undefined): number | null {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v === "") return null;
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : null;
}

function num(v: string | number | null | undefined): number {
  if (v == null) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v === "") return 0;
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : 0;
}

function pctChange(cur: number, prev: number): number {
  if (prev === 0) return cur === 0 ? 0 : 100;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
}

function reportComparablePctChange(cur: number, prev: number): number | null {
  return prev === 0 ? null : pctChange(cur, prev);
}

function normalizedText(
  v: string | number | null | undefined,
  fallback = "Unknown",
): string {
  const s = String(v ?? "").trim();
  return s === "" ? fallback : s;
}

function revCenterGroupKey(revCenterId: string): string {
  return revCenterId;
}

function storeIdsParam(storeIds?: number[]): number[] | null {
  if (!storeIds || storeIds.length === 0) return null;
  return [...new Set(storeIds.filter((n) => Number.isFinite(n) && n > 0))];
}

async function fetchAuthoritativeDailyRows(
  startDate: string,
  endDate: string,
  storeIds?: number[],
): Promise<RustyDashboardDailyRow[]> {
  if (Array.isArray(storeIds) && storeIds.length === 0) return [];
  if (useSharedSales(BRAND_KEY, "daily")) {
    // sales_daily already excludes missing reports and resolves independent
    // traffic/sales overrides. Keep the legacy store-key filter and ordering.
    const sql = `
      SELECT s.store_key, d.business_date::text AS business_date,
             (d.net_sales_cents * 0.01)::text AS net_sales,
             d.trans_count::int AS trans_count, false AS no_data
      FROM sales_history.sales_daily d
      JOIN public.stores s ON s.id = d.store_id AND s.brand_key = d.brand_key
      WHERE d.brand_key = $1
        AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
        AND d.business_date BETWEEN $2::date AND $3::date
        AND (
          $4::text[] IS NULL
          OR s.store_key = ANY($4)
          OR COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') = ANY($4)
        )
      ORDER BY d.business_date, s.store_key
    `;
    const { rows } = await queryWithAccessScope<RustyDashboardDailyRow>(
      pool,
      BRAND_KEY,
      sql,
      [BRAND_KEY, startDate, endDate, storeIds?.map(String) ?? null],
    );
    return rows;
  }
  return getRustyAuthoritativeDailySalesTrafficForDates(
    startDate,
    endDate,
    storeIds,
  );
}

function unionStoreScopes(
  first?: number[],
  second?: number[],
): number[] | undefined {
  if (!first || !second) return undefined;
  return [
    ...new Set(
      [...first, ...second].filter(
        (storeId) => Number.isFinite(storeId) && storeId > 0,
      ),
    ),
  ];
}

function normalizedStoreNameMap(
  stores: Awaited<ReturnType<typeof getBrandStoreMetadata>>,
): Map<string, string> {
  return new Map(
    stores.map((store) => [
      String(normalizeStoreIdNum(store.store_key) ?? store.store_key),
      normalizedText(store.display_name, `Store #${store.store_key}`),
    ]),
  );
}

function normalizeStoreIdNum(raw: string | null | undefined): number | null {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const normalized = text.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

async function resolveCompScopedStoreIds(
  storeIds?: number[],
  opts?: { includeCorporate?: boolean },
): Promise<number[]> {
  const includeCorporate = opts?.includeCorporate ?? true;
  const scopedStoreIds = storeIdsParam(storeIds);
  const storeMeta = await getBrandStoreMetadata(BRAND_KEY);

  const compEligible = new Set<number>();
  for (const store of storeMeta) {
    const sid = normalizeStoreIdNum(store.store_key);
    if (!sid) continue;
    if ((includeCorporate && sid === CORPORATE_STORE_ID) || store.comp) {
      compEligible.add(sid);
    }
  }

  if (scopedStoreIds && scopedStoreIds.length > 0) {
    return scopedStoreIds.filter((sid) => compEligible.has(sid));
  }

  return [...compEligible].sort((a, b) => a - b);
}

// ── date math (UTC-safe) ────────────────────────────────────────────────────

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return toYMD(d);
}

/** Shift a YYYY-MM-DD by `n` weeks (e.g. -52 = 364 days back). */
function shiftWeeks(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n * 7);
  return toYMD(d);
}

/** First day of the year containing `ymd` */
function yearStart(ymd: string): string {
  return ymd.slice(0, 5) + "01-01";
}

/** Resolve a time-range code ("1D","1W","1M","3M") into [startDate, endDate] */
function resolveRange(
  asOf: string,
  range: string,
): { startDate: string; endDate: string } {
  const endDate = asOf;
  switch (range) {
    case "1D":
      return { startDate: endDate, endDate };
    case "1W":
      return { startDate: addDays(endDate, -6), endDate };
    case "1M":
      return { startDate: addDays(endDate, -29), endDate };
    case "3M":
      return { startDate: addDays(endDate, -89), endDate };
    case "YTD":
      return { startDate: yearStart(endDate), endDate };
    case "1Y":
      return { startDate: addDays(endDate, -364), endDate };
    default:
      return { startDate: addDays(endDate, -29), endDate };
  }
}

// ── sql helpers ─────────────────────────────────────────────────────────────

function periodAggSql() {
  return `
SELECT
  COALESCE(SUM(d.check_count), 0)       AS check_count,
  COALESCE(SUM(d.guest_count), 0)       AS guest_count,
  COALESCE(SUM(d.net_sales_cents), 0)   AS net_sales_cents,
  COALESCE(SUM(d.gross_sales_cents), 0) AS gross_sales_cents,
  COALESCE(SUM(d.taxes_cents), 0)       AS taxes_cents,
  COALESCE(SUM(d.total_cents), 0)       AS total_cents,
  COALESCE(SUM(d.tips_cents), 0)        AS tips_cents,
  COALESCE(SUM(d.discounts_cents), 0)   AS discounts_cents
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
  `.trim();
}

function storePeriodAggSql() {
  return `
SELECT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  COALESCE(SUM(d.net_sales_cents), 0) AS net_sales_cents
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
GROUP BY 1, 2
ORDER BY net_sales_cents DESC
  `.trim();
}

function channelAggSql() {
  return `
SELECT
  COALESCE(NULLIF(d.rev_center_id, ''), 'Unknown') AS rev_center_id,
  COALESCE(SUM(d.check_count), 0)               AS check_count,
  COALESCE(SUM(d.net_sales_cents), 0)           AS net_sales_cents,
  COALESCE(SUM(d.guest_count), 0)               AS guest_count,
  COALESCE(SUM(d.gross_sales_cents), 0)         AS gross_sales_cents
FROM serving.fact_store_day_channel d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
GROUP BY COALESCE(NULLIF(d.rev_center_id, ''), 'Unknown')
ORDER BY net_sales_cents DESC
  `.trim();
}

async function queryPeriodAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await queryWithAccessScope(pool, BRAND_KEY, periodAggSql(), [
    BRAND_KEY,
    startDate,
    endDate,
    storeIdsParam(storeIds),
  ]);
  return rows[0] ?? {};
}

async function queryStorePeriodAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    storePeriodAggSql(),
    [BRAND_KEY, startDate, endDate, storeIdsParam(storeIds)],
  );
  return rows as Array<Record<string, string | number | null>>;
}

async function queryChannelAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    channelAggSql(),
    [BRAND_KEY, startDate, endDate, storeIdsParam(storeIds)],
  );
  return rows as Array<Record<string, string | number | null>>;
}

// ── public: full dashboard endpoint ─────────────────────────────────────────

export interface DashboardOpts {
  /** YYYY-MM-DD — the "as of" date (defaults to yesterday) */
  asOf: string;
  /** Store numeric IDs to filter; empty = all stores */
  storeIds?: number[];
  /** Authorized store population for Total System Sales in both years. */
  systemStoreIds?: number[];
  /** Replace Total System Sales with the selected scope's Momos rating. */
  showMomosRating?: boolean;
  /** Time range code for KPIs (1D, 1W, 1M, 3M) */
  kpiRange?: string;
  /** Time range code for the trend chart (1D, 1W, 1M, 3M, YTD, 1Y) */
  chartRange?: string;
  /** Time range code for the leaderboard (1D, 1W, 1M, 3M) */
  leaderboardRange?: string;
}

export async function getRustyDashboard(
  opts: DashboardOpts,
): Promise<RustyDashboardResponse> {
  const {
    asOf,
    storeIds,
    systemStoreIds,
    showMomosRating = false,
    kpiRange = "1D",
    chartRange = "1M",
    leaderboardRange = "1M",
  } = opts;
  const [compStoreIds, compOnlyStoreIds] = await Promise.all([
    resolveCompScopedStoreIds(storeIds),
    resolveCompScopedStoreIds(storeIds, { includeCorporate: false }),
  ]);

  // Run all independent queries in parallel
  const [
    kpis,
    dailyTrend,
    timeHorizons,
    leaderboard,
    salesChannels,
    quartiles,
  ] = await Promise.all([
    fetchKpis(
      asOf,
      kpiRange,
      storeIds,
      compStoreIds,
      systemStoreIds,
      showMomosRating,
    ),
    fetchDailyTrend(asOf, chartRange, systemStoreIds ?? storeIds),
    fetchTimeHorizons(asOf, storeIds, systemStoreIds),
    fetchLeaderboard(asOf, leaderboardRange, storeIds, compOnlyStoreIds),
    fetchSalesChannels(asOf, storeIds),
    fetchQuartiles(asOf, storeIds),
  ]);

  return {
    brand: "rusty_taco",
    asOf,
    kpis,
    dailyTrend,
    timeHorizons,
    topPerformers: leaderboard.top,
    bottomPerformers: leaderboard.bottom,
    salesChannels,
    quartiles,
  };
}

// ── public: individual endpoints (for more granular frontend calls) ─────────

export async function getRustyKpis(
  asOf: string,
  range: string,
  storeIds?: number[],
  systemStoreIds?: number[],
  showMomosRating = false,
): Promise<KpiResponse[]> {
  return fetchKpis(
    asOf,
    range,
    storeIds,
    undefined,
    systemStoreIds,
    showMomosRating,
  );
}

export async function getRustyDailyTrend(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<DailyDataPointResponse[]> {
  return fetchDailyTrend(asOf, range, storeIds);
}

export async function getRustyTimeHorizons(
  asOf: string,
  storeIds?: number[],
  systemStoreIds?: number[],
): Promise<TimeHorizonResponse[]> {
  return fetchTimeHorizons(asOf, storeIds, systemStoreIds);
}

export async function getRustyLeaderboard(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<{
  topPerformers: StorePerformanceResponse[];
  bottomPerformers: StorePerformanceResponse[];
}> {
  const compOnlyStoreIds = await resolveCompScopedStoreIds(storeIds, {
    includeCorporate: false,
  });
  const lb = await fetchLeaderboard(asOf, range, storeIds, compOnlyStoreIds);
  return { topPerformers: lb.top, bottomPerformers: lb.bottom };
}

export async function getRustySalesChannels(
  asOf: string,
  storeIds?: number[],
): Promise<SalesChannelResponse[]> {
  return fetchSalesChannels(asOf, storeIds);
}

export async function getRustyQuartiles(
  asOf: string,
  range: string,
  storeIds?: number[],
  focusStoreId?: number,
): Promise<QuartileResponse[]> {
  void range;
  return fetchQuartiles(asOf, storeIds, focusStoreId);
}

export async function getRustySegments(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<SegmentResponse[]> {
  return fetchSegments(asOf, range, storeIds);
}

export async function getRustyDaypartSales(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<DaypartSalesResponse[]> {
  return (await fetchDaypartSalesWithCoverage(asOf, range, storeIds))
    .daypartSales;
}

export async function getRustyDaypartSalesWithCoverage(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<{
  daypartSales: DaypartSalesResponse[];
  daypartCoverage: RustyDaypartCoverage;
}> {
  return fetchDaypartSalesWithCoverage(asOf, range, storeIds);
}

export async function getRustyStores(asOf: string) {
  // Look back 90 days from asOf to find stores with data
  const startDate = addDays(asOf, -90);
  const sql = `
SELECT DISTINCT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  CASE
    WHEN s.store_key ~ '^[0-9]+$'
      THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    ELSE NULL
  END AS store_id_num,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
ORDER BY store_id_num ASC NULLS LAST, store_id ASC
  `.trim();
  const { rows } = await queryWithAccessScope(pool, BRAND_KEY, sql, [
    BRAND_KEY,
    startDate,
    asOf,
  ]);
  return rows.map((r) => ({
    storeId: (r.store_id as string | null) ?? "",
    storeIdNum: num(r.store_id_num as string | number | null),
    storeName:
      (r.store_name as string | null) ?? (r.store_id as string | null) ?? "",
  }));
}

export interface RustyAnnualMonthPoint {
  month: string; // YYYY-MM-DD (first of month)
  monthLabel: string; // Jan, Feb, ...
  netSales: number;
  transCount: number;
  lyNetSales: number;
  yoyPct: number;
}

export interface RustyAnnualStoreRanking {
  rank: number;
  storeId: string;
  storeKey: string;
  storeName: string;
  state: string;
  city: string;
  isComp: boolean;
  netSales: number;
  transCount: number;
  avgCheck: number;
}

export interface RustyAnnualKpis {
  netSales: number;
  transCount: number;
  auv: number;
  avgCheck: number;
  netSalesYoyPct: number;
  transCountYoyPct: number;
  storeCount: number;
}

export interface RustyAnnualResponse {
  brand: string;
  year: number;
  yearLY: number;
  kpis: RustyAnnualKpis;
  monthlyTrend: RustyAnnualMonthPoint[];
  storeRankings: RustyAnnualStoreRanking[];
}

type AnnualTotalsRow = {
  netSalesCents: number;
  transCount: number;
  storeCount: number;
};

type AnnualMonthAggRow = {
  monthStart: string;
  netSalesCents: number;
  transCount: number;
};

type AnnualStoreAggRow = {
  storeId: string;
  storeKey: string;
  storeName: string;
  address: string | null;
  isComp: boolean;
  netSalesCents: number;
  transCount: number;
};

function startOfYearDate(year: number): string {
  return `${year}-01-01`;
}

function endOfYearDate(year: number): string {
  return `${year}-12-31`;
}

function monthStartYmd(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

function annualTotalsSql() {
  return `
SELECT
  COALESCE(SUM(d.net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(d.check_count), 0) AS trans_count,
  COALESCE(COUNT(DISTINCT d.store_id), 0) AS store_count
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
  `.trim();
}

async function queryAnnualTotals(input: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): Promise<AnnualTotalsRow> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    annualTotalsSql(),
    [BRAND_KEY, input.startDate, input.endDate, storeIdsParam(input.storeIds)],
  );
  const row = (rows[0] ?? {}) as Record<string, string | number | null>;
  return {
    netSalesCents: num(row.net_sales_cents),
    transCount: num(row.trans_count),
    storeCount: num(row.store_count),
  };
}

function annualMonthlySql() {
  return `
SELECT
  date_trunc('month', d.business_date)::date::text AS month_start,
  COALESCE(SUM(d.net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(d.check_count), 0) AS trans_count
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
GROUP BY 1
ORDER BY 1 ASC
  `.trim();
}

async function queryAnnualMonthlyAgg(input: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): Promise<AnnualMonthAggRow[]> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    annualMonthlySql(),
    [BRAND_KEY, input.startDate, input.endDate, storeIdsParam(input.storeIds)],
  );
  return (rows as Array<Record<string, string | number | null>>).map((row) => ({
    monthStart: normalizedText(row.month_start, ""),
    netSalesCents: num(row.net_sales_cents),
    transCount: num(row.trans_count),
  }));
}

function annualStoreAggSql() {
  return `
SELECT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  s.store_key AS store_key,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  p.address AS address,
  COALESCE(s.comp, false) AS is_comp,
  COALESCE(SUM(d.net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(d.check_count), 0) AS trans_count
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
LEFT JOIN public.store_site_profile p ON p.store_id = s.id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND s.brand_key = $1
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
GROUP BY 1, 2, 3, 4, 5, s.store_key
ORDER BY
  net_sales_cents DESC,
  CASE
    WHEN s.store_key ~ '^[0-9]+$'
      THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    ELSE 2147483647
  END ASC,
  store_name ASC
  `.trim();
}

async function queryAnnualStoreAgg(input: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): Promise<AnnualStoreAggRow[]> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    annualStoreAggSql(),
    [BRAND_KEY, input.startDate, input.endDate, storeIdsParam(input.storeIds)],
  );
  return (rows as Array<Record<string, string | number | boolean | null>>).map(
    (row) => ({
      storeId: normalizedText(row.store_id as string | number | null, "0"),
      storeKey: normalizedText(row.store_key as string | number | null, "0"),
      storeName: normalizedText(
        row.store_name as string | number | null,
        normalizedText(row.store_key as string | number | null, "0"),
      ),
      address:
        typeof row.address === "string" && row.address.trim() !== ""
          ? row.address.trim()
          : null,
      isComp:
        typeof row.is_comp === "boolean"
          ? row.is_comp
          : String(row.is_comp ?? "").toLowerCase() === "true" ||
            String(row.is_comp ?? "").toLowerCase() === "t" ||
            num(row.is_comp as string | number | null) === 1,
      netSalesCents: num(row.net_sales_cents as string | number | null),
      transCount: num(row.trans_count as string | number | null),
    }),
  );
}

async function resolveAnnualYear(storeIds?: number[]): Promise<number> {
  const asOf = await resolveLatestBusinessDate(storeIds);
  const parsed = Number.parseInt(asOf.slice(0, 4), 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`failed to resolve annual year from asOf=${asOf}`);
  }
  return parsed;
}

export async function getRustyAnnual(input: {
  year?: number;
  storeIds?: number[];
}): Promise<RustyAnnualResponse> {
  const resolvedYear =
    input.year ??
    (await resolveAnnualYear(input.storeIds).catch(() => resolveAnnualYear()));
  const yearLY = resolvedYear - 1;

  const startDate = startOfYearDate(resolvedYear);
  const endDate = endOfYearDate(resolvedYear);
  const lyStartDate = startOfYearDate(yearLY);
  const lyEndDate = endOfYearDate(yearLY);

  const [totals, lyTotals, monthlyCur, monthlyLy, rankingRows] =
    await Promise.all([
      queryAnnualTotals({
        startDate,
        endDate,
        storeIds: input.storeIds,
      }),
      queryAnnualTotals({
        startDate: lyStartDate,
        endDate: lyEndDate,
        storeIds: input.storeIds,
      }),
      queryAnnualMonthlyAgg({
        startDate,
        endDate,
        storeIds: input.storeIds,
      }),
      queryAnnualMonthlyAgg({
        startDate: lyStartDate,
        endDate: lyEndDate,
        storeIds: input.storeIds,
      }),
      queryAnnualStoreAgg({
        startDate,
        endDate,
        storeIds: input.storeIds,
      }),
    ]);

  const monthlyCurByMonth = new Map(
    monthlyCur.map((row) => [row.monthStart, row]),
  );
  const monthlyLyByMonth = new Map(
    monthlyLy.map((row) => [row.monthStart, row]),
  );

  const monthlyTrend: RustyAnnualMonthPoint[] = [];
  for (let month = 1; month <= 12; month += 1) {
    const monthStart = monthStartYmd(resolvedYear, month);
    const lyMonthStart = monthStartYmd(yearLY, month);
    const cur = monthlyCurByMonth.get(monthStart);
    const ly = monthlyLyByMonth.get(lyMonthStart);
    const netSales = c2d(cur?.netSalesCents ?? 0);
    const lyNetSales = c2d(ly?.netSalesCents ?? 0);
    const monthLabel = new Intl.DateTimeFormat("en-US", {
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${monthStart}T00:00:00Z`));
    monthlyTrend.push({
      month: monthStart,
      monthLabel,
      netSales,
      transCount: cur?.transCount ?? 0,
      lyNetSales,
      yoyPct: pctChange(netSales, lyNetSales),
    });
  }

  const storeRankings = rankingRows
    .filter((row) => row.netSalesCents > 0 || row.transCount > 0)
    .map((row, index): RustyAnnualStoreRanking => {
      const cleanName = sanitizeStoreDisplayName(row.storeName, row.storeKey);
      const addressLocation = parseCityStateFromAddress(row.address);
      const fallbackLocation = deriveCityState(cleanName);
      const city = addressLocation?.city ?? fallbackLocation.city;
      const state = addressLocation?.state ?? fallbackLocation.state;
      const netSales = c2d(row.netSalesCents);
      const avgCheck =
        row.transCount > 0 ? round2(netSales / row.transCount) : 0;
      return {
        rank: index + 1,
        storeId: row.storeId,
        storeKey: row.storeKey,
        storeName: cleanName,
        state,
        city,
        isComp: row.isComp,
        netSales,
        transCount: row.transCount,
        avgCheck,
      };
    });

  const netSales = c2d(totals.netSalesCents);
  const lyNetSales = c2d(lyTotals.netSalesCents);
  const transCount = totals.transCount;
  const lyTransCount = lyTotals.transCount;
  const storeCount =
    totals.storeCount > 0 ? totals.storeCount : storeRankings.length;

  return {
    brand: BRAND_KEY,
    year: resolvedYear,
    yearLY,
    kpis: {
      netSales,
      transCount,
      auv: storeCount > 0 ? round2(netSales / storeCount) : 0,
      avgCheck: transCount > 0 ? round2(netSales / transCount) : 0,
      netSalesYoyPct: pctChange(netSales, lyNetSales),
      transCountYoyPct: pctChange(transCount, lyTransCount),
      storeCount,
    },
    monthlyTrend,
    storeRankings,
  };
}

export type RustyRoyaltyPeriod =
  | "LAST_WEEK"
  | "WTD"
  | "MTD"
  | "QTD"
  | "YTD"
  | "4W"
  | "13W";

export interface RustyRoyaltyStore {
  storeId: string;
  storeKey: string;
  storeName: string;
  city: string;
  state: string;
  royaltyRateAsOf: number | null;
  adFundRateAsOf: number | null;
  netSales: number;
  netSalesLY: number;
  yoyPct: number;
  royalty: number;
  royaltyLY: number;
  adFund: number;
  adFundLY: number;
  total: number;
  totalLY: number;
  transCount: number;
}

export interface RustyRoyaltyTotals {
  netSales: number;
  netSalesLY: number;
  yoyPct: number;
  royalty: number;
  royaltyLY: number;
  adFund: number;
  adFundLY: number;
  total: number;
  totalLY: number;
  storeCount: number;
}

export interface RustyRoyaltyResponse {
  brand: string;
  period: RustyRoyaltyPeriod;
  asOf: string;
  start: string;
  end: string;
  royaltyRate: number;
  adFundRate: number;
  stores: RustyRoyaltyStore[];
  totals: RustyRoyaltyTotals;
}

type RoyaltyStoreAggRow = {
  storeId: string;
  storeKey: string;
  storeName: string;
  address: string | null;
  royaltyRateAsOf: number | null;
  adFundRateAsOf: number | null;
  netSales: number;
  transCount: number;
  royalty: number;
  adFund: number;
};

function startOfMonth(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

function startOfQuarter(ymd: string): string {
  const year = ymd.slice(0, 4);
  const month = Number.parseInt(ymd.slice(5, 7), 10);
  if (!Number.isFinite(month) || month < 1 || month > 12) {
    return `${year}-01-01`;
  }
  const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
  return `${year}-${String(quarterStartMonth).padStart(2, "0")}-01`;
}

function startOfRoyaltyWeekMonday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay(); // Sun=0 ... Sat=6
  const mondayOffset = (day + 6) % 7; // Mon=0 ... Sun=6
  d.setUTCDate(d.getUTCDate() - mondayOffset);
  return toYMD(d);
}

function resolveRoyaltyWindow(input: {
  period: RustyRoyaltyPeriod;
  asOf: string;
}): { startDate: string; endDate: string } {
  const { period, asOf } = input;
  switch (period) {
    case "LAST_WEEK": {
      const currentWeekStart = startOfRoyaltyWeekMonday(asOf);
      return {
        startDate: addDays(currentWeekStart, -7),
        endDate: addDays(currentWeekStart, -1),
      };
    }
    case "WTD":
      return { startDate: startOfRoyaltyWeekMonday(asOf), endDate: asOf };
    case "MTD":
      return { startDate: startOfMonth(asOf), endDate: asOf };
    case "QTD":
      return { startDate: startOfQuarter(asOf), endDate: asOf };
    case "YTD":
      return { startDate: yearStart(asOf), endDate: asOf };
    case "4W":
      return { startDate: addDays(asOf, -27), endDate: asOf };
    case "13W":
      return { startDate: addDays(asOf, -90), endDate: asOf };
    default:
      return { startDate: startOfMonth(asOf), endDate: asOf };
  }
}

function parseCityStateFromAddress(
  address: string | null | undefined,
): { city: string; state: string } | null {
  const raw = String(address ?? "").trim();
  if (!raw) return null;

  const commaDelimited = raw.match(
    /,\s*([^,]+?)\s*,\s*([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/u,
  );
  if (commaDelimited) {
    return {
      city: commaDelimited[1].trim(),
      state: normalizeStateName(commaDelimited[2]),
    };
  }

  const noCommaState = raw.match(
    /,\s*([^,]+?)\s+([A-Za-z]{2})\s+\d{5}(?:-\d{4})?\s*$/u,
  );
  if (noCommaState) {
    return {
      city: noCommaState[1].trim(),
      state: normalizeStateName(noCommaState[2]),
    };
  }

  return null;
}

function royaltyStoreAggSql() {
  return `
SELECT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  s.store_key AS store_key,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  p.address AS address,
  (rr_asof.royalty_rate_bps::double precision / 10000.0) AS royalty_rate_as_of,
  (ar_asof.ad_fund_rate_bps::double precision / 10000.0) AS ad_fund_rate_as_of,
  COALESCE(SUM(d.net_sales), 0) AS net_sales,
  COALESCE(SUM(d.trans_count), 0) AS trans_count,
  COALESCE(
    SUM(
      (d.net_sales::numeric * COALESCE(rr.royalty_rate_bps, 0)::numeric) / 10000.0
    ),
    0
  ) AS royalty,
  COALESCE(
    SUM(
      (d.net_sales::numeric * COALESCE(ar.ad_fund_rate_bps, 0)::numeric) / 10000.0
    ),
    0
  ) AS ad_fund
FROM public.stores s
JOIN public.franchisee_invoice_store_settings invoice_cfg
  ON invoice_cfg.store_id = s.id
 AND invoice_cfg.brand_key = s.brand_key
 AND invoice_cfg.invoice_generation_enabled = true
LEFT JOIN public.store_site_profile p
  ON p.store_id = s.id
LEFT JOIN public.plum_daily_store_sales d
  ON d.store_id = s.id
 AND d.brand_key = $1
 AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
 AND d.business_date BETWEEN $2::date AND $3::date
LEFT JOIN LATERAL (
  SELECT r.royalty_rate_bps
  FROM public.store_royalty_rates r
  WHERE r.brand_key = s.brand_key
    AND r.store_key = s.store_key
    AND d.business_date IS NOT NULL
    AND r.effective_start_date <= d.business_date
    AND (r.effective_end_date IS NULL OR r.effective_end_date >= d.business_date)
  ORDER BY r.effective_start_date DESC
  LIMIT 1
) rr ON true
LEFT JOIN LATERAL (
  SELECT r.ad_fund_rate_bps
  FROM public.store_ad_fund_rates r
  WHERE r.brand_key = s.brand_key
    AND r.store_key = s.store_key
    AND d.business_date IS NOT NULL
    AND r.effective_start_date <= d.business_date
    AND (r.effective_end_date IS NULL OR r.effective_end_date >= d.business_date)
  ORDER BY r.effective_start_date DESC
  LIMIT 1
) ar ON true
LEFT JOIN LATERAL (
  SELECT r.royalty_rate_bps
  FROM public.store_royalty_rates r
  WHERE r.brand_key = s.brand_key
    AND r.store_key = s.store_key
    AND r.effective_start_date <= $5::date
    AND (r.effective_end_date IS NULL OR r.effective_end_date >= $5::date)
  ORDER BY r.effective_start_date DESC
  LIMIT 1
) rr_asof ON true
LEFT JOIN LATERAL (
  SELECT r.ad_fund_rate_bps
  FROM public.store_ad_fund_rates r
  WHERE r.brand_key = s.brand_key
    AND r.store_key = s.store_key
    AND r.effective_start_date <= $5::date
    AND (r.effective_end_date IS NULL OR r.effective_end_date >= $5::date)
  ORDER BY r.effective_start_date DESC
  LIMIT 1
) ar_asof ON true
WHERE s.brand_key = $1
  AND ${postgresAccessPredicate({ store: "s.id" })}
  AND (s.is_active = true OR ${Boolean(getAccessExecution())})
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
GROUP BY 1, 2, 3, 4, 5, 6, s.store_key
ORDER BY
  CASE
    WHEN s.store_key ~ '^[0-9]+$'
      THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    ELSE 2147483647
  END ASC,
  store_name ASC
  `.trim();
}

async function queryRoyaltyStoreAgg(input: {
  startDate: string;
  endDate: string;
  asOf: string;
  storeIds?: number[];
}): Promise<RoyaltyStoreAggRow[]> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    royaltyStoreAggSql(),
    [
      BRAND_KEY,
      input.startDate,
      input.endDate,
      storeIdsParam(input.storeIds),
      input.asOf,
    ],
  );

  return (rows as Array<Record<string, string | number | null>>).map((row) => ({
    storeId: normalizedText(row.store_id as string | number | null, "0"),
    storeKey: normalizedText(row.store_key as string | number | null, "0"),
    storeName: normalizedText(
      row.store_name as string | number | null,
      normalizedText(row.store_key as string | number | null, "0"),
    ),
    address:
      typeof row.address === "string" && row.address.trim() !== ""
        ? row.address.trim()
        : null,
    royaltyRateAsOf: nullableNum(
      row.royalty_rate_as_of as string | number | null,
    ),
    adFundRateAsOf: nullableNum(
      row.ad_fund_rate_as_of as string | number | null,
    ),
    netSales: num(row.net_sales as string | number | null),
    transCount: num(row.trans_count as string | number | null),
    royalty: num(row.royalty as string | number | null),
    adFund: num(row.ad_fund as string | number | null),
  }));
}

export async function getRustyRoyalty(input: {
  period: RustyRoyaltyPeriod;
  asOf?: string;
  storeIds?: number[];
}): Promise<RustyRoyaltyResponse> {
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  const current = resolveRoyaltyWindow({ period: input.period, asOf });
  const ly = {
    startDate: shiftWeeks(current.startDate, -52),
    endDate: shiftWeeks(current.endDate, -52),
  };

  const [curRows, lyRows] = await Promise.all([
    queryRoyaltyStoreAgg({
      startDate: current.startDate,
      endDate: current.endDate,
      asOf: current.endDate,
      storeIds: input.storeIds,
    }),
    queryRoyaltyStoreAgg({
      startDate: ly.startDate,
      endDate: ly.endDate,
      asOf: ly.endDate,
      storeIds: input.storeIds,
    }),
  ]);

  const currentByStore = new Map(curRows.map((row) => [row.storeId, row]));
  const lyByStore = new Map(lyRows.map((row) => [row.storeId, row]));
  const storeIds = [
    ...new Set([...currentByStore.keys(), ...lyByStore.keys()]),
  ];

  const stores = storeIds
    .map((storeId): RustyRoyaltyStore => {
      const cur = currentByStore.get(storeId);
      const prev = lyByStore.get(storeId);
      const source = cur ?? prev;

      const resolvedStoreKey = source?.storeKey ?? storeId;
      const resolvedStoreName = sanitizeStoreDisplayName(
        source?.storeName ?? resolvedStoreKey,
        resolvedStoreKey,
      );
      const addressLocation = parseCityStateFromAddress(source?.address);
      const fallbackLocation = deriveCityState(resolvedStoreName);
      const city = addressLocation?.city ?? fallbackLocation.city;
      const state = addressLocation?.state ?? fallbackLocation.state;

      const netSales = round2(cur?.netSales ?? 0);
      const netSalesLY = round2(prev?.netSales ?? 0);
      const royalty = round2(cur?.royalty ?? 0);
      const royaltyLY = round2(prev?.royalty ?? 0);
      const adFund = round2(cur?.adFund ?? 0);
      const adFundLY = round2(prev?.adFund ?? 0);
      const total = round2(royalty + adFund);
      const totalLY = round2(royaltyLY + adFundLY);

      return {
        storeId,
        storeKey: resolvedStoreKey,
        storeName: resolvedStoreName,
        city,
        state,
        royaltyRateAsOf: cur?.royaltyRateAsOf ?? prev?.royaltyRateAsOf ?? null,
        adFundRateAsOf: cur?.adFundRateAsOf ?? prev?.adFundRateAsOf ?? null,
        netSales,
        netSalesLY,
        yoyPct: pctChange(netSales, netSalesLY),
        royalty,
        royaltyLY,
        adFund,
        adFundLY,
        total,
        totalLY,
        transCount: cur?.transCount ?? 0,
      };
    })
    .filter(
      (row) =>
        row.netSales > 0 ||
        row.netSalesLY > 0 ||
        row.royalty > 0 ||
        row.royaltyLY > 0 ||
        row.adFund > 0 ||
        row.adFundLY > 0 ||
        row.transCount > 0,
    );

  const totals = stores.reduce<RustyRoyaltyTotals>(
    (acc, row) => {
      acc.netSales += row.netSales;
      acc.netSalesLY += row.netSalesLY;
      acc.royalty += row.royalty;
      acc.royaltyLY += row.royaltyLY;
      acc.adFund += row.adFund;
      acc.adFundLY += row.adFundLY;
      acc.total += row.total;
      acc.totalLY += row.totalLY;
      return acc;
    },
    {
      netSales: 0,
      netSalesLY: 0,
      yoyPct: 0,
      royalty: 0,
      royaltyLY: 0,
      adFund: 0,
      adFundLY: 0,
      total: 0,
      totalLY: 0,
      storeCount: stores.length,
    },
  );
  totals.netSales = round2(totals.netSales);
  totals.netSalesLY = round2(totals.netSalesLY);
  totals.royalty = round2(totals.royalty);
  totals.royaltyLY = round2(totals.royaltyLY);
  totals.adFund = round2(totals.adFund);
  totals.adFundLY = round2(totals.adFundLY);
  totals.total = round2(totals.total);
  totals.totalLY = round2(totals.totalLY);
  totals.yoyPct = pctChange(totals.netSales, totals.netSalesLY);

  const royaltyRate =
    totals.netSales > 0 ? Math.max(0, totals.royalty / totals.netSales) : 0;
  const adFundRate =
    totals.netSales > 0 ? Math.max(0, totals.adFund / totals.netSales) : 0;

  return {
    brand: BRAND_KEY,
    period: input.period,
    asOf,
    start: current.startDate,
    end: current.endDate,
    royaltyRate,
    adFundRate,
    stores,
    totals,
  };
}

type RustyHourlyRow = {
  hour: number;
  net_sales: number;
  orders_count: number;
};

export type RustyHourlyPeriod = "DAY" | "WTD" | "PTD" | "QTD" | "YTD";

type RustyHourlyTotals = {
  net_sales: number;
  orders_count: number;
};

const DAYPART_DEFINITIONS = getDaypartProfile(BRAND_KEY);

function selectedHourlyCteSql() {
  const scope = `
  JOIN public.stores s
    ON s.id = h.store_id
   AND s.brand_key = h.brand_key
  WHERE h.brand_key = $1
    AND ${postgresAccessPredicate({ store: "h.store_id", date: "h.business_date" })}
    AND h.business_date BETWEEN $2::date AND $3::date
    AND (
      $4::int[] IS NULL
      OR (
        s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
      )
    )
    AND (
      $5::int IS NULL
      OR (
        s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = $5::int
      )
    )`;
  // Dayparts are part of the daily dashboard. Both use the hourly feed,
  // including late Plum buckets, grouped by clock hour on the business date.
  if (
    useSharedSales(BRAND_KEY, "daily") ||
    useSharedSales(BRAND_KEY, "hourly")
  ) {
    return `
selected_hourly AS (
  SELECT h.store_id, s.store_key, h.business_date,
         (h.hour % 24)::int AS hour_index,
         h.net_sales_cents, h.trans_count AS orders_count
  FROM sales_history.sales_hourly h${scope}
)`.trim();
  }

  // Original serving + Toast reader for rollback and other consumers.
  return `
selected_hourly AS (
  SELECT
    h.store_id,
    s.store_key,
    h.business_date,
    h.hour_of_day::int AS hour_index,
    COALESCE(h.net_sales_cents, 0)::bigint AS net_sales_cents,
    COALESCE(h.check_count, 0)::bigint AS orders_count
  FROM serving.fact_store_hour h${scope}
    AND NOT EXISTS (
      SELECT 1
      FROM public.pos_store_source_periods source_period
      WHERE source_period.brand_key = h.brand_key
        AND source_period.store_id = h.store_id
        AND source_period.source_system = 'toast_pos'
        AND source_period.enabled = true
        AND source_period.effective_start_date <= h.business_date
        AND (
          source_period.effective_end_date IS NULL
          OR source_period.effective_end_date >= h.business_date
        )
    )

  UNION ALL

  SELECT
    h.store_id,
    s.store_key,
    h.business_date,
    h.hour_index::int,
    ROUND(COALESCE(h.net_sales, 0) * 100)::bigint AS net_sales_cents,
    COALESCE(h.trans_count, 0)::bigint AS orders_count
  FROM public.toast_hourly_store_metrics h${scope}
    AND EXISTS (
      SELECT 1
      FROM public.pos_store_source_periods source_period
      WHERE source_period.brand_key = h.brand_key
        AND source_period.store_id = h.store_id
        AND source_period.source_system = 'toast_pos'
        AND source_period.enabled = true
        AND source_period.effective_start_date <= h.business_date
        AND (
          source_period.effective_end_date IS NULL
          OR source_period.effective_end_date >= h.business_date
        )
    )
)
  `.trim();
}

function hourlyAggSql() {
  return `
WITH ${selectedHourlyCteSql()}
SELECT
  hour_index AS hour,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(orders_count), 0)    AS orders_count
FROM selected_hourly
WHERE ($6::int IS NULL OR EXTRACT(DOW FROM business_date) = $6::int)
GROUP BY hour_index
ORDER BY hour_index ASC
  `.trim();
}

function hourlyCoverageSql() {
  return `
WITH ${selectedHourlyCteSql()}
SELECT
  COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0') AS store_id,
  business_date::text AS business_date,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(orders_count), 0) AS orders_count
FROM selected_hourly
GROUP BY store_key, business_date
ORDER BY store_key, business_date
  `.trim();
}

async function queryHourlyAgg(input: {
  startDate: string;
  endDate: string;
  allowedStoreIdNums: number[];
  selectedStoreIdNum: number | null;
  weekday?: number;
}): Promise<{ hourly: RustyHourlyRow[]; totals: RustyHourlyTotals }> {
  if (input.allowedStoreIdNums.length === 0) {
    return {
      hourly: [],
      totals: { net_sales: 0, orders_count: 0 },
    };
  }

  const { rows } = await queryWithAccessScope(pool, BRAND_KEY, hourlyAggSql(), [
    BRAND_KEY,
    input.startDate,
    input.endDate,
    storeIdsParam(input.allowedStoreIdNums),
    input.selectedStoreIdNum,
    input.weekday ?? null,
  ]);

  const hourly = (rows as Array<Record<string, string | number | null>>).map(
    (r) => ({
      hour: num(r.hour),
      net_sales: c2d(num(r.net_sales_cents)),
      orders_count: num(r.orders_count),
    }),
  );

  const totals = hourly.reduce<RustyHourlyTotals>(
    (acc, row) => ({
      net_sales: Math.round((acc.net_sales + row.net_sales) * 100) / 100,
      orders_count: acc.orders_count + row.orders_count,
    }),
    { net_sales: 0, orders_count: 0 },
  );

  return { hourly, totals };
}

async function queryHourlyCoverage(input: {
  startDate: string;
  endDate: string;
  allowedStoreIdNums: number[];
}): Promise<RustyHourlyCoverageRow[]> {
  if (input.allowedStoreIdNums.length === 0) return [];

  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    hourlyCoverageSql(),
    [
      BRAND_KEY,
      input.startDate,
      input.endDate,
      storeIdsParam(input.allowedStoreIdNums),
      null,
    ],
  );

  return (rows as Array<Record<string, string | number | null>>).map((row) => ({
    storeId: normalizedText(row.store_id, ""),
    businessDate: normalizedText(row.business_date, ""),
    netSalesCents: num(row.net_sales_cents),
    checkCount: num(row.orders_count),
  }));
}

function aggregateHourlyToDayparts(input: {
  current: RustyHourlyRow[];
  lastYear: RustyHourlyRow[];
}): DaypartSalesResponse[] {
  const seed = () =>
    new Map(
      DAYPART_DEFINITIONS.map((part) => [
        part.daypart,
        {
          ...part,
          sales: 0,
          traffic: 0,
          lastYearSales: 0,
        },
      ]),
    );

  const daypartMap = seed();
  for (const row of input.current) {
    const part = getDaypartForHour(BRAND_KEY, row.hour);
    if (!part) continue;
    const bucket = daypartMap.get(part.daypart);
    if (!bucket) continue;
    bucket.sales += row.net_sales;
    bucket.traffic += row.orders_count;
  }

  for (const row of input.lastYear) {
    const part = getDaypartForHour(BRAND_KEY, row.hour);
    if (!part) continue;
    const bucket = daypartMap.get(part.daypart);
    if (!bucket) continue;
    bucket.lastYearSales += row.net_sales;
  }

  const totalSales = [...daypartMap.values()].reduce(
    (sum, row) => sum + row.sales,
    0,
  );

  return DAYPART_DEFINITIONS.map((part) => {
    const row = daypartMap.get(part.daypart);
    const sales = round2(row?.sales ?? 0);
    const traffic = Math.round(row?.traffic ?? 0);
    const lastYearSales = round2(row?.lastYearSales ?? 0);
    return {
      daypart: part.daypart,
      window: part.window,
      sales,
      traffic,
      avgCheck: traffic > 0 ? round2(sales / traffic) : 0,
      salesMixPercent:
        totalSales > 0 ? Math.round((sales / totalSales) * 1000) / 10 : 0,
      lastYearSales,
      salesChangePercent: pctChange(sales, lastYearSales),
    };
  });
}

async function fetchDaypartSalesWithCoverage(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<{
  daypartSales: DaypartSalesResponse[];
  daypartCoverage: RustyDaypartCoverage;
}> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);
  const allowedStoreIdNums = storeIdsParam(storeIds) ?? [];

  const [current, lastYear, hourlyCoverageRows, dailyRows, storeMetadata] =
    await Promise.all([
      queryHourlyAgg({
        startDate,
        endDate,
        allowedStoreIdNums,
        selectedStoreIdNum: null,
      }),
      queryHourlyAgg({
        startDate: lyStart,
        endDate: lyEnd,
        allowedStoreIdNums,
        selectedStoreIdNum: null,
      }),
      queryHourlyCoverage({
        startDate,
        endDate,
        allowedStoreIdNums,
      }),
      fetchAuthoritativeDailyRows(startDate, endDate, storeIds),
      getBrandStoreMetadata(BRAND_KEY),
    ]);

  return {
    daypartSales: aggregateHourlyToDayparts({
      current: current.hourly,
      lastYear: lastYear.hourly,
    }),
    daypartCoverage: buildRustyDaypartCoverage({
      dailyRows,
      hourlyRows: hourlyCoverageRows,
      storeNames: normalizedStoreNameMap(storeMetadata),
    }),
  };
}

async function fetchQuartiles(
  asOf: string,
  storeIds?: number[],
  focusStoreId?: number,
): Promise<QuartileResponse[]> {
  if (storeIds && storeIds.length === 0) {
    return computeQuartiles([], focusStoreId);
  }

  const fiscalBounds = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
  const [curRows, lyRows] = await Promise.all([
    queryStorePeriodAgg(
      fiscalBounds.qtd.startDate,
      fiscalBounds.qtd.endDate,
      storeIds,
    ),
    queryStorePeriodAgg(
      fiscalBounds.lyQtd.startDate,
      fiscalBounds.lyQtd.endDate,
      storeIds,
    ),
  ]);

  const lyMap = new Map<number, number>();
  for (const r of lyRows) {
    lyMap.set(
      num(r.store_id as string | number | null),
      num(r.net_sales_cents as string | number | null),
    );
  }

  const allStores: StoreWithSales[] = curRows.map((r) => {
    const storeId = (r.store_id as string | null) ?? "";
    const storeNum = num(storeId);
    return {
      storeId,
      storeName: (r.store_name as string | null) ?? storeId,
      netSalesCur: num(r.net_sales_cents as string | number | null),
      netSalesLy: lyMap.get(storeNum) ?? 0,
    };
  });

  return computeQuartiles(allStores, focusStoreId);
}

function startOfWeekMonday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return toYMD(d);
}

async function resolveHourlyPeriodWindow(
  asOf: string,
  period: RustyHourlyPeriod,
): Promise<{
  startDate: string;
  endDate: string;
  lyStartDate: string;
  lyEndDate: string;
}> {
  if (period === "DAY" || period === "WTD") {
    const startDate = period === "DAY" ? asOf : startOfWeekMonday(asOf);
    const endDate = asOf;
    return {
      startDate,
      endDate,
      lyStartDate: shiftWeeks(startDate, -52),
      lyEndDate: shiftWeeks(endDate, -52),
    };
  }

  const fiscalBounds = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
  if (period === "PTD") {
    return {
      startDate: fiscalBounds.ptd.startDate,
      endDate: fiscalBounds.ptd.endDate,
      lyStartDate: fiscalBounds.lyPtd.startDate,
      lyEndDate: fiscalBounds.lyPtd.endDate,
    };
  }
  if (period === "QTD") {
    return {
      startDate: fiscalBounds.qtd.startDate,
      endDate: fiscalBounds.qtd.endDate,
      lyStartDate: fiscalBounds.lyQtd.startDate,
      lyEndDate: fiscalBounds.lyQtd.endDate,
    };
  }
  return {
    startDate: fiscalBounds.ytd.startDate,
    endDate: fiscalBounds.ytd.endDate,
    lyStartDate: fiscalBounds.lyYtd.startDate,
    lyEndDate: fiscalBounds.lyYtd.endDate,
  };
}

export async function getRustyHourlySales(input: {
  asOf: string;
  period: RustyHourlyPeriod;
  allowedStoreIdNums: number[];
  selectedStoreIdNum: number | null;
  weekday?: number;
}) {
  const { startDate, endDate, lyStartDate, lyEndDate } =
    await resolveHourlyPeriodWindow(input.asOf, input.period);

  const [current, lastYear] = await Promise.all([
    queryHourlyAgg({
      startDate,
      endDate,
      weekday: input.weekday,
      allowedStoreIdNums: input.allowedStoreIdNums,
      selectedStoreIdNum: input.selectedStoreIdNum,
    }),
    queryHourlyAgg({
      startDate: lyStartDate,
      endDate: lyEndDate,
      weekday: input.weekday,
      allowedStoreIdNums: input.allowedStoreIdNums,
      selectedStoreIdNum: input.selectedStoreIdNum,
    }),
  ]);

  const days = hourlyDayCount(startDate, endDate, input.weekday);
  const lastYearDays = hourlyDayCount(lyStartDate, lyEndDate, input.weekday);

  return {
    brand: BRAND_KEY,
    range: {
      period: input.period,
      start: startDate,
      end: endDate,
      days,
      lastYearDays,
    },
    current,
    last_year: lastYear,
  };
}

// ── weekly sales endpoints ──────────────────────────────────────────────────

export interface RustyWeeklyPoint {
  week: string;
  weekLabel: string;
  sales: number;
  grossSales: number;
  tax: number;
  traffic: number;
  salesGrowthPercent: number;
}

export interface RustyWeeklyStore {
  storeId: string;
  storeName: string;
  type: "corporate" | "franchise";
  franchisee_name: string | null;
  region: string;
  salesBand: string;
  geography: string;
  state: string;
  city: string;
  latitude: number;
  longitude: number;
  weeklySales: number;
  lastYearWeeklySales: number;
  yesterdaySales: number;
  salesChangePercent: number;
  weeklyTraffic: number;
  yesterdayTraffic: number;
  trafficChangePercent: number;
  isComp: boolean;
  tags: string[];
  weeklyHistory: RustyWeeklyPoint[];
}

export interface RustyWeeklySummaryResponse {
  brand: string;
  asOf: string;
  weeks: number;
  weeklyData: RustyWeeklyPoint[];
}

export interface RustyWeeklyStoresResponse {
  brand: string;
  weekStart: string;
  weekEnd: string;
  stores: RustyWeeklyStore[];
}

export interface RustyWeeklyChannelDatum {
  revCenterId: string;
  netSales: number;
  checkCount: number;
  pct: number;
}

export interface RustyWeeklyChannelMixResponse {
  brand: string;
  asOf: string;
  weeks: number;
  start: string;
  channels: RustyWeeklyChannelDatum[];
}

export interface RustyStoreWeeklyHistoryResponse {
  brand: string;
  asOf: string;
  weeks: number;
  store: RustyWeeklyStore;
}

type DailyMetrics = {
  netSalesCents: number;
  grossSalesCents: number;
  taxesCents: number;
  checkCount: number;
};

type WeeklyStoreAggRow = {
  storeId: string;
  storeName: string;
  franchiseeName: string | null;
  isComp: boolean;
  tags: string[];
  curNetSalesCents: number;
  yesterdayNetSalesCents: number;
  curCheckCount: number;
  yesterdayCheckCount: number;
  lyNetSalesCents: number;
  lyCheckCount: number;
};

const WEEK_LABEL_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const US_STATE_NAMES: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
  DC: "District of Columbia",
};

function normalizeStateName(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const upper = raw.toUpperCase();
  return US_STATE_NAMES[upper] ?? raw;
}

function clampWeeks(raw: number | undefined, fallback = 12): number {
  const value = Number.isFinite(raw) ? Math.trunc(raw as number) : fallback;
  if (value < 1) return 1;
  if (value > 52) return 52;
  return value;
}

function resolveCurrentWeekWindow(asOf: string): {
  weekStart: string;
  weekEnd: string;
  lyWeekStart: string;
  lyWeekEnd: string;
} {
  const weekEnd = asOf;
  const weekStart = addDays(weekEnd, -6);
  return {
    weekStart,
    weekEnd,
    lyWeekStart: shiftWeeks(weekStart, -52),
    lyWeekEnd: shiftWeeks(weekEnd, -52),
  };
}

function resolveWeeklyLookbackWindow(
  asOf: string,
  weeks: number,
): {
  startDate: string;
  endDate: string;
  lyStartDate: string;
} {
  const safeWeeks = clampWeeks(weeks);
  const startDate = addDays(asOf, -(safeWeeks * 7 - 1));
  return {
    startDate,
    endDate: asOf,
    lyStartDate: shiftWeeks(startDate, -52),
  };
}

function hasExplicitEmptyStoreScope(storeIds?: number[]): boolean {
  return Array.isArray(storeIds) && storeIds.length === 0;
}

function formatWeekLabel(weekStart: string): string {
  return WEEK_LABEL_FORMATTER.format(new Date(`${weekStart}T00:00:00Z`));
}

function salesBandFromWeeklySales(salesDollars: number): string {
  if (salesDollars < 25000) return "$0-25K";
  if (salesDollars < 50000) return "$25K-50K";
  if (salesDollars < 75000) return "$50K-75K";
  return "$75K+";
}

const LY_SALES_QUARTILES = [
  "Q1 - Top 25% LY Sales",
  "Q2 - 50-75% LY Sales",
  "Q3 - 25-50% LY Sales",
  "Q4 - Bottom 25% LY Sales",
] as const;

function buildLastYearSalesQuartileMap(
  rows: WeeklyStoreAggRow[],
): Map<string, string> {
  const ranked = rows
    .map((row) => ({
      storeId: row.storeId,
      lyNetSalesCents: row.lyNetSalesCents,
    }))
    .sort((a, b) => b.lyNetSalesCents - a.lyNetSalesCents);

  const quartileByStoreId = new Map<string, string>();
  ranked.forEach((row, rank) => {
    const quartileIndex = Math.min(
      LY_SALES_QUARTILES.length - 1,
      Math.floor((rank * LY_SALES_QUARTILES.length) / ranked.length),
    );
    quartileByStoreId.set(row.storeId, LY_SALES_QUARTILES[quartileIndex]);
  });

  return quartileByStoreId;
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeStoreDisplayName(name: string, storeKey: string): string {
  let out = String(name ?? "").trim();
  if (!out) return String(storeKey ?? "").trim();

  out = out.replace(/^\s*\(?\d+\)?\s*(?:[-:]\s*)?/u, "");

  const normalizedKey =
    String(storeKey ?? "")
      .trim()
      .replace(/^0+/, "") || "0";
  if (normalizedKey) {
    const escaped = escapeRegex(normalizedKey);
    out = out.replace(
      new RegExp(
        `\\s*(?:#\\s*${escaped}|\\(${escaped}\\)|[-:]\\s*${escaped}|${escaped})\\s*$`,
        "u",
      ),
      "",
    );
  }

  out = out.replace(/\s{2,}/g, " ").trim();
  return out || String(name ?? "").trim() || String(storeKey ?? "").trim();
}

function deriveCityState(storeName: string): { city: string; state: string } {
  const clean = String(storeName ?? "").trim();
  if (!clean) return { city: "", state: "" };
  const normalized = clean.toLowerCase();

  if (normalized === "dulles iad") {
    return { city: clean, state: "Virginia" };
  }
  if (normalized === "greenville") {
    return { city: clean, state: "Texas" };
  }

  const commaStateMatch = clean.match(
    /^(.+?),\s*([A-Za-z]{2})(?:\b|[^A-Za-z]|$)/u,
  );
  if (commaStateMatch) {
    return {
      city: commaStateMatch[1].trim(),
      state: normalizeStateName(commaStateMatch[2]),
    };
  }

  const trailingStateMatch = clean.match(/^(.+?)\s+([A-Za-z]{2})$/u);
  if (trailingStateMatch) {
    return {
      city: trailingStateMatch[1].trim(),
      state: normalizeStateName(trailingStateMatch[2]),
    };
  }

  return { city: clean, state: "" };
}

function buildDailyMetricsMap(
  rows: Array<Record<string, string | number | null>>,
): Map<string, DailyMetrics> {
  const byDate = new Map<string, DailyMetrics>();
  for (const row of rows) {
    const date = String(row.busi_date ?? "").trim();
    if (!date) continue;
    byDate.set(date, {
      netSalesCents: num(row.net_sales_cents as string | number | null),
      grossSalesCents: num(row.gross_sales_cents as string | number | null),
      taxesCents: num(row.taxes_cents as string | number | null),
      checkCount: num(row.check_count as string | number | null),
    });
  }
  return byDate;
}

function sumDailyMetrics(
  byDate: Map<string, DailyMetrics>,
  startDate: string,
  endDate: string,
): DailyMetrics {
  let cur = startDate;
  let netSalesCents = 0;
  let grossSalesCents = 0;
  let taxesCents = 0;
  let checkCount = 0;

  while (cur <= endDate) {
    const row = byDate.get(cur);
    if (row) {
      netSalesCents += row.netSalesCents;
      grossSalesCents += row.grossSalesCents;
      taxesCents += row.taxesCents;
      checkCount += row.checkCount;
    }
    cur = addDays(cur, 1);
  }

  return { netSalesCents, grossSalesCents, taxesCents, checkCount };
}

function buildWeeklyPointsFromDailyMetrics(input: {
  asOf: string;
  weeks: number;
  byDate: Map<string, DailyMetrics>;
}): RustyWeeklyPoint[] {
  const safeWeeks = clampWeeks(input.weeks);
  const points: RustyWeeklyPoint[] = [];

  for (let bucket = safeWeeks - 1; bucket >= 0; bucket -= 1) {
    const weekEnd = addDays(input.asOf, -bucket * 7);
    const weekStart = addDays(weekEnd, -6);
    const lyWeekStart = shiftWeeks(weekStart, -52);
    const lyWeekEnd = shiftWeeks(weekEnd, -52);

    const current = sumDailyMetrics(input.byDate, weekStart, weekEnd);
    const lastYear = sumDailyMetrics(input.byDate, lyWeekStart, lyWeekEnd);

    points.push({
      week: weekStart,
      weekLabel: formatWeekLabel(weekStart),
      sales: c2d(current.netSalesCents),
      grossSales: c2d(current.grossSalesCents),
      tax: c2d(current.taxesCents),
      traffic: current.checkCount,
      salesGrowthPercent: pctChange(
        current.netSalesCents,
        lastYear.netSalesCents,
      ),
    });
  }

  return points;
}

/**
 * Weekly reports predate the daily POS archive. Preserve every previously
 * reported day without a shared row, including 2024 and gaps in Plum. An
 * explicit zero in the shared feed wins. Apply the same store/date scope to
 * both sources in the calling query, before aggregation.
 */
function weeklyFactsSql() {
  if (!useSharedSales(BRAND_KEY, "weekly")) return "serving.fact_store_day";
  return `(
    SELECT brand_key, store_id, business_date, net_sales_cents, gross_sales_cents,
           tax_cents AS taxes_cents, trans_count AS check_count
    FROM sales_history.sales_daily
    WHERE brand_key = $1
    UNION ALL
    SELECT f.brand_key, f.store_id, f.business_date, f.net_sales_cents,
           f.gross_sales_cents, f.taxes_cents, f.check_count
    FROM serving.fact_store_day f
    WHERE f.brand_key = $1 AND NOT EXISTS (
      SELECT 1 FROM sales_history.sales_daily p
      WHERE p.brand_key = f.brand_key AND p.store_id = f.store_id
        AND p.business_date = f.business_date
    )
  )`;
}

async function resolveLatestBusinessDate(storeIds?: number[]): Promise<string> {
  const sql = `
SELECT MAX(d.business_date)::text AS as_of
FROM ${weeklyFactsSql()} d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND (
    $2::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($2::int[])
    )
  )
  `.trim();
  const { rows } = await queryWithAccessScope(pool, BRAND_KEY, sql, [
    BRAND_KEY,
    storeIdsParam(storeIds),
  ]);
  const asOf = rows[0]?.as_of as string | null | undefined;
  if (!asOf) {
    throw new Error("No Rusty daily data available to resolve asOf");
  }
  return asOf;
}

async function resolveWeeklyAsOf(
  explicitAsOf: string | undefined,
  storeIds?: number[],
): Promise<string> {
  if (explicitAsOf) return explicitAsOf;
  try {
    return await resolveLatestBusinessDate(storeIds);
  } catch {
    return resolveLatestBusinessDate();
  }
}

function dailyAggDetailedSql() {
  return `
SELECT
  d.business_date::text                AS busi_date,
  COALESCE(SUM(d.net_sales_cents), 0)  AS net_sales_cents,
  COALESCE(SUM(d.gross_sales_cents), 0) AS gross_sales_cents,
  COALESCE(SUM(d.taxes_cents), 0)      AS taxes_cents,
  COALESCE(SUM(d.check_count), 0)      AS check_count
FROM ${weeklyFactsSql()} d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
  AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
  AND d.business_date BETWEEN $2::date AND $3::date
  AND (
    $4::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
    )
  )
GROUP BY d.business_date
ORDER BY d.business_date ASC
  `.trim();
}

async function queryDailyAggDetailed(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    dailyAggDetailedSql(),
    [BRAND_KEY, startDate, endDate, storeIdsParam(storeIds)],
  );
  return rows as Array<Record<string, string | number | null>>;
}

function weeklyStoreAggSql() {
  return `
SELECT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  f.name AS franchisee_name,
  s.comp AS is_comp,
  COALESCE(p.tags, ARRAY[]::text[]) AS tags,
  COALESCE(
    SUM(d.net_sales_cents) FILTER (WHERE d.business_date BETWEEN $2::date AND $3::date),
    0
  ) AS cur_net_sales_cents,
  COALESCE(
    SUM(d.net_sales_cents) FILTER (WHERE d.business_date = ($3::date - INTERVAL '1 day')::date),
    0
  ) AS yesterday_net_sales_cents,
  COALESCE(
    SUM(d.check_count) FILTER (WHERE d.business_date BETWEEN $2::date AND $3::date),
    0
  ) AS cur_check_count,
  COALESCE(
    SUM(d.check_count) FILTER (WHERE d.business_date = ($3::date - INTERVAL '1 day')::date),
    0
  ) AS yesterday_check_count,
  COALESCE(
    SUM(d.net_sales_cents) FILTER (WHERE d.business_date BETWEEN $4::date AND $5::date),
    0
  ) AS ly_net_sales_cents,
  COALESCE(
    SUM(d.check_count) FILTER (WHERE d.business_date BETWEEN $4::date AND $5::date),
    0
  ) AS ly_check_count
FROM public.stores s
LEFT JOIN public.franchisees f
  ON f.id = s.owner_franchisee_id
LEFT JOIN public.store_site_profile p
  ON p.store_id = s.id
LEFT JOIN ${weeklyFactsSql()} d
  ON d.store_id = s.id
 AND d.brand_key = $1
 AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
 AND d.business_date BETWEEN $4::date AND $3::date
WHERE s.brand_key = $1
  AND ${postgresAccessPredicate({ store: "s.id" })}
  AND (s.is_active = true OR ${Boolean(getAccessExecution())})
  AND (
    $6::int[] IS NULL
    OR (
      s.store_key ~ '^[0-9]+$'
      AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($6::int[])
    )
  )
GROUP BY 1, 2, 3, 4, p.tags, s.store_key
ORDER BY
  CASE
    WHEN s.store_key ~ '^[0-9]+$'
      THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    ELSE 2147483647
  END ASC,
  store_name ASC
  `.trim();
}

async function queryWeeklyStoreAgg(input: {
  weekStart: string;
  weekEnd: string;
  lyWeekStart: string;
  lyWeekEnd: string;
  storeIds?: number[];
}): Promise<WeeklyStoreAggRow[]> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    weeklyStoreAggSql(),
    [
      BRAND_KEY,
      input.weekStart,
      input.weekEnd,
      input.lyWeekStart,
      input.lyWeekEnd,
      storeIdsParam(input.storeIds),
    ],
  );

  return (rows as Array<Record<string, string | number | boolean | null>>).map(
    (row) => {
      const isCompRaw = row.is_comp;
      const isComp =
        typeof isCompRaw === "boolean"
          ? isCompRaw
          : String(isCompRaw ?? "").toLowerCase() === "true" ||
            String(isCompRaw ?? "").toLowerCase() === "t" ||
            num(isCompRaw as string | number | null) === 1;
      const franchiseeRaw = row.franchisee_name;
      const franchiseeName =
        typeof franchiseeRaw === "string" && franchiseeRaw.trim() !== ""
          ? franchiseeRaw.trim()
          : null;

      const tagsRaw = row.tags;
      const tags = Array.isArray(tagsRaw)
        ? (tagsRaw as string[]).filter((t) => typeof t === "string" && t)
        : [];

      return {
        storeId: normalizedText(row.store_id as string | number | null, "0"),
        storeName: normalizedText(
          row.store_name as string | number | null,
          normalizedText(row.store_id as string | number | null, "0"),
        ),
        franchiseeName,
        isComp,
        tags,
        curNetSalesCents: num(
          row.cur_net_sales_cents as string | number | null,
        ),
        yesterdayNetSalesCents: num(
          row.yesterday_net_sales_cents as string | number | null,
        ),
        curCheckCount: num(row.cur_check_count as string | number | null),
        yesterdayCheckCount: num(
          row.yesterday_check_count as string | number | null,
        ),
        lyNetSalesCents: num(row.ly_net_sales_cents as string | number | null),
        lyCheckCount: num(row.ly_check_count as string | number | null),
      };
    },
  );
}

function mapWeeklyStoreAggToDto(
  row: WeeklyStoreAggRow,
  salesBandOverride?: string,
): RustyWeeklyStore {
  const storeIdNum = normalizeStoreIdNum(row.storeId);
  const cleanName = sanitizeStoreDisplayName(row.storeName, row.storeId);
  const location = deriveCityState(cleanName);
  const weeklySales = c2d(row.curNetSalesCents);

  return {
    storeId: row.storeId,
    storeName: cleanName,
    type: storeIdNum === CORPORATE_STORE_ID ? "corporate" : "franchise",
    franchisee_name: row.franchiseeName,
    region: location.state || "Unknown",
    salesBand: salesBandOverride ?? salesBandFromWeeklySales(weeklySales),
    geography: "Unknown",
    state: location.state,
    city: location.city,
    latitude: 0,
    longitude: 0,
    weeklySales,
    lastYearWeeklySales: c2d(row.lyNetSalesCents),
    yesterdaySales: c2d(row.yesterdayNetSalesCents),
    salesChangePercent: pctChange(row.curNetSalesCents, row.lyNetSalesCents),
    weeklyTraffic: row.curCheckCount,
    yesterdayTraffic: row.yesterdayCheckCount,
    trafficChangePercent: pctChange(row.curCheckCount, row.lyCheckCount),
    isComp: row.isComp,
    tags: row.tags,
    weeklyHistory: [],
  };
}

export async function getRustyWeeklySummary(input: {
  weeks?: number;
  asOf?: string;
  storeIds?: number[];
}): Promise<RustyWeeklySummaryResponse> {
  const weeks = clampWeeks(input.weeks, 12);
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  if (hasExplicitEmptyStoreScope(input.storeIds)) {
    return {
      brand: BRAND_KEY,
      asOf,
      weeks,
      weeklyData: buildWeeklyPointsFromDailyMetrics({
        asOf,
        weeks,
        byDate: new Map(),
      }),
    };
  }

  const window = resolveWeeklyLookbackWindow(asOf, weeks);
  const rows = await queryDailyAggDetailed(
    window.lyStartDate,
    window.endDate,
    input.storeIds,
  );

  const byDate = buildDailyMetricsMap(rows);
  const weeklyData = buildWeeklyPointsFromDailyMetrics({ asOf, weeks, byDate });

  return {
    brand: BRAND_KEY,
    asOf,
    weeks,
    weeklyData,
  };
}

export async function getRustyWeeklyStores(input: {
  asOf?: string;
  storeIds?: number[];
}): Promise<RustyWeeklyStoresResponse> {
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  const window = resolveCurrentWeekWindow(asOf);
  if (hasExplicitEmptyStoreScope(input.storeIds)) {
    return {
      brand: BRAND_KEY,
      weekStart: window.weekStart,
      weekEnd: window.weekEnd,
      stores: [],
    };
  }

  const rows = await queryWeeklyStoreAgg({
    weekStart: window.weekStart,
    weekEnd: window.weekEnd,
    lyWeekStart: window.lyWeekStart,
    lyWeekEnd: window.lyWeekEnd,
    storeIds: input.storeIds,
  });

  const activeRows = rows.filter(
    (row) =>
      row.curNetSalesCents > 0 ||
      row.lyNetSalesCents > 0 ||
      row.curCheckCount > 0 ||
      row.lyCheckCount > 0,
  );
  const quartileByStoreId = buildLastYearSalesQuartileMap(activeRows);
  const stores = activeRows.map((row) =>
    mapWeeklyStoreAggToDto(row, quartileByStoreId.get(row.storeId)),
  );

  return {
    brand: BRAND_KEY,
    weekStart: window.weekStart,
    weekEnd: window.weekEnd,
    stores,
  };
}

export async function getRustyWeeklyChannelMix(input: {
  weeks?: number;
  asOf?: string;
  storeIds?: number[];
}): Promise<RustyWeeklyChannelMixResponse> {
  const weeks = clampWeeks(input.weeks, 12);
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  const start = addDays(asOf, -(weeks * 7 - 1));
  if (hasExplicitEmptyStoreScope(input.storeIds)) {
    return {
      brand: BRAND_KEY,
      asOf,
      weeks,
      start,
      channels: [],
    };
  }

  const rows = await queryChannelAgg(start, asOf, input.storeIds);
  const totalCents = rows.reduce(
    (sum, row) => sum + num(row.net_sales_cents as string | number | null),
    0,
  );

  const channels: RustyWeeklyChannelDatum[] =
    totalCents <= 0
      ? []
      : rows.map((row) => {
          const netSalesCents = num(
            row.net_sales_cents as string | number | null,
          );
          return {
            revCenterId: normalizedText(
              row.rev_center_id as string | number | null,
              "Unknown",
            ),
            netSales: c2d(netSalesCents),
            checkCount: num(row.check_count as string | number | null),
            pct: Math.round((netSalesCents / totalCents) * 1000) / 10,
          };
        });

  return {
    brand: BRAND_KEY,
    asOf,
    weeks,
    start,
    channels,
  };
}

export async function getRustyStoreWeeklyHistory(input: {
  storeId: number;
  weeks?: number;
  asOf?: string;
  storeIds?: number[];
}): Promise<RustyStoreWeeklyHistoryResponse | null> {
  const weeks = clampWeeks(input.weeks, 12);
  const asOf = await resolveWeeklyAsOf(input.asOf, input.storeIds);
  if (hasExplicitEmptyStoreScope(input.storeIds)) return null;

  const window = resolveCurrentWeekWindow(asOf);
  const allStoreRows = await queryWeeklyStoreAgg({
    weekStart: window.weekStart,
    weekEnd: window.weekEnd,
    lyWeekStart: window.lyWeekStart,
    lyWeekEnd: window.lyWeekEnd,
    storeIds: input.storeIds,
  });
  const storeRow = allStoreRows.find(
    (row) => normalizeStoreIdNum(row.storeId) === input.storeId,
  );

  if (!storeRow) return null;
  const quartileRows = allStoreRows.filter(
    (row) =>
      row.curNetSalesCents > 0 ||
      row.lyNetSalesCents > 0 ||
      row.curCheckCount > 0 ||
      row.lyCheckCount > 0,
  );
  const quartileByStoreId = buildLastYearSalesQuartileMap(quartileRows);

  const lookback = resolveWeeklyLookbackWindow(asOf, weeks);
  const detailedRows = await queryDailyAggDetailed(
    lookback.lyStartDate,
    lookback.endDate,
    [input.storeId],
  );
  const byDate = buildDailyMetricsMap(detailedRows);
  const weeklyHistory = buildWeeklyPointsFromDailyMetrics({
    asOf,
    weeks,
    byDate,
  });

  return {
    brand: BRAND_KEY,
    asOf,
    weeks,
    store: {
      ...mapWeeklyStoreAggToDto(
        storeRow,
        quartileByStoreId.get(storeRow.storeId),
      ),
      weeklyHistory,
    },
  };
}

// ── internal: KPIs ──────────────────────────────────────────────────────────

async function fetchKpis(
  asOf: string,
  range: string,
  storeIds?: number[],
  resolvedCompStoreIds?: number[],
  systemStoreIds?: number[],
  showMomosRating = false,
): Promise<KpiResponse[]> {
  const momosUnavailable =
    showMomosRating && !momosCoversRequestedStores(storeIds);
  if (momosUnavailable) showMomosRating = false;
  const { startDate, endDate } = resolveRange(asOf, range);

  // Last year equivalent — 52 weeks back so day-of-week aligns
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);
  const compStoreIds =
    resolvedCompStoreIds ?? (await resolveCompScopedStoreIds(storeIds));

  const systemScope = systemStoreIds ?? storeIds;
  const fetchScope = unionStoreScopes(storeIds, systemScope);
  const [currentRows, lastYearRows, momosRatings] = await Promise.all([
    fetchAuthoritativeDailyRows(startDate, endDate, fetchScope),
    fetchAuthoritativeDailyRows(lyStart, lyEnd, fetchScope),
    showMomosRating ? getMomosRatingsMap() : Promise.resolve(null),
  ]);

  const currentTotals = aggregateRustyAuthoritativeRows(currentRows, {
    storeIds,
  });
  const selectedLyTotals = aggregateRustyAuthoritativeRows(lastYearRows, {
    storeIds,
  });
  const systemCurrentTotals = aggregateRustyAuthoritativeRows(currentRows, {
    storeIds: systemScope,
  });
  const systemLyTotals = aggregateRustyAuthoritativeRows(lastYearRows, {
    storeIds: systemScope,
  });
  // Match the daily report's stable comp population across both periods. A
  // missing current row contributes zero instead of dropping that store's LY
  // value from the comparison baseline.
  const compCurrentTotals = aggregateRustyAuthoritativeRows(currentRows, {
    storeIds: compStoreIds,
  });
  const compLyTotals = aggregateRustyAuthoritativeRows(lastYearRows, {
    storeIds: compStoreIds,
  });
  // Keep the established traffic comparison population: unlike comp sales,
  // prior-year comp traffic includes every configured comp store in scope,
  // even when that store has no usable current-period row.
  const compLyTrafficTotals = aggregateRustyAuthoritativeRows(lastYearRows, {
    storeIds: compStoreIds,
  });

  const netSales = c2d(currentTotals.netSalesCents);
  const systemNetSales = c2d(systemCurrentTotals.netSalesCents);
  const lyNetSales = c2d(systemLyTotals.netSalesCents);
  const selectedLyNetSales = c2d(selectedLyTotals.netSalesCents);
  const checkCount = currentTotals.checkCount;
  const traffic = showMomosRating ? checkCount : compCurrentTotals.checkCount;
  const lyTraffic = showMomosRating
    ? selectedLyTotals.checkCount
    : compLyTrafficTotals.checkCount;
  const averageCurrentTotals = showMomosRating
    ? currentTotals
    : systemCurrentTotals;
  const averageLyTotals = showMomosRating ? selectedLyTotals : systemLyTotals;
  const avgCheck =
    averageCurrentTotals.checkCount > 0
      ? c2d(averageCurrentTotals.netSalesCents) /
        averageCurrentTotals.checkCount
      : 0;
  const lyAvgCheck =
    averageLyTotals.checkCount > 0
      ? c2d(averageLyTotals.netSalesCents) / averageLyTotals.checkCount
      : 0;

  const compNetSales = c2d(compCurrentTotals.netSalesCents);
  const compLyNetSales = c2d(compLyTotals.netSalesCents);
  const displayedCompSales = showMomosRating ? netSales : compNetSales;
  const displayedCompLySales = showMomosRating
    ? selectedLyNetSales
    : compLyNetSales;
  const compSalesPct = reportComparablePctChange(
    displayedCompSales,
    displayedCompLySales,
  );
  const systemSalesKpi: KpiResponse = {
    label: "Total System Sales",
    value: systemNetSales,
    previousValue: lyNetSales,
    changePercent: reportComparablePctChange(systemNetSales, lyNetSales),
    format: "currency",
    ...(momosUnavailable
      ? {
          supportingText:
            "Momos ratings are unavailable for date-limited ownership.",
        }
      : {}),
  };

  let primaryKpi = systemSalesKpi;
  if (showMomosRating && momosRatings) {
    const scopedIds = momosReadableStoreNumbers(storeIds) ?? [
      ...momosRatings.keys(),
    ];
    const scopedRatings = scopedIds
      .map((storeId) => momosRatings.get(storeId))
      .filter((rating) => rating && rating.rating > 0);
    const totalReviews = scopedRatings.reduce(
      (sum, rating) => sum + Math.max(0, rating?.reviewCount ?? 0),
      0,
    );
    const weightedRating =
      totalReviews > 0
        ? scopedRatings.reduce(
            (sum, rating) =>
              sum +
              (rating?.rating ?? 0) * Math.max(0, rating?.reviewCount ?? 0),
            0,
          ) / totalReviews
        : scopedRatings.length > 0
          ? scopedRatings.reduce(
              (sum, rating) => sum + (rating?.rating ?? 0),
              0,
            ) / scopedRatings.length
          : 0;
    const firstRating = scopedRatings[0];
    const periodLabel =
      firstRating?.periodStart && firstRating?.periodEnd
        ? `${firstRating.periodStart}–${firstRating.periodEnd}`
        : "Last 30 days";

    primaryKpi = {
      label: "Average Momos Rating",
      value: round2(weightedRating),
      previousValue: 0,
      changePercent: 0,
      format: "rating",
      supportingText:
        totalReviews > 0
          ? `${totalReviews.toLocaleString("en-US")} reviews · ${periodLabel}`
          : `No reviews · ${periodLabel}`,
      hideComparison: true,
    };
  }

  return [
    primaryKpi,
    {
      label: showMomosRating ? "Total Checks" : "Total Checks (Comp)",
      value: traffic,
      previousValue: lyTraffic,
      changePercent: reportComparablePctChange(traffic, lyTraffic),
      format: "number",
    },
    {
      label: "Average Check",
      value: Math.round(avgCheck * 100) / 100,
      previousValue: Math.round(lyAvgCheck * 100) / 100,
      changePercent: reportComparablePctChange(avgCheck, lyAvgCheck),
      format: "currency",
    },
    {
      label: showMomosRating ? "Selected Sales" : "Comp Sales",
      value: Math.round(displayedCompSales * 100) / 100,
      previousValue: Math.round(displayedCompLySales * 100) / 100,
      changePercent: compSalesPct,
      format: "currency",
    },
  ];
}

// ── internal: daily trend ───────────────────────────────────────────────────

async function fetchDailyTrend(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<DailyDataPointResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);
  // Reports read the authoritative resolver live. Purchase Activity follows
  // that same path so a scrape or approved correction appears immediately.
  const authoritativeRows = await fetchAuthoritativeDailyRows(
    startDate,
    endDate,
    storeIds,
  );
  const rows = [...aggregateRustyAuthoritativeRowsByDate(authoritativeRows)]
    .map(([busiDate, totals]) => ({
      busi_date: busiDate,
      net_sales_cents: totals.netSalesCents,
      check_count: totals.checkCount,
    }))
    .sort((a, b) => a.busi_date.localeCompare(b.busi_date));

  return rows.map((r) => ({
    date: r.busi_date ?? "",
    sales: c2d(num(r.net_sales_cents)),
    traffic: num(r.check_count),
  }));
}

// ── internal: time horizons (PTD / QTD / YTD) ──────────────────────────────

async function fetchTimeHorizons(
  asOf: string,
  storeIds?: number[],
  systemStoreIds?: number[],
): Promise<TimeHorizonResponse[]> {
  const fiscalBounds = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
  const horizons = [
    {
      label: "PTD" as const,
      startDate: fiscalBounds.ptd.startDate,
      endDate: fiscalBounds.ptd.endDate,
      lyStartDate: fiscalBounds.lyPtd.startDate,
      lyEndDate: fiscalBounds.lyPtd.endDate,
    },
    {
      label: "QTD" as const,
      startDate: fiscalBounds.qtd.startDate,
      endDate: fiscalBounds.qtd.endDate,
      lyStartDate: fiscalBounds.lyQtd.startDate,
      lyEndDate: fiscalBounds.lyQtd.endDate,
    },
    {
      label: "YTD" as const,
      startDate: fiscalBounds.ytd.startDate,
      endDate: fiscalBounds.ytd.endDate,
      lyStartDate: fiscalBounds.lyYtd.startDate,
      lyEndDate: fiscalBounds.lyYtd.endDate,
    },
  ];

  // The three fiscal horizons are nested. Fetch current and LY envelopes once
  // each, then aggregate the requested windows in memory (two fixed queries,
  // rather than one query per horizon and comparison period).
  const currentStart = horizons.reduce(
    (earliest, horizon) =>
      horizon.startDate < earliest ? horizon.startDate : earliest,
    horizons[0].startDate,
  );
  const currentEnd = horizons.reduce(
    (latest, horizon) => (horizon.endDate > latest ? horizon.endDate : latest),
    horizons[0].endDate,
  );
  const lyStart = horizons.reduce(
    (earliest, horizon) =>
      horizon.lyStartDate < earliest ? horizon.lyStartDate : earliest,
    horizons[0].lyStartDate,
  );
  const lyEnd = horizons.reduce(
    (latest, horizon) =>
      horizon.lyEndDate > latest ? horizon.lyEndDate : latest,
    horizons[0].lyEndDate,
  );

  const [currentRows, lastYearRows] = await Promise.all([
    fetchAuthoritativeDailyRows(
      currentStart,
      currentEnd,
      systemStoreIds ?? storeIds,
    ),
    fetchAuthoritativeDailyRows(lyStart, lyEnd, systemStoreIds ?? storeIds),
  ]);

  return horizons.map((horizon) => {
    const current = aggregateRustyAuthoritativeRows(currentRows, {
      startDate: horizon.startDate,
      endDate: horizon.endDate,
    });
    const lastYear = aggregateRustyAuthoritativeRows(lastYearRows, {
      startDate: horizon.lyStartDate,
      endDate: horizon.lyEndDate,
    });
    const sales = c2d(current.netSalesCents);
    const lySales = c2d(lastYear.netSalesCents);

    return {
      horizon: horizon.label,
      sales,
      trafficCount: current.checkCount,
      varianceToLY: reportComparablePctChange(sales, lySales),
      varianceToIndustry: 0, // no industry data
    };
  });
}

// ── internal: leaderboard ───────────────────────────────────────────────────

interface StoreWithSales {
  storeId: string;
  storeName: string;
  netSalesCur: number;
  netSalesLy: number;
}

async function fetchLeaderboard(
  asOf: string,
  range: string,
  storeIds?: number[],
  resolvedCompStoreIds?: number[],
): Promise<{
  top: StorePerformanceResponse[];
  bottom: StorePerformanceResponse[];
  allStores: StoreWithSales[];
}> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const [currentRows, lastYearRows, momosRatings, storeMetadata] =
    await Promise.all([
      fetchAuthoritativeDailyRows(startDate, endDate, storeIds),
      fetchAuthoritativeDailyRows(lyStart, lyEnd, storeIds),
      momosReadableStoreNumbers(storeIds)?.length === 0
        ? Promise.resolve(
            new Map() as Awaited<ReturnType<typeof getMomosRatingsMap>>,
          )
        : getMomosRatingsMap(),
      getBrandStoreMetadata(BRAND_KEY),
    ]);

  const currentByStore = aggregateRustyAuthoritativeRowsByStore(currentRows);
  const lastYearByStore = aggregateRustyAuthoritativeRowsByStore(lastYearRows);
  const storeNames = normalizedStoreNameMap(storeMetadata);

  // Preserve the existing population: stores need a usable current-period row
  // to appear, even if that row's net sales happens to be zero.
  const allStores: StoreWithSales[] = [...currentByStore.values()]
    .map((current) => ({
      storeId: current.storeId,
      storeName: storeNames.get(current.storeId) ?? `Store #${current.storeId}`,
      netSalesCur: current.netSalesCents,
      netSalesLy: lastYearByStore.get(current.storeId)?.netSalesCents ?? 0,
    }))
    .sort((left, right) => right.netSalesCur - left.netSalesCur);

  const compStoreIds =
    resolvedCompStoreIds ?? (await resolveCompScopedStoreIds(storeIds));
  const compStoreIdSet = new Set(compStoreIds);

  // Sort by comp-sales % descending (comp-eligible stores only)
  const ranked = allStores
    .filter((s) => compStoreIdSet.has(num(s.storeId)))
    .map((s) => ({
      ...s,
      compPct: reportComparablePctChange(s.netSalesCur, s.netSalesLy),
    }))
    .sort((a, b) => {
      if (a.compPct === null && b.compPct === null) {
        return b.netSalesCur - a.netSalesCur;
      }
      if (a.compPct === null) return 1;
      if (b.compPct === null) return -1;
      return b.compPct - a.compPct;
    });

  const toResponse = (s: (typeof ranked)[number]): StorePerformanceResponse => {
    const storeIdNum = Number(s.storeId);
    const readable = momosReadableStoreNumbers([storeIdNum]);
    const ratingAvailable =
      !getAccessExecution() || readable?.includes(storeIdNum) === true;
    const rating =
      Number.isFinite(storeIdNum) && ratingAvailable
        ? momosRatings.get(storeIdNum)
        : undefined;
    return {
      storeId: s.storeId,
      storeName: s.storeName,
      location: "",
      compSalesPercent: s.compPct,
      sales: c2d(s.netSalesCur),
      customerServiceRating: ratingAvailable ? (rating?.rating ?? 0) : null,
      rankChange: 0, // requires historical rank snapshots
      reviewCount: ratingAvailable ? (rating?.reviewCount ?? 0) : undefined,
      reviewPeriodStart: rating?.periodStart,
      reviewPeriodEnd: rating?.periodEnd,
    };
  };

  const top = ranked.slice(0, 5).map(toResponse);
  const bottom = ranked.slice(-5).reverse().map(toResponse);

  return { top, bottom, allStores };
}

// ── internal: sales channels ────────────────────────────────────────────────

const CHANNEL_COLORS: Record<string, string> = {
  "Dine-In": "#10b981",
  "Dine In": "#10b981",
  Togo: "#ef4444",
  "To Go": "#ef4444",
  "To-Go": "#ef4444",
  Catering: "#1e40af",
  Delivery: "#f59e0b",
  Unknown: "#6b7280",
};

async function fetchSalesChannels(
  asOf: string,
  storeIds?: number[],
): Promise<SalesChannelResponse[]> {
  // Use last 30 days for channel breakdown
  const startDate = addDays(asOf, -29);
  const rows = await queryChannelAgg(startDate, asOf, storeIds);

  const totalCents = rows.reduce(
    (s, r) => s + num(r.net_sales_cents as string | number | null),
    0,
  );
  if (totalCents === 0) return [];

  const fallbackColors = ["#8b5cf6", "#ec4899", "#14b8a6", "#f97316"];
  let colorIdx = 0;

  return rows.map((r) => {
    const revCenterId = normalizedText(r.rev_center_id as string | null);
    const channel = revCenterId;
    const color =
      CHANNEL_COLORS[channel] ??
      fallbackColors[colorIdx++ % fallbackColors.length];
    return {
      channel,
      revCenterId,
      value:
        Math.round(
          (num(r.net_sales_cents as string | number | null) / totalCents) *
            1000,
        ) / 10,
      color,
    };
  });
}

// ── internal: segments (by order type / channel) ────────────────────────────

async function fetchSegments(
  asOf: string,
  range: string,
  storeIds?: number[],
  resolvedCompStoreIds?: number[],
): Promise<SegmentResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);
  const baseCompStoreIds =
    resolvedCompStoreIds ?? (await resolveCompScopedStoreIds(storeIds));

  const compCurStoreRows =
    baseCompStoreIds.length > 0
      ? await queryStorePeriodAgg(startDate, endDate, baseCompStoreIds)
      : [];
  // "Open" follows report semantics: stores present in current-period rows.
  const openCompStoreIds = compCurStoreRows
    .map((row) => normalizeStoreIdNum(row.store_id as string | null))
    .filter((sid): sid is number => sid !== null);

  const [curRows, compCurRows, compLyRows] = await Promise.all([
    queryChannelAgg(startDate, endDate, storeIds),
    openCompStoreIds.length > 0
      ? queryChannelAgg(startDate, endDate, openCompStoreIds)
      : Promise.resolve([]),
    openCompStoreIds.length > 0
      ? queryChannelAgg(lyStart, lyEnd, openCompStoreIds)
      : Promise.resolve([]),
  ]);

  // Build comp-scope lookups by rev center id
  const compCurMap = new Map<string, number>();
  for (const r of compCurRows) {
    const revCenterId = normalizedText(r.rev_center_id as string | null);
    compCurMap.set(
      revCenterGroupKey(revCenterId),
      num(r.net_sales_cents as string | number | null),
    );
  }
  const compLyMap = new Map<string, number>();
  for (const r of compLyRows) {
    const revCenterId = normalizedText(r.rev_center_id as string | null);
    compLyMap.set(
      revCenterGroupKey(revCenterId),
      num(r.net_sales_cents as string | number | null),
    );
  }

  return curRows.map((r) => {
    const revCenterId = normalizedText(r.rev_center_id as string | null);
    const salesCents = num(r.net_sales_cents as string | number | null);
    const checks = num(r.check_count as string | number | null);
    const sales = c2d(salesCents);
    const avgCheck = checks > 0 ? Math.round((sales / checks) * 100) / 100 : 0;
    const compCurSalesCents =
      compCurMap.get(revCenterGroupKey(revCenterId)) ?? 0;
    const compLySalesCents = compLyMap.get(revCenterGroupKey(revCenterId)) ?? 0;
    const compSales = pctChange(compCurSalesCents, compLySalesCents);

    return {
      segment: revCenterId,
      revCenterId,
      sales,
      traffic: checks,
      avgCheck,
      compSales,
    };
  });
}

// ── internal: quartiles ─────────────────────────────────────────────────────

function computeQuartiles(
  allStores: StoreWithSales[],
  focusStoreId?: number,
): QuartileResponse[] {
  if (allStores.length === 0) {
    return [
      { quartile: "Q1 (Top 25%)", auv: 0, delta: 0, isHighlighted: false },
      { quartile: "Q2", auv: 0, delta: 0, isHighlighted: false },
      { quartile: "Q3", auv: 0, delta: 0, isHighlighted: false },
      { quartile: "Q4 (Bottom 25%)", auv: 0, delta: 0, isHighlighted: false },
      { quartile: "Total", auv: 0, delta: 0, isHighlighted: false },
    ];
  }

  // Sort stores by net_sales descending
  const sorted = [...allStores].sort((a, b) => b.netSalesCur - a.netSalesCur);
  const n = sorted.length;

  const normalizeStoreIdNum = (storeId: string): number | null => {
    const match = String(storeId)
      .trim()
      .match(/^0*([0-9]+)/);
    if (!match?.[1]) return null;
    const parsed = Number.parseInt(match[1], 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
  };

  const focusStoreIdSet = new Set<number>();
  if (Number.isFinite(focusStoreId) && (focusStoreId ?? 0) > 0) {
    focusStoreIdSet.add(Number(focusStoreId));
  }

  const quartileSlice = (start: number, end: number) => {
    const slice = sorted.slice(start, end);
    const curSum = slice.reduce((s, x) => s + x.netSalesCur, 0);
    const lySum = slice.reduce((s, x) => s + x.netSalesLy, 0);
    const count = slice.length || 1;
    const auv = c2d(curSum / count);
    const lyAuv = c2d(lySum / count);
    const isHighlighted =
      focusStoreIdSet.size > 0 &&
      slice.some((store) => {
        const storeIdNum = normalizeStoreIdNum(store.storeId);
        return storeIdNum !== null && focusStoreIdSet.has(storeIdNum);
      });
    return {
      auv: Math.round(auv),
      delta: Math.round(auv - lyAuv),
      isHighlighted,
    };
  };

  const q1End = Math.ceil(n * 0.25);
  const q2End = Math.ceil(n * 0.5);
  const q3End = Math.ceil(n * 0.75);

  const q1 = quartileSlice(0, q1End);
  const q2 = quartileSlice(q1End, q2End);
  const q3 = quartileSlice(q2End, q3End);
  const q4 = quartileSlice(q3End, n);
  const total = quartileSlice(0, n);

  return [
    { quartile: "Q1 (Top 25%)", ...q1 },
    { quartile: "Q2", ...q2 },
    { quartile: "Q3", ...q3 },
    { quartile: "Q4 (Bottom 25%)", ...q4 },
    { quartile: "Total", ...total, isHighlighted: false },
  ];
}

// ── Franchisee Dashboard ────────────────────────────────────────────────────

export interface FranchiseeDashboardStore {
  storeId: number;
  storeName: string;
  address: string | null;
  /** null until lat/lng columns are added to store_site_profile */
  lat: number | null;
  lng: number | null;
}

export interface FranchiseeDashboardKpi {
  label: string;
  value: number;
  previousValue: number;
  changePercent: number;
  format: "currency" | "number" | "percent";
}

export interface ZuestimateSummary {
  storeId: number;
  storeName: string;
  predictedAuv: number;
  actualAuv: number | null;
  confidenceLow: number | null;
  confidenceHigh: number | null;
  /** (actual - predicted) / predicted * 100, null when actualAuv is null */
  variancePct: number | null;
  dataAsOf: string;
}

export interface TrafficTile {
  lat: number;
  lng: number;
  avg_weekday: number | null;
  avg_weekend: number | null;
  early_morning: number | null;
  morning: number | null;
  midday: number | null;
  afternoon: number | null;
}

export interface FranchiseeDashboardResponse {
  asOf: string;
  dateRange: { start: string; end: string };
  stores: FranchiseeDashboardStore[];
  kpis: FranchiseeDashboardKpi[];
  dailyTrend: DailyDataPointResponse[];
  zeustimate: ZuestimateSummary[];
}

export async function getRustyFranchiseeDashboard(input: {
  asOf: string;
  range: string;
  storeIds: number[];
}): Promise<FranchiseeDashboardResponse> {
  const { asOf, range, storeIds } = input;
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  // Fetch KPI aggregates, daily trend, store metadata, and zeustimate in parallel
  const [cur, ly, trend, storeMeta, zeusRows] = await Promise.all([
    queryPeriodAgg(startDate, endDate, storeIds),
    queryPeriodAgg(lyStart, lyEnd, storeIds),
    fetchDailyTrend(asOf, range, storeIds),
    // Store metadata: name + address + lat/lng from store_site_profile
    pool.query<{
      store_id_num: number;
      store_name: string;
      address: string | null;
      lat: string | null;
      lng: string | null;
    }>(
      `
      SELECT
        CASE
          WHEN s.store_key ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
          ELSE NULL
        END AS store_id_num,
        COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name,
        p.address,
        p.lat::text  AS lat,
        p.lng::text  AS lng
      FROM public.stores s
      LEFT JOIN public.store_site_profile p ON p.store_id = s.id
      WHERE s.brand_key = $1
        AND s.is_active = true
        AND (
          $2::int[] IS NULL
          OR (
            s.store_key ~ '^[0-9]+$'
            AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($2::int[])
          )
        )
      ORDER BY store_id_num ASC NULLS LAST, store_name ASC
      `,
      [BRAND_KEY, storeIdsParam(storeIds)],
    ),
    // Zeustimate — gracefully returns [] when table doesn't exist yet
    pool
      .query<{
        store_id_num: number;
        store_name: string;
        predicted_auv: string;
        actual_auv: string | null;
        confidence_low: string | null;
        confidence_high: string | null;
        data_as_of: string;
      }>(
        `
        SELECT
          CASE
            WHEN s.store_key ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
            ELSE NULL
          END AS store_id_num,
          COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name,
          z.predicted_auv::text,
          z.actual_auv::text,
          z.confidence_low::text,
          z.confidence_high::text,
          z.data_as_of::text
        FROM public.store_zeustimate z
        JOIN public.stores s ON s.id = z.store_id
        WHERE s.brand_key = $1
          AND (
            $2::int[] IS NULL
            OR (
              s.store_key ~ '^[0-9]+$'
              AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($2::int[])
            )
          )
        ORDER BY
          -- most recent snapshot per store
          z.data_as_of DESC,
          store_id_num ASC NULLS LAST
        `,
        [BRAND_KEY, storeIdsParam(storeIds)],
      )
      .catch(() => ({
        rows: [] as {
          store_id_num: number;
          store_name: string;
          predicted_auv: string;
          actual_auv: string | null;
          confidence_low: string | null;
          confidence_high: string | null;
          data_as_of: string;
        }[],
      })),
  ]);

  const netSales = c2d(num(cur.net_sales_cents as string | number | null));
  const lyNetSales = c2d(num(ly.net_sales_cents as string | number | null));
  const checks = num(cur.check_count as string | number | null);
  const lyChecks = num(ly.check_count as string | number | null);
  const avgCheck = checks > 0 ? round2(netSales / checks) : 0;
  const lyAvgCheck = lyChecks > 0 ? round2(lyNetSales / lyChecks) : 0;

  const kpis: FranchiseeDashboardKpi[] = [
    {
      label: "Net Sales",
      value: netSales,
      previousValue: lyNetSales,
      changePercent: pctChange(netSales, lyNetSales),
      format: "currency",
    },
    {
      label: "Transactions",
      value: checks,
      previousValue: lyChecks,
      changePercent: pctChange(checks, lyChecks),
      format: "number",
    },
    {
      label: "Avg Check",
      value: avgCheck,
      previousValue: lyAvgCheck,
      changePercent: pctChange(avgCheck, lyAvgCheck),
      format: "currency",
    },
  ];

  const stores: FranchiseeDashboardStore[] = storeMeta.rows
    .filter((r) => r.store_id_num != null)
    .map((r) => ({
      storeId: r.store_id_num,
      storeName: r.store_name,
      address: r.address ?? null,
      lat: nullableNum(r.lat),
      lng: nullableNum(r.lng),
    }));

  // Deduplicate zeustimate — keep the most recent snapshot per store
  const seenZeus = new Set<number>();
  const zeustimate: ZuestimateSummary[] = zeusRows.rows
    .filter((r) => {
      if (r.store_id_num == null || seenZeus.has(r.store_id_num)) return false;
      seenZeus.add(r.store_id_num);
      return true;
    })
    .map((r) => {
      const predicted = num(r.predicted_auv);
      const actual = nullableNum(r.actual_auv);
      const variancePct =
        actual != null && predicted > 0
          ? round2(((actual - predicted) / predicted) * 100)
          : null;
      return {
        storeId: r.store_id_num,
        storeName: r.store_name,
        predictedAuv: predicted,
        actualAuv: actual,
        confidenceLow: nullableNum(r.confidence_low),
        confidenceHigh: nullableNum(r.confidence_high),
        variancePct,
        dataAsOf: r.data_as_of,
      };
    });

  return {
    asOf,
    dateRange: { start: startDate, end: endDate },
    stores,
    kpis,
    dailyTrend: trend,
    zeustimate,
  };
}

// ── Franchisee Traffic ────────────────────────────────────────────────────────

/**
 * Returns INRIX vehicle traffic heatmap tiles for a single store.
 * Returns [] when the table doesn't exist yet (pre-data-load).
 *
 * Raw vehicle counts are returned for all 6 periods so the frontend can
 * normalize per-period intensity client-side (avoids a round-trip per period).
 */
export async function getRustyFranchiseeTraffic(input: {
  storeId: number;
}): Promise<TrafficTile[]> {
  const { storeId } = input;

  const result = await pool
    .query<{
      lat: string;
      lng: string;
      avg_weekday: string | null;
      avg_weekend: string | null;
      early_morning: string | null;
      morning: string | null;
      midday: string | null;
      afternoon: string | null;
    }>(
      `
      SELECT
        h.lat::text,
        h.lng::text,
        h.avg_weekday::text,
        h.avg_weekend::text,
        h.early_morning::text,
        h.morning::text,
        h.midday::text,
        h.afternoon::text
      FROM public.store_traffic_heatmap h
      JOIN public.stores s ON s.id = h.store_id
      WHERE s.brand_key = $1
        AND s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = $2
      ORDER BY h.data_as_of DESC, h.id ASC
      `,
      [BRAND_KEY, storeId],
    )
    .catch(() => ({
      rows: [] as {
        lat: string;
        lng: string;
        avg_weekday: string | null;
        avg_weekend: string | null;
        early_morning: string | null;
        morning: string | null;
        midday: string | null;
        afternoon: string | null;
      }[],
    }));

  // Deduplicate: keep the most recent snapshot only (ORDER BY data_as_of DESC above)
  // A tile is identified by (lat, lng) — only the first occurrence after the sort is kept.
  const seen = new Set<string>();
  return result.rows
    .filter((r) => {
      const key = `${r.lat},${r.lng}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((r) => ({
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lng),
      avg_weekday: nullableNum(r.avg_weekday),
      avg_weekend: nullableNum(r.avg_weekend),
      early_morning: nullableNum(r.early_morning),
      morning: nullableNum(r.morning),
      midday: nullableNum(r.midday),
      afternoon: nullableNum(r.afternoon),
    }));
}
