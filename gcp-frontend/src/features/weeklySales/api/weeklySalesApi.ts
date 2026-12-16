import { mooyahWeeklyVisuals, weeklyData } from "../../mooyahSales/sharedSales";
import { apiGet } from "@/src/lib/api/client";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";

export interface WeeklyPoint {
  week: string;
  weekLabel: string;
  sales: number;
  grossSales: number;
  tax: number | null;
  traffic: number;
  salesGrowthPercent: number;
}

export interface WeeklyStore {
  reported?: boolean;
  storeId: string;
  storeName: string;
  type: "corporate" | "franchise";
  franchisee_name?: string | null;
  plumFranchisees?: string[];
  region: string;
  salesBand: string;
  geography: string;
  state: string;
  city: string;
  latitude: number;
  longitude: number;
  weeklySales: number;
  lastYearWeeklySales?: number;
  lastYearWeeklyTraffic?: number;
  yesterdaySales?: number;
  salesChangePercent: number;
  weeklyTraffic: number;
  yesterdayTraffic?: number;
  trafficChangePercent: number;
  isComp: boolean;
  tags: string[];
  weeklyHistory: WeeklyPoint[];
}

export interface WeeklyChannelDatum {
  revCenterId: string;
  channel?: string;
  netSales: number;
  checkCount: number;
  pct: number;
}

type WeeklySummaryResponse = {
  brand: string;
  asOf: string;
  weeks: number;
  weeklyData: WeeklyPoint[];
};

type WeeklyStoresResponse = {
  brand: string;
  weekStart: string;
  weekEnd: string;
  stores: WeeklyStore[];
};

type WeeklyChannelMixResponse = {
  brand: string;
  asOf: string;
  weeks: number;
  start: string;
  channels: WeeklyChannelDatum[];
  missingStoreDays?: number;
};

export type StoreWeeklyHistoryResponse = {
  brand: string;
  asOf: string;
  weeks: number;
  store: WeeklyStore;
};

function queryString(params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

function brandPath(brand: AnalyticsBrand): "rusty" | "dunn" {
  if (brand === "dunn_brothers") return "dunn";
  if (brand === "rusty_taco") return "rusty";
  throw new Error("MOOYAH weekly sales use the MOOYAH reporting endpoint.");
}

export function fetchWeeklySummary(
  brand: AnalyticsBrand,
  weeks = 12,
  asOf?: string,
  storeIds?: number[],
  signal?: AbortSignal,
): Promise<WeeklySummaryResponse> {
  if (brand === "mooyah") return weeklyData(weeks, asOf, storeIds, signal);
  return apiGet<WeeklySummaryResponse>(
    `/api/${brandPath(brand)}/weekly-summary${queryString({
      weeks,
      asOf,
      storeIds: storeIds?.join(","),
    })}`,
    { signal },
  );
}

export function fetchWeeklyStores(
  brand: AnalyticsBrand,
  asOf?: string,
  storeIds?: number[],
  signal?: AbortSignal,
): Promise<WeeklyStoresResponse> {
  if (brand === "mooyah") return weeklyData(12, asOf, storeIds, signal);
  return apiGet<WeeklyStoresResponse>(
    `/api/${brandPath(brand)}/weekly-stores${queryString({
      asOf,
      storeIds: storeIds?.join(","),
    })}`,
    { signal },
  );
}

export function fetchWeeklyChannelMix(
  brand: AnalyticsBrand,
  weeks = 12,
  asOf?: string,
  storeIds?: number[],
  signal?: AbortSignal,
): Promise<WeeklyChannelMixResponse> {
  if (brand === "mooyah")
    return mooyahWeeklyVisuals(weeks, asOf, storeIds, signal).then(
      (result) => result.channelMix,
    );
  return apiGet<WeeklyChannelMixResponse>(
    `/api/${brandPath(brand)}/weekly-channel-mix${queryString({
      weeks,
      asOf,
      storeIds: storeIds?.join(","),
    })}`,
    { signal },
  );
}

export async function fetchWeeklyVisuals(
  brand: AnalyticsBrand,
  weeks: number,
  asOf: string,
  storeIds: number[],
  signal: AbortSignal,
): Promise<{
  summary: WeeklySummaryResponse;
  channelMix: WeeklyChannelMixResponse;
}> {
  if (brand === "mooyah")
    return mooyahWeeklyVisuals(weeks, asOf, storeIds, signal);
  const [summary, channelMix] = await Promise.all([
    fetchWeeklySummary(brand, weeks, asOf, storeIds, signal),
    fetchWeeklyChannelMix(brand, weeks, asOf, storeIds, signal),
  ]);
  return { summary, channelMix };
}

export function fetchStoreWeeklyHistory(
  brand: AnalyticsBrand,
  storeId: string,
  weeks = 12,
  asOf?: string,
): Promise<StoreWeeklyHistoryResponse> {
  if (brand === "mooyah")
    return weeklyData(weeks, asOf, [Number(storeId)]).then((result) => {
      const store = result.stores[0];
      if (!store) throw Error("Store unavailable");
      return { brand, asOf: result.asOf, weeks, store };
    });
  return apiGet<StoreWeeklyHistoryResponse>(
    `/api/${brandPath(brand)}/store-weekly-history${queryString({
      storeId,
      weeks,
      asOf,
    })}`,
  );
}
