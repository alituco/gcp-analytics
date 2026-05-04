import { withBase } from "./client";

export type Store = {
  id: number;
  store_key: string;
  brand_key: string;
  display_name: string;
  owner_franchisee_id: number;
  franchisee_name?: string | null;
  is_active: boolean;
  comp?: boolean;
  tags?: string[];
};

function buildBrandQuery(brandKeys: string | string[]) {
  const keys = Array.isArray(brandKeys) ? brandKeys : [brandKeys];
  const csv = keys
    .map((k) => k.trim())
    .filter(Boolean)
    .join(",");
  return `brand=${encodeURIComponent(csv)}`;
}

/**
 * Fetch stores accessible to the user for one or more brands.
 */
export async function fetchStores(
  brandKeys: string | string[],
): Promise<Store[]> {
  const url = withBase(`/api/stores?${buildBrandQuery(brandKeys)}`);

  const res = await fetch(url, {
    credentials: "include",
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch stores: ${res.statusText}`);
  }

  const data = await res.json();
  return data.stores || [];
}
