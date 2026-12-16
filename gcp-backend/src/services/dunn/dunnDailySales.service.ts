import { hourlyDayCount } from "../../utils/hourlyWeekday";
import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../accessV2/sqlScope";
/**
 * Dunn Brothers daily sales service layer.
 *
 * Reads finalized daily metrics plus serving-layer dimensional tables and
 * shapes cent-based rows into the dollar-based JSON shapes the frontend
 * expects.
 */
import { pool } from "../../config/db";
import { dunnDailySourceSql, dunnHourlySourceSql } from "./dunnSalesSources";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import {
  getDaypartForHour,
  getDaypartProfile,
} from "../dayparts/daypartProfiles";

import type {
  KpiResponse,
  DailyDataPointResponse,
  TimeHorizonResponse,
  StorePerformanceResponse,
  SalesChannelResponse,
  QuartileResponse,
  SegmentResponse,
  DaypartSalesResponse,
  DaypartCoverageResponse,
  DunnDashboardResponse,
} from "../../models/dunn.types";

const BRAND_KEY = "dunn_brothers";

// ── helpers ─────────────────────────────────────────────────────────────────

/** cents → dollars, rounded to 2 decimals */
function c2d(cents: number): number {
  return Math.round(cents) / 100;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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

function storeIdsParam(storeIds?: number[]): number[] | null {
  if (!storeIds || storeIds.length === 0) return null;
  return [...new Set(storeIds.filter((n) => Number.isFinite(n) && n > 0))];
}

function sameStoreScope(first?: number[], second?: number[]): boolean {
  const left = [...(storeIdsParam(first) ?? [])].sort((a, b) => a - b);
  const right = [...(storeIdsParam(second) ?? [])].sort((a, b) => a - b);
  return (
    left.length === right.length && left.every((value, i) => value === right[i])
  );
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

/** Resolve a time-range code ("1D","1W","1M","3M","YTD","1Y") into [startDate, endDate] */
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
  COALESCE(SUM(d.trans_count), 0)::bigint                     AS check_count,
  round(COALESCE(SUM(d.net_sales), 0) * 100)::bigint          AS net_sales_cents,
  COALESCE(
    SUM(d.trans_count) FILTER (WHERE s.comp = true),
    0
  )::bigint                                                    AS comp_check_count,
  round(
    COALESCE(SUM(d.net_sales) FILTER (WHERE s.comp = true), 0) * 100
  )::bigint                                                    AS comp_net_sales_cents,
  round(COALESCE(SUM(d.gross_sales), 0) * 100)::bigint        AS gross_sales_cents,
  round(COALESCE(SUM(d.tax), 0) * 100)::bigint                AS taxes_cents
FROM ${dunnDailySourceSql("daily")} d
JOIN public.stores s ON s.id = d.store_id AND s.brand_key = d.brand_key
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

function dailyAggSql() {
  return `
SELECT
  d.business_date::text                                      AS busi_date,
  round(COALESCE(SUM(d.net_sales), 0) * 100)::bigint          AS net_sales_cents,
  COALESCE(SUM(d.trans_count), 0)::bigint                     AS check_count
FROM ${dunnDailySourceSql("daily")} d
JOIN public.stores s ON s.id = d.store_id AND s.brand_key = d.brand_key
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

function storePeriodAggSql() {
  return `
SELECT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  CASE
    WHEN s.store_key ~ '^[0-9]+$'
      THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
    ELSE NULL
  END AS store_id_num,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  COALESCE(SUM(d.trans_count), 0)::bigint                     AS check_count,
  round(COALESCE(SUM(d.net_sales), 0) * 100)::bigint          AS net_sales_cents,
  round(COALESCE(SUM(d.gross_sales), 0) * 100)::bigint        AS gross_sales_cents,
  round(COALESCE(SUM(d.tax), 0) * 100)::bigint                AS taxes_cents
FROM ${dunnDailySourceSql("daily")} d
JOIN public.stores s ON s.id = d.store_id AND s.brand_key = d.brand_key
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
GROUP BY 1, 2, 3, s.store_key
ORDER BY net_sales_cents DESC
  `.trim();
}

function revCenterAggSql() {
  return `
WITH channel_rows AS (
  SELECT
    d.business_date,
    d.store_id,
    COALESCE(NULLIF(d.rev_center_id, ''), 'Unknown') AS rev_center_id,
    d.check_count,
    d.guest_count,
    d.net_sales_cents,
    d.gross_sales_cents
  FROM serving.fact_store_day_channel d
  JOIN public.stores s ON s.id = d.store_id AND s.brand_key = d.brand_key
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
    AND NOT EXISTS (
      SELECT 1
      FROM serving.dunn_qu_store_hour_rev_center_v1 q
      WHERE q.brand_key = d.brand_key
        AND q.business_date = d.business_date
        AND q.store_id = d.store_id
    )

  UNION ALL

  SELECT
    q.business_date,
    q.store_id,
    CASE
      WHEN NULLIF(q.rev_center_id, '') IS NOT NULL THEN q.rev_center_id
      WHEN lower(trim(q.source_order_channel)) = 'web'
        AND lower(regexp_replace(trim(q.source_order_type), '[^a-zA-Z]+', '', 'g')) = 'takeout'
        THEN 'qu_web_take_out'
      ELSE 'Unknown'
    END AS rev_center_id,
    q.check_count,
    q.guest_count,
    q.net_sales_cents,
    q.gross_sales_cents
  FROM serving.dunn_qu_store_hour_rev_center_v1 q
  JOIN public.stores s ON s.id = q.store_id AND s.brand_key = q.brand_key
  WHERE q.brand_key = $1
    AND ${postgresAccessPredicate({ store: "q.store_id", date: "q.business_date" })}
    AND q.business_date BETWEEN $2::date AND $3::date
    AND (
      $4::int[] IS NULL
      OR (
        s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
      )
    )
)
SELECT
  rev_center_id,
  COALESCE(SUM(check_count), 0)       AS check_count,
  COALESCE(SUM(guest_count), 0)       AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)   AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents), 0) AS gross_sales_cents
