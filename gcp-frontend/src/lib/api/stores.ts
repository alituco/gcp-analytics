const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(
  /\/+$/,
  "",
);
const withBase = (path: string) => (API_BASE ? `${API_BASE}${path}` : path);

export type Store = {
  id: number;
  store_key: string;
  brand_key: string;
  display_name: string;
  owner_franchisee_id: number;
  is_active: boolean;
};

/**
 * Fetch stores accessible to the user for a specific brand.
 */
export async function fetchStores(brandKey: string): Promise<Store[]> {
  const url = withBase(`/api/stores?brand=${encodeURIComponent(brandKey)}`);

  const res = await fetch(url, {
    credentials: "include",
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch stores: ${res.statusText}`);
  }

  const data = await res.json();
  return data.stores || [];
}
