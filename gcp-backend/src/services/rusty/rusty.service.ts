/**
 * Rusty Taco service layer.
 *
 * Queries Athena (via athena.service.ts + rusty.sql.ts) and shapes the raw
 * cent-based rows into the dollar-based JSON shapes the frontend expects.
 */
import { runAthenaQuery } from "../athena/athena.service";
import {
  dailyTotalsSql,
  periodTotalsSql,
  storePeriodTotalsSql,
  salesByChannelSql,
  segmentByChannelSql,
  distinctStoresSql,
} from "../athena/queries/rusty.sql";
import { getCachedDailyTotals } from "../athena/dailyTrendCache";
import { getMomosRatingsMap } from "../momos/momos.service";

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

/** First day of the month containing `ymd` */
function monthStart(ymd: string): string {
  return ymd.slice(0, 8) + "01";
}

/** First day of the quarter containing `ymd` */
function quarterStart(ymd: string): string {
  const m = parseInt(ymd.slice(5, 7), 10);
  const qm = Math.floor((m - 1) / 3) * 3 + 1;
  return ymd.slice(0, 5) + String(qm).padStart(2, "0") + "-01";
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

  // Run all independent queries in parallel
  const [kpis, dailyTrend, timeHorizons, leaderboard, salesChannels] =
    await Promise.all([
      fetchKpis(asOf, kpiRange, storeIds),
      fetchDailyTrend(asOf, chartRange, storeIds),
      fetchTimeHorizons(asOf, storeIds),
      fetchLeaderboard(asOf, leaderboardRange, storeIds),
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
  const lb = await fetchLeaderboard(asOf, range, storeIds);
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
  const sql = distinctStoresSql({ startDate, endDate: asOf });
  const rows = await runAthenaQuery(sql);
  return rows.map((r) => ({
    storeId: r.store_id ?? "",
    storeIdNum: num(r.store_id_num),
    storeName: r.store_name ?? r.store_id ?? "",
  }));
}

// ── internal: KPIs ──────────────────────────────────────────────────────────

async function fetchKpis(
  asOf: string,
  range: string,
  storeIds?: number[],
): Promise<KpiResponse[]> {
  const { startDate, endDate } = resolveRange(asOf, range);

  // Last year equivalent — 52 weeks back so day-of-week aligns
  const lyStart = shiftWeeks(startDate, -52);
  const lyEnd = shiftWeeks(endDate, -52);

  const [curRows, lyRows] = await Promise.all([
    runAthenaQuery(periodTotalsSql({ startDate, endDate, storeIds })),
    runAthenaQuery(
      periodTotalsSql({ startDate: lyStart, endDate: lyEnd, storeIds }),
    ),
  ]);

  const cur = curRows[0] ?? {};
  const ly = lyRows[0] ?? {};

  const netSales = c2d(num(cur.net_sales_cents));
  const lyNetSales = c2d(num(ly.net_sales_cents));
  const traffic = num(cur.check_count);
  const lyTraffic = num(ly.check_count);
  const checkCount = num(cur.check_count);
  const lyCheckCount = num(ly.check_count);
  const avgCheck = checkCount > 0 ? netSales / checkCount : 0;
  const lyAvgCheck = lyCheckCount > 0 ? lyNetSales / lyCheckCount : 0;

  const compSalesPct = pctChange(netSales, lyNetSales);
  const lyCompSalesPct = 0; // no prior-prior year for now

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
      label: "Comp Sales %",
      value: Math.round(compSalesPct * 10) / 10,
      previousValue: lyCompSalesPct,
      changePercent: compSalesPct - lyCompSalesPct,
      format: "percent",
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
      const sql = dailyTotalsSql({ startDate: s, endDate: e, storeIds });
      const res = await runAthenaQuery(sql);
      return res.map((r) => ({
        busi_date: r.busi_date ?? "",
        net_sales_cents: num(r.net_sales_cents),
        check_count: num(r.check_count),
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
  const horizons = [
    { label: "PTD" as const, startDate: monthStart(asOf), endDate: asOf },
    { label: "QTD" as const, startDate: quarterStart(asOf), endDate: asOf },
    { label: "YTD" as const, startDate: yearStart(asOf), endDate: asOf },
  ];

  const results = await Promise.all(
    horizons.map(async (h) => {
      const lyStart = shiftWeeks(h.startDate, -52);
      const lyEnd = shiftWeeks(h.endDate, -52);

      const [curRows, lyRows] = await Promise.all([
        runAthenaQuery(
          periodTotalsSql({
            startDate: h.startDate,
            endDate: h.endDate,
            storeIds,
          }),
        ),
        runAthenaQuery(
          periodTotalsSql({ startDate: lyStart, endDate: lyEnd, storeIds }),
        ),
      ]);

      const cur = curRows[0] ?? {};
      const ly = lyRows[0] ?? {};

      const sales = c2d(num(cur.net_sales_cents));
      const lySales = c2d(num(ly.net_sales_cents));
      const traffic = num(cur.check_count);

      return {
        horizon: h.label,
        sales,
        trafficCount: traffic,
        varianceToLY: pctChange(sales, lySales),
        varianceToIndustry: 0, // no industry data in Athena yet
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

  const [curRows, lyRows, momosRatings] = await Promise.all([
    runAthenaQuery(storePeriodTotalsSql({ startDate, endDate, storeIds })),
    runAthenaQuery(
      storePeriodTotalsSql({ startDate: lyStart, endDate: lyEnd, storeIds }),
    ),
    getMomosRatingsMap(),
  ]);

  // Build LY lookup by store_id_num
  const lyMap = new Map<number, number>();
  for (const r of lyRows) {
    lyMap.set(num(r.store_id_num), num(r.net_sales_cents));
  }

  const allStores: StoreWithSales[] = curRows.map((r) => {
    const storeNum = num(r.store_id_num);
    return {
      storeId: r.store_id ?? String(storeNum),
      storeName: r.store_name ?? r.store_id ?? String(storeNum),
      netSalesCur: num(r.net_sales_cents),
      netSalesLy: lyMap.get(storeNum) ?? 0,
    };
  });

  // Sort by comp-sales % descending
  const ranked = allStores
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
      location: "", // no location data in the Athena table
      compSalesPercent: s.compPct,
      sales: c2d(s.netSalesCur),
      customerServiceRating: rating?.rating ?? 0,
      rankChange: 0, // would require comparing to a prior period's ranking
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
  const sql = salesByChannelSql({ startDate, endDate: asOf, storeIds });
  const rows = await runAthenaQuery(sql);

  const totalCents = rows.reduce((s, r) => s + num(r.net_sales_cents), 0);
  if (totalCents === 0) return [];

  const fallbackColors = ["#8b5cf6", "#ec4899", "#14b8a6", "#f97316"];
  let colorIdx = 0;

  return rows.map((r) => {
    const channel = r.order_type ?? "Unknown";
    const color =
      CHANNEL_COLORS[channel] ??
      fallbackColors[colorIdx++ % fallbackColors.length];
    return {
      channel,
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
    runAthenaQuery(segmentByChannelSql({ startDate, endDate, storeIds })),
    runAthenaQuery(
      segmentByChannelSql({ startDate: lyStart, endDate: lyEnd, storeIds }),
    ),
  ]);

  // Build LY lookup by order_type
  const lyMap = new Map<string, number>();
  for (const r of lyRows) {
    lyMap.set(r.order_type ?? "Unknown", num(r.net_sales_cents));
  }

  return curRows.map((r) => {
    const channel = r.order_type ?? "Unknown";
    const salesCents = num(r.net_sales_cents);
    const checks = num(r.check_count);
    const sales = c2d(salesCents);
    const avgCheck = checks > 0 ? Math.round((sales / checks) * 100) / 100 : 0;
    const lySalesCents = lyMap.get(channel) ?? 0;
    const compSales = pctChange(salesCents, lySalesCents);

    return {
      segment: channel,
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