FROM channel_rows
GROUP BY rev_center_id
ORDER BY net_sales_cents DESC
  `.trim();
}

function hourlyAggSql() {
  return `
SELECT
  h.hour_of_day::int                    AS hour,
  COALESCE(SUM(h.net_sales_cents), 0)   AS net_sales_cents,
  COALESCE(SUM(h.check_count), 0)       AS orders_count
FROM ${dunnHourlySourceSql()} h
JOIN public.stores s ON s.id = h.store_id AND s.brand_key = h.brand_key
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
  AND ($5::int IS NULL OR EXTRACT(DOW FROM h.business_date) = $5::int)
GROUP BY h.hour_of_day
ORDER BY h.hour_of_day ASC
  `.trim();
}

function daypartCoverageSql() {
  return `
WITH sales_days AS (
  SELECT
    d.store_id,
    d.business_date
  FROM ${dunnDailySourceSql("daily")} d
  JOIN public.stores s ON s.id = d.store_id AND s.brand_key = d.brand_key
  WHERE d.brand_key = $1
    AND ${postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" })}
    AND d.business_date BETWEEN $2::date AND $3::date
    AND d.net_sales > 0
    AND (
      $4::int[] IS NULL
      OR (
        s.store_key ~ '^[0-9]+$'
        AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
      )
    )
),
hourly_days AS (
  SELECT
    h.store_id,
    h.business_date
  FROM ${dunnHourlySourceSql()} h
  WHERE h.brand_key = $1
    AND ${postgresAccessPredicate({ store: "h.store_id", date: "h.business_date" })}
    AND h.business_date BETWEEN $2::date AND $3::date
  GROUP BY h.store_id, h.business_date
  HAVING
    COALESCE(SUM(h.net_sales_cents), 0) > 0
    OR COALESCE(SUM(h.check_count), 0) > 0
)
SELECT
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  COUNT(*)::int AS sales_days,
  COUNT(h.store_id)::int AS covered_days,
  COUNT(*) FILTER (WHERE h.store_id IS NULL)::int AS missing_current_days,
  (MIN(d.business_date) FILTER (WHERE h.store_id IS NULL))::text AS first_missing_date,
  (MAX(d.business_date) FILTER (WHERE h.store_id IS NULL))::text AS last_missing_date
FROM sales_days d
JOIN public.stores s ON s.id = d.store_id AND s.brand_key = $1
LEFT JOIN hourly_days h
  ON h.store_id = d.store_id
 AND h.business_date = d.business_date
GROUP BY s.store_key, s.display_name
HAVING COUNT(*) FILTER (WHERE h.store_id IS NULL) > 0
ORDER BY missing_current_days DESC, store_name ASC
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
  return (rows[0] ?? {}) as Record<string, string | number | null>;
}

