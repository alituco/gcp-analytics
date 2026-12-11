import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

import type {
  RustyFranchiseeScorecardResponse,
  ScorecardPeerType,
  StoreOption,
} from "./types";

export async function fetchRustyStoreOptions(): Promise<StoreOption[]> {
  const path = "/api/rusty/franchisee-scorecard/stores";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} -> ${res.status}: ${text || res.statusText}`);
  }

  const payload = (await res.json()) as {
    stores?: Array<{ storeIdNum?: unknown; label?: unknown }>;
  };
  const rows = Array.isArray(payload.stores) ? payload.stores : [];

  return rows
    .map((row) => {
      const storeIdNum =
        typeof row.storeIdNum === "number"
          ? row.storeIdNum
          : Number.parseInt(String(row.storeIdNum ?? ""), 10);
      const label = String(row.label ?? "").trim();
      if (!Number.isFinite(storeIdNum) || storeIdNum <= 0 || !label) {
        return null;
      }
      return {
        storeIdNum: Math.trunc(storeIdNum),
        label,
      };
    })
    .filter((row): row is StoreOption => row !== null)
    .sort((a, b) => a.storeIdNum - b.storeIdNum);
}

export async function fetchRustyFranchiseeScorecard(input: {
  asOf: string;
  storeId: number;
  period: "WTD" | "PTD" | "QTD" | "YTD";
  peerType: ScorecardPeerType;
}): Promise<RustyFranchiseeScorecardResponse> {
  const qs = new URLSearchParams({
    asOf: input.asOf,
    storeId: String(input.storeId),
    period: input.period,
    peerType: input.peerType,
  });
  const path = `/api/rusty/franchisee-scorecard?${qs.toString()}`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} -> ${res.status}: ${text || res.statusText}`);
  }

  return (await res.json()) as RustyFranchiseeScorecardResponse;
}
