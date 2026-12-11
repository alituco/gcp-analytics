import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "./client";

export type Store = {
  id: number;
  store_key: string;
  brand_key: string;
  display_name: string;
  owner_franchisee_id: number | null;
  franchisee_name?: string | null;
  plum_franchisees?: { id: string; name: string }[];
  is_active: boolean;
  comp?: boolean;
  tags?: string[];
};

export type FetchStoresOptions = {
  rustyPlumChecklistOnly?: boolean;
  /** The report whose permissions must determine this store picker. */
  accessModule?: string;
  signal?: AbortSignal;
};

function buildBrandQuery(
  brandKeys: string | string[],
  options: FetchStoresOptions = {},
) {
  const keys = Array.isArray(brandKeys) ? brandKeys : [brandKeys];
  const csv = keys
    .map((k) => k.trim())
    .filter(Boolean)
    .join(",");
  const params = new URLSearchParams({ brand: csv });
  if (options.accessModule) params.set("accessModule", options.accessModule);
  if (options.rustyPlumChecklistOnly) {
    params.set("rustyPlumChecklistOnly", "true");
  }
  return params.toString();
}

/**
 * Fetch stores accessible to the user for one or more brands.
 */
export async function fetchStores(
  brandKeys: string | string[],
  options: FetchStoresOptions = {},
): Promise<Store[]> {
  const url = withBase(`/api/stores?${buildBrandQuery(brandKeys, options)}`);

  const res = await accessFetch(url, {
    credentials: "include",
    signal: options.signal,
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch stores: ${res.statusText}`);
  }

  const data = await res.json();
  return data.stores || [];
}
