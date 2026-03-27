import { withBase } from "@/src/lib/api/client";
import { fetchStores } from "@/src/lib/api/stores";

import type { RustyFranchiseeScorecardResponse, StoreOption } from "./types";

function normalizedStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export async function fetchRustyStoreOptions(): Promise<StoreOption[]> {
  const stores = await fetchStores("rusty_taco");
  return stores
    .map((store) => {
      const storeIdNum = normalizedStoreIdNum(store.store_key);
      if (storeIdNum === null) return null;
      return {
        storeIdNum,
        label: `${store.display_name} (#${storeIdNum})`,
      };
    })
    .filter((store): store is StoreOption => store !== null)
    .sort((a, b) => a.storeIdNum - b.storeIdNum);
}

export async function fetchRustyFranchiseeScorecard(input: {
  asOf: string;
  storeId: number;
  period: "1W" | "4W" | "PTD" | "QTD" | "YTD";
}): Promise<RustyFranchiseeScorecardResponse> {
  const qs = new URLSearchParams({
    asOf: input.asOf,
    storeId: String(input.storeId),
    period: input.period,
  });
  const path = `/api/rusty/franchisee-scorecard?${qs.toString()}`;
  const res = await fetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} -> ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as RustyFranchiseeScorecardResponse;
}
