import { apiGet } from "@/src/lib/api/client";
import type { DashboardResponse, DunnStore, StoresResponse } from "./types";

/**
 * NOTE: currently wired to the existing Dunn endpoints.
 * Later, make these brand-aware (e.g. `/api/brands/:brand/...`).
 */

export async function fetchStores(): Promise<DunnStore[]> {
  const payload = await apiGet<StoresResponse>("/api/dunn/stores");

  const list: DunnStore[] = payload.stores.map((s) => ({
    id: s,
    name: s === "ALL" ? "All Stores" : s,
  }));

  const hasAll = list.some((x) => x.id === "ALL");
  return hasAll ? list : [{ id: "ALL", name: "All Stores" }, ...list];
}

export async function fetchDashboard(params: {
  store: string;
  days: number;
  asOf: string;
}): Promise<DashboardResponse> {
  const qs = new URLSearchParams({
    store: params.store,
    days: String(params.days),
    asOf: params.asOf,
  });

  return apiGet<DashboardResponse>(`/api/dunn/dashboard?${qs.toString()}`);
}
