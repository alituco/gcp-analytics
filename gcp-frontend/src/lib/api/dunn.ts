import { accessFetch } from "@/src/lib/access/client";
/**
 * Frontend API client for Dunn Brothers daily sales endpoints.
 * Uses the shared withBase() helper so it respects NEXT_PUBLIC_API_BASE_URL
 * in dev and same-origin proxy in prod.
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

interface DunnKpisResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  kpis: KPIMetric[];
}

interface DunnDailyTrendResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  dailyTrend: DailyDataPoint[];
}

interface DunnTimeHorizonsResponse {
  brand: "dunn_brothers";
  asOf: string;
  timeHorizons: TimeHorizonData[];
}

interface DunnLeaderboardResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  topPerformers: StorePerformance[];
  bottomPerformers: StorePerformance[];
}

interface DunnSalesChannelsResponse {
  brand: "dunn_brothers";
  asOf: string;
  salesChannels: SalesChannelDatum[];
}

interface DunnQuartilesResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  quartiles: {
    quartile: string;
    auv: number;
    delta: number;
    isHighlighted?: boolean;
  }[];
}

interface DunnSegmentsResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  segments: SegmentRow[];
}

interface DunnDaypartSalesResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  daypartSales: DaypartSalesDatum[];
  daypartCoverage?: DaypartCoverage;
}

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

export async function fetchDunnKpis(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnKpisResponse> {
  return get<DunnKpisResponse>(
    `/api/dunn/kpis${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

export async function fetchDunnDailyTrend(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnDailyTrendResponse> {
  return get<DunnDailyTrendResponse>(
    `/api/dunn/daily-trend${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

export async function fetchDunnTimeHorizons(opts: {
  signal?: AbortSignal;
  asOf: string;
  storeIds?: number[];
}): Promise<DunnTimeHorizonsResponse> {
  return get<DunnTimeHorizonsResponse>(
    `/api/dunn/time-horizons${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

export async function fetchDunnLeaderboard(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnLeaderboardResponse> {
  return get<DunnLeaderboardResponse>(
    `/api/dunn/leaderboard${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

export async function fetchDunnSalesChannels(opts: {
  signal?: AbortSignal;
  asOf: string;
  storeIds?: number[];
}): Promise<DunnSalesChannelsResponse> {
  return get<DunnSalesChannelsResponse>(
    `/api/dunn/sales-channels${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

export async function fetchDunnQuartiles(opts: {
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnQuartilesResponse> {
  return get<DunnQuartilesResponse>(
    `/api/dunn/quartiles${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
  );
}

export async function fetchDunnSegments(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnSegmentsResponse> {
  return get<DunnSegmentsResponse>(
    `/api/dunn/segments${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

export async function fetchDunnDaypartSales(opts: {
  signal?: AbortSignal;
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnDaypartSalesResponse> {
  return get<DunnDaypartSalesResponse>(
    `/api/dunn/daypart-sales${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
    opts.signal,
  );
}

// ── Weekly Sales ──────────────────────────────────────────────────────────────

export interface DunnWeeklyPoint {
  week: string;
  weekLabel: string;
  sales: number;
  grossSales: number;
  tax: number;
  traffic: number;
  salesGrowthPercent: number;
}

export interface DunnWeeklyStore {
  storeId: string;
  storeName: string;
  type: "corporate" | "franchise";
  franchisee_name?: string | null;
  region: string;
  salesBand: string;
  geography: string;
  state: string;
  city: string;
  latitude: number;
  longitude: number;
  weeklySales: number;
  lastYearWeeklySales?: number;
  yesterdaySales?: number;
  salesChangePercent: number;
  weeklyTraffic: number;
  yesterdayTraffic?: number;
  trafficChangePercent: number;
  isComp: boolean;
  tags: string[];
  weeklyHistory: DunnWeeklyPoint[];
}

interface DunnWeeklySummaryResponse {
  brand: string;
  asOf: string;
  weeks: number;
  weeklyData: DunnWeeklyPoint[];
}

interface DunnWeeklyStoresResponse {
  brand: string;
  weekStart: string;
  weekEnd: string;
  stores: DunnWeeklyStore[];
}

export async function fetchDunnWeeklySummary(
  weeks = 12,
  asOf?: string,
  storeIds?: number[],
): Promise<DunnWeeklySummaryResponse> {
  return get<DunnWeeklySummaryResponse>(
    `/api/rusty/weekly-summary${qs({ weeks, asOf, storeIds: storeIds?.join(",") })}`,
  );
}

export async function fetchDunnWeeklyStores(
  asOf?: string,
  storeIds?: number[],
): Promise<DunnWeeklyStoresResponse> {
  return get<DunnWeeklyStoresResponse>(
    `/api/rusty/weekly-stores${qs({ asOf, storeIds: storeIds?.join(",") })}`,
  );
}

export interface WeeklyChannelDatum {
  revCenterId: string;
  netSales: number;
  checkCount: number;
  pct: number;
}

export interface WeeklyChannelMixResponse {
  brand: string;
  asOf: string;
  weeks: number;
  start: string;
  channels: WeeklyChannelDatum[];
}

export async function fetchWeeklyChannelMix(
  weeks = 12,
  asOf?: string,
  storeIds?: number[],
): Promise<WeeklyChannelMixResponse> {
  return get<WeeklyChannelMixResponse>(
    `/api/rusty/weekly-channel-mix${qs({ weeks, asOf, storeIds: storeIds?.join(",") })}`,
  );
}

export interface StoreWeeklyHistoryResponse {
  brand: string;
  asOf: string;
  weeks: number;
  store: DunnWeeklyStore;
}

export async function fetchStoreWeeklyHistory(
  storeId: string,
  weeks = 12,
  asOf?: string,
): Promise<StoreWeeklyHistoryResponse> {
  return get<StoreWeeklyHistoryResponse>(
    `/api/rusty/store-weekly-history${qs({ storeId, weeks, asOf })}`,
  );
}