async function queryDailyAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await queryWithAccessScope(pool, BRAND_KEY, dailyAggSql(), [
    BRAND_KEY,
    startDate,
    endDate,
    storeIdsParam(storeIds),
  ]);
  return rows as Array<Record<string, string | number | null>>;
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

async function queryRevCenterAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    revCenterAggSql(),
    [BRAND_KEY, startDate, endDate, storeIdsParam(storeIds)],
  );
  return rows as Array<Record<string, string | number | null>>;
}

type HourlyRow = {
  hour: number;
  netSalesCents: number;
  ordersCount: number;
};

async function queryHourlyAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
  weekday?: number,
): Promise<HourlyRow[]> {
  const { rows } = await queryWithAccessScope(pool, BRAND_KEY, hourlyAggSql(), [
    BRAND_KEY,
    startDate,
    endDate,
    storeIdsParam(storeIds),
    weekday ?? null,
  ]);
  return (rows as Array<Record<string, string | number | null>>).map((r) => ({
    hour: num(r.hour),
    netSalesCents: num(r.net_sales_cents),
    ordersCount: num(r.orders_count),
  }));
}

async function queryDaypartCoverage(
  startDate: string,
  endDate: string,
  storeIds?: number[],
): Promise<DaypartCoverageResponse> {
  const { rows } = await queryWithAccessScope(
    pool,
    BRAND_KEY,
    daypartCoverageSql(),
    [BRAND_KEY, startDate, endDate, storeIdsParam(storeIds)],
  );
  return mapDaypartCoverageRows(
    rows as Array<Record<string, string | number | null>>,
  );
}

function mapDaypartCoverageRows(
  rows: Array<Record<string, string | number | null>>,
): DaypartCoverageResponse {
  const excludedStores = rows.map((row) => {
    const salesDays = num(row.sales_days);
    const coveredDays = num(row.covered_days);
    const missingCurrentDays = num(row.missing_current_days);
    return {
      storeId: normalizedText(row.store_id),
      storeName: normalizedText(row.store_name),
      salesDays,
      coveredDays,
      missingCurrentDays,
      firstMissingDate: normalizedText(row.first_missing_date, ""),
      lastMissingDate: normalizedText(row.last_missing_date, ""),
      reason:
        missingCurrentDays === salesDays
          ? ("no_hourly_data" as const)
          : ("partial_hourly_data" as const),
    };
  });
  return {
    isComplete: excludedStores.length === 0,
    excludedStores,
  };
}

// ── public: full dashboard endpoint ─────────────────────────────────────────

export interface DashboardOpts {
  /** YYYY-MM-DD — the "as of" date */
  asOf: string;
  /** Store numeric IDs to filter; empty = all stores */
  storeIds?: number[];
  /** Historical system population used by emailed report summary rows. */
  systemStoreIds?: number[];
  /** Time range code for KPIs (1D, 1W, 1M, 3M) */
  kpiRange?: string;
  /** Time range code for the trend chart (1D, 1W, 1M, 3M, YTD, 1Y) */
  chartRange?: string;
  /** Time range code for the leaderboard (1D, 1W, 1M, 3M) */
  leaderboardRange?: string;
}

