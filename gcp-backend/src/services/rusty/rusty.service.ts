/**
 * Rusty Taco service layer.
 *
 * Reads from Postgres serving-layer tables and returns the same dashboard
 * response shape the frontend currently expects.
 */
import { pool } from "../../config/db";
import { getCachedDailyTotals } from "../athena/dailyTrendCache";
import { getMomosRatingsMap } from "../momos/momos.service";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

import type {
  KpiResponse,
  DailyDataPointResponse,
  TimeHorizonResponse,
  StorePerformanceResponse,
  SalesChannelResponse,
  QuartileResponse,
  SegmentResponse,
  RustyDashboardResponse,
} from "../../models/rusty.types";

const BRAND_KEY = "rusty_taco";
const CORPORATE_STORE_ID = 536;

// ── helpers ─────────────────────────────────────────────────────────────────

/** cents → dollars, rounded to 2 decimals */
function c2d(cents: number): number {
  return Math.round(cents) / 100;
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
  d.business_date::text                AS busi_date,
  COALESCE(SUM(d.net_sales_cents), 0)  AS net_sales_cents,
  COALESCE(SUM(d.check_count), 0)      AS check_count
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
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
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name,
  COALESCE(SUM(d.net_sales_cents), 0) AS net_sales_cents
FROM serving.fact_store_day d
JOIN public.stores s ON s.id = d.store_id
WHERE d.brand_key = $1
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
  const { rows } = await pool.query(periodAggSql(), [
    BRAND_KEY,
    startDate,
    endDate,
    storeIdsParam(storeIds),
  ]);
  return rows[0] ?? {};
}

async function queryDailyAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await pool.query(dailyAggSql(), [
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
  const { rows } = await pool.query(storePeriodAggSql(), [
    BRAND_KEY,
    startDate,
    endDate,
    storeIdsParam(storeIds),
  ]);
  return rows as Array<Record<string, string | number | null>>;
}

async function queryChannelAgg(
  startDate: string,
  endDate: string,
  storeIds?: number[],
) {
  const { rows } = await pool.query(channelAggSql(), [
    BRAND_KEY,
    startDate,
    endDate,
    storeIdsParam(storeIds),
  ]);
  return rows as Array<Record<string, string | number | null>>;
}

// ── public: full dashboard endpoint ─────────────────────────────────────────

export interface DashboardOpts {
  /** YYYY-MM-DD — the "as of" date (defaults to yesterday) */
  asOf: string;
  /** Store numeric IDs to filter; empty = all stores */
  storeIds?: number[];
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
    kpiRange = "1D",
    chartRange = "1M",
    leaderboardRange = "1M",
  } = opts;
  const [compStoreIds, compOnlyStoreIds] = await Promise.all([
    resolveCompScopedStoreIds(storeIds),
    resolveCompScopedStoreIds(storeIds, { includeCorporate: false }),
  ]);

  // Run all independent queries in parallel
  const [kpis, dailyTrend, timeHorizons, leaderboard, salesChannels] =
    await Promise.all([
      fetchKpis(asOf, kpiRange, storeIds, compStoreIds),
      fetchDailyTrend(asOf, chartRange, storeIds),
      fetchTimeHorizons(asOf, storeIds),
      fetchLeaderboard(asOf, leaderboardRange, storeIds, compOnlyStoreIds),
      fetchSalesChannels(asOf, storeIds),
    ]);

  // Quartiles are derived from the leaderboard store data
  const quartiles = computeQuartiles(leaderboard.allStores);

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
): Promise<KpiResponse[]> {
  return fetchKpis(asOf, range, storeIds);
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
): Promise<TimeHorizonResponse[]> {
  return fetchTimeHorizons(asOf, storeIds);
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
): Promise<QuartileResponse[]> {
  const lb = await fetchLeaderboard(asOf, range, storeIds);
  return computeQuartiles(lb.allStores);
}

