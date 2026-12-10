import { loadFacts, hourlyDashboard } from "../../mooyahSales/sharedSales";
import { apiGet } from "@/src/lib/api/client";
import { fetchStores as fetchBrandStores } from "@/src/lib/api/stores";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";
import type { DashboardResponse, HourlyPeriod, HourlyStore } from "./types";

export async function fetchStores(
  brand: AnalyticsBrand,
): Promise<HourlyStore[]> {
  if (brand === "mooyah") {
    const { stores } = await loadFacts("hourly", 1);
    return [
      { id: "ALL", name: "All Stores" },
      ...stores.map((s) => ({
        id: s.storeKey,
        name: s.name + " (#" + s.storeKey + ")",
      })),
    ];
  }
  const stores = await fetchBrandStores(brand, {
    accessModule: "hourly-sales",
    rustyPlumChecklistOnly: brand === "rusty_taco",
  });
  const list: HourlyStore[] = stores
    .map((store) => {
      const id = Number.parseInt(store.store_key, 10);
      if (!Number.isFinite(id) || id <= 0) return null;
      return {
        id: String(id),
        name: `${store.display_name} (#${id})`,
      };
    })
    .filter((store): store is HourlyStore => store !== null)
    .sort((left, right) => Number(left.id) - Number(right.id));

  const hasAll = list.some((x) => x.id === "ALL");
  return hasAll ? list : [{ id: "ALL", name: "All Stores" }, ...list];
}

export async function fetchDashboard(params: {
  brand: AnalyticsBrand;
  store: string;
  period: HourlyPeriod;
  asOf: string;
  weekday: string;
}): Promise<DashboardResponse> {
  const qs = new URLSearchParams({
    store: params.store,
    period: params.period,
    asOf: params.asOf,
  });

  if (params.weekday !== "ALL") qs.set("weekday", params.weekday);
  if (params.brand === "mooyah") {
    return hourlyDashboard(
      params.store,
      params.period,
      params.asOf,
      params.weekday,
    );
  }
  const path = params.brand === "dunn_brothers" ? "dunn" : "rusty";
  return apiGet<DashboardResponse>(
    `/api/${path}/hourly-sales?${qs.toString()}`,
  );
}
