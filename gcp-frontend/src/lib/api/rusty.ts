import { accessFetch } from "@/src/lib/access/client";
/**
 * Frontend API client for Rusty Taco endpoints.
 *
 * All functions use the shared withBase() helper so they respect
 * NEXT_PUBLIC_API_BASE_URL in dev and same-origin proxy in prod.
 */
import { withBase } from "./client";
import type {
  KPIMetric,
  DailyDataPoint,
  TimeHorizonData,
  StorePerformance,
  SalesChannelDatum,
  SegmentRow,
  DaypartSalesDatum,
  DaypartCoverage,
} from "../../features/dailySales/types";

// ── response shapes from the backend ────────────────────────────────────────

interface RustyDashboardResponse {
  brand: "rusty_taco";
  asOf: string;
  kpis: KPIMetric[];
  dailyTrend: DailyDataPoint[];
  timeHorizons: TimeHorizonData[];
  topPerformers: StorePerformance[];
  bottomPerformers: StorePerformance[];
  salesChannels: SalesChannelDatum[];
  quartiles: { quartile: string; auv: number; delta: number }[];
}

interface RustyKpisResponse {
  brand: "rusty_taco";
  asOf: string;
  range: string;
  kpis: KPIMetric[];
}

interface RustyDailyTrendResponse {
  brand: "rusty_taco";
  asOf: string;
  range: string;
  dailyTrend: DailyDataPoint[];
}

interface RustyTimeHorizonsResponse {
  brand: "rusty_taco";
  asOf: string;
  timeHorizons: TimeHorizonData[];
}

interface RustyLeaderboardResponse {
  brand: "rusty_taco";
  asOf: string;
  range: string;
  topPerformers: StorePerformance[];
  bottomPerformers: StorePerformance[];
}

interface RustySalesChannelsResponse {
  brand: "rusty_taco";
  asOf: string;
  salesChannels: SalesChannelDatum[];
}

interface RustyStore {
  storeId: string;
  storeIdNum: number;
  storeName: string;
}

interface RustyStoresResponse {
  brand: "rusty_taco";
  stores: RustyStore[];
}

interface RustyQuartilesResponse {
  brand: "rusty_taco";
  asOf: string;
  range: string;
  quartiles: {
    quartile: string;
    auv: number;
    delta: number;
    isHighlighted?: boolean;
  }[];
}

interface RustySegmentsResponse {
  brand: "rusty_taco";
  asOf: string;
  range: string;
  segments: SegmentRow[];
}

interface RustyDaypartSalesResponse {
  brand: "rusty_taco";
  asOf: string;
  range: string;
  daypartSales: DaypartSalesDatum[];
  daypartCoverage?: DaypartCoverage;
}

export interface RustyPlumDailySalesReportResponse {
  busiDate: string;
  stores: Array<{
    ssPK: string;
    store_id: string;
    org: string;
    busiDate: string;
    status_code: string;
    host_used: string;
    action_used: string;
    url_used: string;
    net_sales: string;
    gross_sales: string;
    net_sales_source_field: string;
  }>;
  generatedAt: string;
  reportType?: string;
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  rawCookiesText?: string;
}

// ── helpers ─────────────────────────────────────────────────────────────────

function qs(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "";
  return (
    "?" +
    entries.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&")
  );
}

async function get<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await accessFetch(withBase(url), {
    credentials: "include",
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${url} → ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

// ── public API ──────────────────────────────────────────────────────────────

export type RustySystemScope = "authorized" | "selected";

/**
 * Fetch the full Rusty Taco dashboard in one shot.
 */
export async function fetchRustyDashboard(opts: {
  asOf: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
  kpiRange?: string;
  chartRange?: string;
  leaderboardRange?: string;
  showMomosRating?: boolean;
}): Promise<RustyDashboardResponse> {
  const params: Record<string, string | undefined> = {
    asOf: opts.asOf,
    storeIds: opts.storeIds?.join(","),
    systemScope: opts.systemScope,
    kpiRange: opts.kpiRange,
    chartRange: opts.chartRange,
    leaderboardRange: opts.leaderboardRange,
    showMomosRating: opts.showMomosRating ? "true" : undefined,
  };
  return get<RustyDashboardResponse>(`/api/rusty/dashboard${qs(params)}`);
}

/**
 * Fetch only KPIs (for time-range toggle without reloading everything).
 */
export async function fetchRustyKpis(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
  showMomosRating?: boolean;
}): Promise<RustyKpisResponse> {
  return get<RustyKpisResponse>(
    `/api/rusty/kpis${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(","), systemScope: opts.systemScope, showMomosRating: opts.showMomosRating ? "true" : undefined })}`,
    opts.signal,
  );
}

/**
 * Fetch daily trend data (for chart time-range toggle).
 */
export async function fetchRustyDailyTrend(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
}): Promise<RustyDailyTrendResponse> {
  return get<RustyDailyTrendResponse>(
    `/api/rusty/daily-trend${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(","), systemScope: opts.systemScope })}`,
    opts.signal,
  );
}

