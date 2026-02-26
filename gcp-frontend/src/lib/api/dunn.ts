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
  SegmentRow,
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
  salesChannels: { channel: string; value: number; color: string }[];
}

interface DunnQuartilesResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  quartiles: { quartile: string; auv: number; delta: number }[];
}

interface DunnSegmentsResponse {
  brand: "dunn_brothers";
  asOf: string;
  range: string;
  segments: SegmentRow[];
}

function qs(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "";
  return (
    "?" +
    entries.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&")
  );
}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(withBase(url), { credentials: "include" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${url} → ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

export async function fetchDunnKpis(opts: {
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnKpisResponse> {
  return get<DunnKpisResponse>(
    `/api/dunn/kpis${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
  );
}

export async function fetchDunnDailyTrend(opts: {
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnDailyTrendResponse> {
  return get<DunnDailyTrendResponse>(
    `/api/dunn/daily-trend${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
  );
}

export async function fetchDunnTimeHorizons(opts: {
  asOf: string;
  storeIds?: number[];
}): Promise<DunnTimeHorizonsResponse> {
  return get<DunnTimeHorizonsResponse>(
    `/api/dunn/time-horizons${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(",") })}`,
  );
}

export async function fetchDunnLeaderboard(opts: {
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnLeaderboardResponse> {
  return get<DunnLeaderboardResponse>(
    `/api/dunn/leaderboard${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
  );
}

export async function fetchDunnSalesChannels(opts: {
  asOf: string;
  storeIds?: number[];
}): Promise<DunnSalesChannelsResponse> {
  return get<DunnSalesChannelsResponse>(
    `/api/dunn/sales-channels${qs({ asOf: opts.asOf, storeIds: opts.storeIds?.join(",") })}`,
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
  asOf: string;
  range?: string;
  storeIds?: number[];
}): Promise<DunnSegmentsResponse> {
  return get<DunnSegmentsResponse>(
    `/api/dunn/segments${qs({ asOf: opts.asOf, range: opts.range, storeIds: opts.storeIds?.join(",") })}`,
  );
}