export async function getDunnDashboard(
  opts: DashboardOpts,
): Promise<DunnDashboardResponse> {
  const {
    asOf,
    storeIds,
    systemStoreIds,
    kpiRange = "1D",
    chartRange = "1M",
    leaderboardRange = "1M",
  } = opts;

  const [
    kpis,
    dailyTrend,
    timeHorizons,
    leaderboard,
    salesChannels,
    quartiles,
  ] = await Promise.all([
    fetchKpis(asOf, kpiRange, storeIds, systemStoreIds),
    fetchDailyTrend(asOf, chartRange, systemStoreIds ?? storeIds),
    fetchTimeHorizons(asOf, systemStoreIds ?? storeIds),
    fetchLeaderboard(asOf, leaderboardRange, storeIds),
    fetchSalesChannels(asOf, storeIds),
    fetchQuartiles(asOf, storeIds),
  ]);

  return {
    brand: "dunn_brothers",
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

// ── public: individual endpoints ───────────────────────────────────────────

export async function getDunnKpis(
  asOf: string,
  range: string,
  storeIds?: number[],
  systemStoreIds?: number[],
): Promise<KpiResponse[]> {
  return fetchKpis(asOf, range, storeIds, systemStoreIds);
}

export async function getDunnDailyTrend(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<DailyDataPointResponse[]> {
  return fetchDailyTrend(asOf, range, storeIds);
}

export async function getDunnTimeHorizons(
  asOf: string,
  storeIds?: number[],
): Promise<TimeHorizonResponse[]> {
  return fetchTimeHorizons(asOf, storeIds);
}

export async function getDunnLeaderboard(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<{
  topPerformers: StorePerformanceResponse[];
  bottomPerformers: StorePerformanceResponse[];
}> {
  const lb = await fetchLeaderboard(asOf, range, storeIds);
  return { topPerformers: lb.top, bottomPerformers: lb.bottom };
}

export async function getDunnSalesChannels(
  asOf: string,
  storeIds?: number[],
): Promise<SalesChannelResponse[]> {
  return fetchSalesChannels(asOf, storeIds);
}

export async function getDunnQuartiles(
  asOf: string,
  range: string,
  storeIds?: number[],
  focusStoreId?: number,
): Promise<QuartileResponse[]> {
  void range;
  return fetchQuartiles(asOf, storeIds, focusStoreId);
}

export async function getDunnSegments(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<SegmentResponse[]> {
  return fetchSegments(asOf, range, storeIds);
}

export async function getDunnDaypartSales(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<DaypartSalesResponse[]> {
  return fetchDaypartSales(asOf, range, storeIds);
}

export async function getDunnDaypartSalesWithCoverage(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<{
  daypartSales: DaypartSalesResponse[];
  daypartCoverage: DaypartCoverageResponse;
}> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const [daypartSales, daypartCoverage] = await Promise.all([
    fetchDaypartSales(asOf, range, storeIds),
    queryDaypartCoverage(startDate, endDate, storeIds),
  ]);
  return { daypartSales, daypartCoverage };
}

export type DunnHourlyPeriod = "DAY" | "WTD" | "PTD" | "QTD" | "YTD";

function startOfWeekMonday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return toYMD(d);
}

async function resolveHourlyPeriodWindow(
  asOf: string,
  period: DunnHourlyPeriod,
): Promise<{
  startDate: string;
  endDate: string;
  lyStartDate: string;
  lyEndDate: string;
}> {
  if (period === "DAY" || period === "WTD") {
    const startDate = period === "DAY" ? asOf : startOfWeekMonday(asOf);
    return {
      startDate,
      endDate: asOf,
      lyStartDate: shiftWeeks(startDate, -52),
      lyEndDate: shiftWeeks(asOf, -52),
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

function sumHourlyRows(rows: HourlyRow[]): {
  net_sales: number;
  orders_count: number;
} {
  return rows.reduce(
    (totals, row) => ({
      net_sales: round2(totals.net_sales + c2d(row.netSalesCents)),
      orders_count: totals.orders_count + row.ordersCount,
    }),
    { net_sales: 0, orders_count: 0 },
  );
}

export async function getDunnHourlySales(input: {
  asOf: string;
  period: DunnHourlyPeriod;
  allowedStoreIdNums: number[];
  selectedStoreIdNum: number | null;
  weekday?: number;
}) {
  const { startDate, endDate, lyStartDate, lyEndDate } =
    await resolveHourlyPeriodWindow(input.asOf, input.period);
  const selectedStoreIds =
    input.selectedStoreIdNum === null
      ? input.allowedStoreIdNums
      : [input.selectedStoreIdNum];

  const emptyResult = { hourly: [], totals: sumHourlyRows([]) };
  const [currentRows, lastYearRows] =
    selectedStoreIds.length === 0
      ? [[], []]
      : await Promise.all([
          queryHourlyAgg(startDate, endDate, selectedStoreIds, input.weekday),
          queryHourlyAgg(
            lyStartDate,
            lyEndDate,
            selectedStoreIds,
            input.weekday,
          ),
        ]);

  const toPayload = (rows: HourlyRow[]) => ({
    hourly: rows.map((row) => ({
      hour: row.hour,
      net_sales: c2d(row.netSalesCents),
      orders_count: row.ordersCount,
    })),
    totals: sumHourlyRows(rows),
  });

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
    current:
      selectedStoreIds.length === 0 ? emptyResult : toPayload(currentRows),
    last_year:
      selectedStoreIds.length === 0 ? emptyResult : toPayload(lastYearRows),
  };
}

// ── internal: KPIs ──────────────────────────────────────────────────────────

async function fetchKpis(
  asOf: string,
  range: string,
  storeIds?: number[],
  systemStoreIds?: number[],
): Promise<KpiResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);

  // Last year equivalent — 52 weeks back so day-of-week aligns
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const systemScope = systemStoreIds ?? storeIds;
  const [cur, ly] = await Promise.all([
    queryPeriodAgg(startDate, endDate, systemScope),
    queryPeriodAgg(lyStart, lyEnd, systemScope),
  ]);
  const [selectedCur, selectedLy] = sameStoreScope(storeIds, systemScope)
    ? [cur, ly]
    : await Promise.all([
        queryPeriodAgg(startDate, endDate, storeIds),
        queryPeriodAgg(lyStart, lyEnd, storeIds),
      ]);

  const netSales = c2d(num(cur.net_sales_cents));
  const lyNetSales = c2d(num(ly.net_sales_cents));
  const compNetSales = c2d(num(selectedCur.comp_net_sales_cents));
  const lyCompNetSales = c2d(num(selectedLy.comp_net_sales_cents));
  const traffic = num(cur.check_count);
  const lyTraffic = num(ly.check_count);
  const checkCount = num(cur.check_count);
  const lyCheckCount = num(ly.check_count);
  const avgCheck = checkCount > 0 ? netSales / checkCount : 0;
  const lyAvgCheck = lyCheckCount > 0 ? lyNetSales / lyCheckCount : 0;

  const compSalesPct = reportComparablePctChange(compNetSales, lyCompNetSales);

  return [
    {
      label: "Total System Sales",
      value: netSales,
      previousValue: lyNetSales,
      changePercent: reportComparablePctChange(netSales, lyNetSales),
      format: "currency",
    },
    {
      label: "Total Checks",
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
      label: "Comp Sales",
      value: Math.round(compNetSales * 100) / 100,
      previousValue: Math.round(lyCompNetSales * 100) / 100,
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
  // Daily reports read the finalized table live. Purchase Activity follows
  // that same path so a scrape or approved correction appears immediately.
  const rows = (await queryDailyAgg(startDate, endDate, storeIds)).map((r) => ({
    busi_date: (r.busi_date as string | null) ?? "",
    net_sales_cents: num(r.net_sales_cents),
    check_count: num(r.check_count),
  }));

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

  const results = await Promise.all(
    horizons.map(async (h) => {
      const [cur, ly] = await Promise.all([
        queryPeriodAgg(h.startDate, h.endDate, storeIds),
        queryPeriodAgg(h.lyStartDate, h.lyEndDate, storeIds),
      ]);

      const sales = c2d(num(cur.net_sales_cents));
      const lySales = c2d(num(ly.net_sales_cents));
      const traffic = num(cur.check_count);

      return {
        horizon: h.label,
        sales,
        trafficCount: traffic,
        varianceToLY: reportComparablePctChange(sales, lySales),
        varianceToIndustry: 0,
      };
    }),
  );

  return results;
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
): Promise<{
  top: StorePerformanceResponse[];
  bottom: StorePerformanceResponse[];
  allStores: StoreWithSales[];
}> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const [curRows, lyRows] = await Promise.all([
    queryStorePeriodAgg(startDate, endDate, storeIds),
    queryStorePeriodAgg(lyStart, lyEnd, storeIds),
  ]);

  const lyMap = new Map<number, number>();
  for (const r of lyRows) {
    lyMap.set(num(r.store_id_num), num(r.net_sales_cents));
  }

  const allStores: StoreWithSales[] = curRows.map((r) => {
    const storeNum = num(r.store_id_num);
    const storeId = normalizedText(r.store_id, String(storeNum));
    return {
      storeId,
      storeName: normalizedText(r.store_name, storeId),
      netSalesCur: num(r.net_sales_cents),
      netSalesLy: lyMap.get(storeNum) ?? 0,
    };
  });

  const ranked = allStores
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

  const toResponse = (
    s: (typeof ranked)[number],
  ): StorePerformanceResponse => ({
    storeId: s.storeId,
    storeName: s.storeName,
    location: "",
    compSalesPercent: s.compPct,
    sales: c2d(s.netSalesCur),
    customerServiceRating: null,
    rankChange: 0,
  });

  const top = ranked.slice(0, 5).map(toResponse);
  const bottom = ranked.slice(-5).reverse().map(toResponse);

  return { top, bottom, allStores };
}

// ── internal: sales channels ────────────────────────────────────────────────

const REV_CENTER_COLORS: Record<string, string> = {
  "1": "#10b981",
  "3": "#3b82f6",
  "5": "#2563eb",
  "6": "#1e40af",
  "7777810": "#60a5fa",
  "7777832": "#f97316",
  "7777833": "#ec4899",
  "7777834": "#14b8a6",
  qu_web_take_out: "#93c5fd",
  Unknown: "#6b7280",
};

async function fetchSalesChannels(
  asOf: string,
  storeIds?: number[],
): Promise<SalesChannelResponse[]> {
  const startDate = addDays(asOf, -29);
  const rows = await queryRevCenterAgg(startDate, asOf, storeIds);

  const totalCents = rows.reduce((s, r) => s + num(r.net_sales_cents), 0);
  if (totalCents === 0) return [];

  const fallbackColors = ["#8b5cf6", "#ec4899", "#14b8a6", "#f97316"];
  let colorIdx = 0;

  return rows.map((r) => {
    const revCenterId = normalizedText(r.rev_center_id);
    const color =
      REV_CENTER_COLORS[revCenterId] ??
      fallbackColors[colorIdx++ % fallbackColors.length];
    return {
      channel: revCenterId,
      revCenterId,
      value: Math.round((num(r.net_sales_cents) / totalCents) * 1000) / 10,
      color,
    };
  });
}

// ── internal: segments (by order type / channel) ────────────────────────────

async function fetchSegments(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<SegmentResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const [curRows, lyRows] = await Promise.all([
    queryRevCenterAgg(startDate, endDate, storeIds),
    queryRevCenterAgg(lyStart, lyEnd, storeIds),
  ]);

  const lyMap = new Map<string, number>();
  for (const r of lyRows) {
    lyMap.set(normalizedText(r.rev_center_id), num(r.net_sales_cents));
  }

  return curRows.map((r) => {
    const revCenterId = normalizedText(r.rev_center_id);
    const salesCents = num(r.net_sales_cents);
    const checks = num(r.check_count);
    const sales = c2d(salesCents);
    const avgCheck = checks > 0 ? Math.round((sales / checks) * 100) / 100 : 0;
    const lySalesCents = lyMap.get(revCenterId) ?? 0;
    const compSales = pctChange(salesCents, lySalesCents);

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

// ── internal: daypart sales ─────────────────────────────────────────────────

const DAYPART_DEFINITIONS = getDaypartProfile(BRAND_KEY);

function aggregateHourlyToDayparts(input: {
  current: HourlyRow[];
  lastYear: HourlyRow[];
}): DaypartSalesResponse[] {
  const daypartMap = new Map(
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

  for (const row of input.current) {
    const part = getDaypartForHour(BRAND_KEY, row.hour);
    if (!part) continue;
    const bucket = daypartMap.get(part.daypart);
    if (!bucket) continue;
    bucket.sales += c2d(row.netSalesCents);
    bucket.traffic += row.ordersCount;
  }

  for (const row of input.lastYear) {
    const part = getDaypartForHour(BRAND_KEY, row.hour);
    if (!part) continue;
    const bucket = daypartMap.get(part.daypart);
    if (!bucket) continue;
    bucket.lastYearSales += c2d(row.netSalesCents);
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

async function fetchDaypartSales(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<DaypartSalesResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const [current, lastYear] = await Promise.all([
    queryHourlyAgg(startDate, endDate, storeIds),
    queryHourlyAgg(lyStart, lyEnd, storeIds),
  ]);

  return aggregateHourlyToDayparts({ current, lastYear });
}

// ── internal: quartiles ─────────────────────────────────────────────────────

async function fetchQuartiles(
  asOf: string,
  storeIds?: number[],
  focusStoreId?: number,
): Promise<QuartileResponse[]> {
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
    lyMap.set(num(r.store_id_num), num(r.net_sales_cents));
  }

  const allStores: StoreWithSales[] = curRows.map((r) => {
    const storeNum = num(r.store_id_num);
    const storeId = normalizedText(r.store_id, String(storeNum));
    return {
      storeId,
      storeName: normalizedText(r.store_name, storeId),
      netSalesCur: num(r.net_sales_cents),
      netSalesLy: lyMap.get(storeNum) ?? 0,
    };
  });

  return computeQuartiles(allStores, focusStoreId);
}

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

export const dunnDailySalesTestUtils = {
  periodAggSql,
  dailyAggSql,
  storePeriodAggSql,
  revCenterAggSql,
  hourlyAggSql,
  daypartCoverageSql,
  mapDaypartCoverageRows,
};