/**
 * Fetch PTD / QTD / YTD time horizons.
 */
export async function fetchRustyTimeHorizons(opts: {
  signal?: AbortSignal;
  asOf: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
}): Promise<RustyTimeHorizonsResponse> {
  return get<RustyTimeHorizonsResponse>(
    `/api/rusty/time-horizons${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(","), systemScope: opts.systemScope })}`,
    opts.signal,
  );
}

/**
 * Fetch leaderboard (top/bottom performers).
 */
export async function fetchRustyLeaderboard(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<RustyLeaderboardResponse> {
  return get<RustyLeaderboardResponse>(
    `/api/rusty/leaderboard${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

/**
 * Fetch sales channel breakdown.
 */
export async function fetchRustySalesChannels(opts: {
  signal?: AbortSignal;
  asOf: string;
  storeIds?: number[];
}): Promise<RustySalesChannelsResponse> {
  return get<RustySalesChannelsResponse>(
    `/api/rusty/sales-channels${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

/**
 * Fetch distinct Rusty Taco stores (from Athena data).
 */
export async function fetchRustyStores(opts: {
  asOf: string;
}): Promise<RustyStore[]> {
  const resp = await get<RustyStoresResponse>(
    `/api/rusty/stores${qs({ asOf: opts.asOf, accessModule: "daily-sales" })}`,
  );
  return resp.stores;
}

/**
 * Fetch AUV quartile breakdown.
 */
export async function fetchRustyQuartiles(opts: {
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<RustyQuartilesResponse> {
  return get<RustyQuartilesResponse>(
    `/api/rusty/quartiles${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
  );
}

/**
 * Fetch segment breakdown (by order type / channel).
 */
export async function fetchRustySegments(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<RustySegmentsResponse> {
  return get<RustySegmentsResponse>(
    `/api/rusty/segments${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

/**
 * Fetch daypart sales breakdown.
 */
export async function fetchRustyDaypartSales(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<RustyDaypartSalesResponse> {
  return get<RustyDaypartSalesResponse>(
    `/api/rusty/daypart-sales${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

/**
 * Download the Daily Sales Flash PDF report.
 * Triggers a browser file download.
 */
export async function downloadDailyFlashPdf(opts: {
  asOf: string;
  storeIds?: number[];
}): Promise<void> {
  const url = withBase(
    `/api/reports/daily-flash${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(",") })}`,
  );
  const res = await accessFetch(url, { credentials: "include" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `GET /api/reports/daily-flash → ${res.status}: ${text || res.statusText}`,
    );
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download =
    res.headers.get("content-disposition")?.match(/filename="(.+)"/)?.[1] ??
    `Rusty_Taco_Daily_Flash_${opts.asOf ?? "report"}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}

/**
 * Trigger host-side Plum cookie refresh and return raw cookies/headers.
 */
export async function runRustyPlumDailySalesReport(
  busiDate: string,
): Promise<RustyPlumDailySalesReportResponse> {
  const url = withBase("/api/rusty/plum/daily-sales-report");
  const res = await accessFetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ busi_date: busiDate }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `POST /api/rusty/plum/daily-sales-report → ${res.status}: ${text || res.statusText}`,
    );
  }
  return (await res.json()) as RustyPlumDailySalesReportResponse;
}

/**
 * Trigger scraper-backed Plum Daily Flash request flow.
 */
export async function runRustyPlumDailyFlashReport(
  busiDate: string,
): Promise<RustyPlumDailySalesReportResponse> {
  const url = withBase("/api/rusty/plum/daily-flash-report");
  const res = await accessFetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ busi_date: busiDate }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `POST /api/rusty/plum/daily-flash-report → ${res.status}: ${text || res.statusText}`,
    );
  }
  return (await res.json()) as RustyPlumDailySalesReportResponse;
}

/**
 * Download hybrid Daily Flash PDF:
 * current week/WTD from Plum scraper, the rest from serving layer.
 */
export async function downloadRustyPlumDailyFlashPdf(opts: {
  asOf: string;
  storeIds?: number[];
  systemScope?: RustySystemScope;
}): Promise<void> {
  const url = withBase("/api/rusty/plum/daily-flash-pdf");
  const res = await accessFetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      asOf: opts.asOf,
      storeIds: opts.storeIds,
      systemScope: opts.systemScope,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `POST /api/rusty/plum/daily-flash-pdf → ${res.status}: ${text || res.statusText}`,
    );
  }

  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download =
    res.headers
      .get("content-disposition")
      ?.match(/filename="?([^"]+)"?/)?.[1] ??
    `Rusty_Taco_Daily_Flash_Plumbased_${opts.asOf}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}
