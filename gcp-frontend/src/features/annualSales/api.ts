import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

async function get<T>(url: string): Promise<T> {
  const res = await accessFetch(withBase(url), { credentials: "include" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${url} → ${res.status}: ${text || res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export interface AnnualMonthPoint {
  month: string; // YYYY-MM-DD (first of month)
  monthLabel: string; // "Jan", "Feb", ...
  netSales: number;
  transCount: number;
  lyNetSales: number;
  yoyPct: number;
}

export interface AnnualStoreRanking {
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

export interface AnnualKpis {
  netSales: number;
  transCount: number;
  auv: number;
  avgCheck: number;
  netSalesYoyPct: number;
  transCountYoyPct: number;
  storeCount: number;
}

export interface AnnualDashboardResponse {
  brand: string;
  year: number;
  yearLY: number;
  kpis: AnnualKpis;
  monthlyTrend: AnnualMonthPoint[];
  storeRankings: AnnualStoreRanking[];
}

export async function fetchAnnualDashboard(
  year?: number,
): Promise<AnnualDashboardResponse> {
  const q = year ? `?year=${year}` : "";
  return get<AnnualDashboardResponse>(`/api/rusty/annual${q}`);
}
