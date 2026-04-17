import { apiGet } from "@/src/lib/api/client";
import type {
  DashboardResponse,
  HourlyPeriod,
  HourlyStore,
  StoresResponse,
} from "./types";

export async function fetchStores(asOf: string): Promise<HourlyStore[]> {
  const qs = new URLSearchParams({ asOf });
  const payload = await apiGet<StoresResponse>(
    `/api/rusty/stores?${qs.toString()}`,
  );

  const list: HourlyStore[] = payload.stores.map((s) => ({
    id: String(s.storeIdNum || s.storeId),
    name: `${s.storeName} (#${s.storeIdNum || s.storeId})`,
  }));

  const hasAll = list.some((x) => x.id === "ALL");
  return hasAll ? list : [{ id: "ALL", name: "All Stores" }, ...list];
}

export async function fetchDashboard(params: {
  store: string;
  period: HourlyPeriod;
  asOf: string;
}): Promise<DashboardResponse> {
  const qs = new URLSearchParams({
    store: params.store,
    period: params.period,
    asOf: params.asOf,
  });

  return apiGet<DashboardResponse>(`/api/rusty/hourly-sales?${qs.toString()}`);
}
