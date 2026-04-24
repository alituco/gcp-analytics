import { apiGet } from "@/src/lib/api/client";

export interface OloKpis {
  totalOrders: number;
  totalRevenue: number;
  avgOrderValue: number;
  deliveryPct: number;
  thirdPartyPct: number;
  optInPct: number;
}

export interface OloDailyPoint {
  date: string;
  orders: number;
  revenue: number;
  deliveryOrders: number;
  pickupOrders: number;
}

export interface OloChannelRow {
  channel: string;
  orders: number;
  revenue: number;
  pct: number;
}

export interface OloStoreRow {
  storeKey: string;
  storeName: string;
  orders: number;
  revenue: number;
  avgOrderValue: number;
  deliveryPct: number;
}

interface Params {
  days: number;
  store?: string;
  asOf?: string;
}

function qs(p: Params): string {
  const parts = [`days=${p.days}`];
  if (p.store && p.store !== "ALL")
    parts.push(`store=${encodeURIComponent(p.store)}`);
  if (p.asOf) parts.push(`asOf=${p.asOf}`);
  return parts.join("&");
}

export function fetchOloKpis(p: Params): Promise<OloKpis> {
  return apiGet<OloKpis>(`/api/rusty/olo/kpis?${qs(p)}`);
}

export function fetchOloDailyTrend(p: Params): Promise<OloDailyPoint[]> {
  return apiGet<OloDailyPoint[]>(`/api/rusty/olo/daily-trend?${qs(p)}`);
}

export function fetchOloChannelMix(p: Params): Promise<OloChannelRow[]> {
  return apiGet<OloChannelRow[]>(`/api/rusty/olo/channel-mix?${qs(p)}`);
}

export function fetchOloStores(p: Params): Promise<OloStoreRow[]> {
  return apiGet<OloStoreRow[]>(`/api/rusty/olo/stores?${qs(p)}`);
}