export async function getRustySegments(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<SegmentResponse[]> {
  return fetchSegments(asOf, range, storeIds);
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
  AND d.business_date BETWEEN $2::date AND $3::date
ORDER BY store_id_num ASC NULLS LAST, store_id ASC
  `.trim();
  const { rows } = await pool.query(sql, [BRAND_KEY, startDate, asOf]);
  return rows.map((r) => ({
    storeId: (r.store_id as string | null) ?? "",
    storeIdNum: num(r.store_id_num as string | number | null),
    storeName:
      (r.store_name as string | null) ?? (r.store_id as string | null) ?? "",
  }));
}

type RustyHourlyRow = {
  hour: number;
  net_sales: number;
  orders_count: number;
};

export type RustyHourlyPeriod = "WTD" | "PTD" | "QTD" | "YTD";

type RustyHourlyTotals = {
  net_sales: number;
  orders_count: number;
};

function hourlyAggSql() {
  return `
SELECT
  h.hour_of_day::int AS hour,
  COALESCE(SUM(h.net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(h.check_count), 0)     AS orders_count
FROM serving.fact_store_hour h
JOIN public.stores s ON s.id = h.store_id
WHERE h.brand_key = $1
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
  )
GROUP BY h.hour_of_day
ORDER BY h.hour_of_day ASC
  `.trim();
}

async function queryHourlyAgg(input: {
  startDate: string;
  endDate: string;
  allowedStoreIdNums: number[];
  selectedStoreIdNum: number | null;
}): Promise<{ hourly: RustyHourlyRow[]; totals: RustyHourlyTotals }> {
  if (input.allowedStoreIdNums.length === 0) {
    return {
      hourly: [],
      totals: { net_sales: 0, orders_count: 0 },
    };
  }

  const { rows } = await pool.query(hourlyAggSql(), [
    BRAND_KEY,
    input.startDate,
    input.endDate,
    storeIdsParam(input.allowedStoreIdNums),
    input.selectedStoreIdNum,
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
  if (period === "WTD") {
    const startDate = startOfWeekMonday(asOf);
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
}) {
  const { startDate, endDate, lyStartDate, lyEndDate } =
    await resolveHourlyPeriodWindow(input.asOf, input.period);

  const [current, lastYear] = await Promise.all([
    queryHourlyAgg({
      startDate,
      endDate,
      allowedStoreIdNums: input.allowedStoreIdNums,
      selectedStoreIdNum: input.selectedStoreIdNum,
    }),
    queryHourlyAgg({
      startDate: lyStartDate,
      endDate: lyEndDate,
      allowedStoreIdNums: input.allowedStoreIdNums,
      selectedStoreIdNum: input.selectedStoreIdNum,
    }),
  ]);

  const daySpanMs =
    new Date(`${endDate}T00:00:00Z`).getTime() -
    new Date(`${startDate}T00:00:00Z`).getTime();
  const days = Math.max(1, Math.floor(daySpanMs / 86400000) + 1);

  return {
    brand: BRAND_KEY,
    range: { period: input.period, start: startDate, end: endDate, days },
    current,
    last_year: lastYear,
  };
}

// ── internal: KPIs ──────────────────────────────────────────────────────────

async function fetchKpis(
  asOf: string,
  range: string,
  storeIds?: number[],
  resolvedCompStoreIds?: number[],
): Promise<KpiResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);

  // Last year equivalent — 52 weeks back so day-of-week aligns
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);
  const compStoreIds =
    resolvedCompStoreIds ?? (await resolveCompScopedStoreIds(storeIds));

  const [cur, ly, compCur, compLy] = await Promise.all([
    queryPeriodAgg(startDate, endDate, storeIds),
    queryPeriodAgg(lyStart, lyEnd, storeIds),
    compStoreIds.length > 0
      ? queryStorePeriodAgg(startDate, endDate, compStoreIds)
      : Promise.resolve(null),
    compStoreIds.length > 0
      ? queryStorePeriodAgg(lyStart, lyEnd, compStoreIds)
      : Promise.resolve(null),
  ]);

  const netSales = c2d(num(cur.net_sales_cents as string | number | null));
  const lyNetSales = c2d(num(ly.net_sales_cents as string | number | null));
  const traffic = num(cur.check_count as string | number | null);
  const lyTraffic = num(ly.check_count as string | number | null);
  const checkCount = num(cur.check_count as string | number | null);
  const lyCheckCount = num(ly.check_count as string | number | null);
  const avgCheck = checkCount > 0 ? netSales / checkCount : 0;
  const lyAvgCheck = lyCheckCount > 0 ? lyNetSales / lyCheckCount : 0;

  const compCurrentByStore = new Map<number, number>();
  for (const row of compCur ?? []) {
    const sid = normalizeStoreIdNum(row.store_id as string | null);
    if (!sid) continue;
    compCurrentByStore.set(
      sid,
      num(row.net_sales_cents as string | number | null),
    );
  }
  const compLyByStore = new Map<number, number>();
  for (const row of compLy ?? []) {
    const sid = normalizeStoreIdNum(row.store_id as string | null);
    if (!sid) continue;
    compLyByStore.set(sid, num(row.net_sales_cents as string | number | null));
  }
  // "Open" follows report semantics: stores present in current-period rows.
  const openCompStoreIds = [...compCurrentByStore.keys()];
  const compCurrentCents = openCompStoreIds.reduce(
    (sum, sid) => sum + (compCurrentByStore.get(sid) ?? 0),
    0,
  );
  const compLyCents = openCompStoreIds.reduce(
    (sum, sid) => sum + (compLyByStore.get(sid) ?? 0),
    0,
  );
  const compNetSales = c2d(compCurrentCents);
  const compLyNetSales = c2d(compLyCents);
  const compSalesPct = pctChange(compNetSales, compLyNetSales);
  return [
    {
      label: "Total System Sales",
      value: netSales,
      previousValue: lyNetSales,
      changePercent: pctChange(netSales, lyNetSales),
      format: "currency",
    },
    {
      label: "Total Checks",
      value: traffic,
      previousValue: lyTraffic,
      changePercent: pctChange(traffic, lyTraffic),
      format: "number",
    },
    {
      label: "Average Check",
      value: Math.round(avgCheck * 100) / 100,
      previousValue: Math.round(lyAvgCheck * 100) / 100,
      changePercent: pctChange(avgCheck, lyAvgCheck),
      format: "currency",
    },
    {
      label: "Comp Sales",
      value: Math.round(compNetSales * 100) / 100,
      previousValue: Math.round(compLyNetSales * 100) / 100,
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
  const prefix = `rusty:${[...(storeIds ?? [])].sort((a, b) => a - b).join(",")}`;
  const rows = await getCachedDailyTotals({
    prefix,
    startDate,
    endDate,
    fetchRange: async (s, e) => {
      const res = await queryDailyAgg(s, e, storeIds);
      return res.map((r) => ({
        busi_date: (r.busi_date as string | null) ?? "",
        net_sales_cents: num(r.net_sales_cents as string | number | null),
        check_count: num(r.check_count as string | number | null),
      }));
    },
  });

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

      const sales = c2d(num(cur.net_sales_cents as string | number | null));
      const lySales = c2d(num(ly.net_sales_cents as string | number | null));
      const traffic = num(cur.check_count as string | number | null);

      return {
        horizon: h.label,
        sales,
        trafficCount: traffic,
        varianceToLY: pctChange(sales, lySales),
        varianceToIndustry: 0, // no industry data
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
  resolvedCompStoreIds?: number[],
): Promise<{
  top: StorePerformanceResponse[];
  bottom: StorePerformanceResponse[];
  allStores: StoreWithSales[];
}> {
  const { startDate, endDate } = resolveRange(asOf, range);
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const [curRows, lyRows, momosRatings] = await Promise.all([
    queryStorePeriodAgg(startDate, endDate, storeIds),
    queryStorePeriodAgg(lyStart, lyEnd, storeIds),
    getMomosRatingsMap(),
  ]);

  // Build LY lookup by normalized numeric store id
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

  const compStoreIds =
    resolvedCompStoreIds ?? (await resolveCompScopedStoreIds(storeIds));
  const compStoreIdSet = new Set(compStoreIds);

  // Sort by comp-sales % descending (comp-eligible stores only)
  const ranked = allStores
    .filter((s) => compStoreIdSet.has(num(s.storeId)))
    .map((s) => ({
      ...s,
      compPct: pctChange(s.netSalesCur, s.netSalesLy),
    }))
    .sort((a, b) => b.compPct - a.compPct);

  const toResponse = (s: (typeof ranked)[number]): StorePerformanceResponse => {
    const storeIdNum = Number(s.storeId);
    const rating = Number.isFinite(storeIdNum)
      ? momosRatings.get(storeIdNum)
      : undefined;
    return {
      storeId: s.storeId,
      storeName: s.storeName,
      location: "",
      compSalesPercent: s.compPct,
      sales: c2d(s.netSalesCur),
      customerServiceRating: rating?.rating ?? 0,
      rankChange: 0, // requires historical rank snapshots
      reviewCount: rating?.reviewCount ?? 0,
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

function computeQuartiles(allStores: StoreWithSales[]): QuartileResponse[] {
  if (allStores.length === 0) {
    return [
      { quartile: "Q1 (Top 25%)", auv: 0, delta: 0 },
      { quartile: "Q2", auv: 0, delta: 0 },
      { quartile: "Q3", auv: 0, delta: 0 },
      { quartile: "Q4 (Bottom 25%)", auv: 0, delta: 0 },
      { quartile: "Total", auv: 0, delta: 0 },
    ];
  }

  // Sort stores by net_sales descending
  const sorted = [...allStores].sort((a, b) => b.netSalesCur - a.netSalesCur);
  const n = sorted.length;

  const quartileSlice = (start: number, end: number) => {
    const slice = sorted.slice(start, end);
    const curSum = slice.reduce((s, x) => s + x.netSalesCur, 0);
    const lySum = slice.reduce((s, x) => s + x.netSalesLy, 0);
    const count = slice.length || 1;
    const auv = c2d(curSum / count);
    const lyAuv = c2d(lySum / count);
    return { auv: Math.round(auv), delta: Math.round(auv - lyAuv) };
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
    { quartile: "Total", ...total },
  ];
}
