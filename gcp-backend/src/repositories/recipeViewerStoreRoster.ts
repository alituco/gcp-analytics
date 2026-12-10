import { pool } from "../config/db";

type Store = { storeKey: string; storeName: string };

export async function loadViewerStoreRoster(brandKey: string) {
  if (brandKey !== "mooyah") return null;
  const [roster, mapping] = await Promise.all([
    pool.query<{ stores: Store[] }>(
      "SELECT stores FROM public.plum_discovered_store_rosters WHERE brand_key=$1",
      [brandKey],
    ),
    pool.query<{ invoice_store_id: string; plum_store_key: string }>(
      "SELECT invoice_store_id,plum_store_key FROM recipe_catalog.purchase_store_aliases WHERE brand_key=$1",
      [brandKey],
    ),
  ]);
  const stores = roster.rows[0]?.stores ?? [];
  const aliases = new Map(
    mapping.rows.map((row) => [row.invoice_store_id, row.plum_store_key]),
  );
  return viewerStoreRoster(stores, aliases);
}

export function viewerStoreRoster(
  stores: Store[],
  aliases: Map<string, string>,
) {
  const keys = new Set(stores.map((s) => s.storeKey));
  const costLocations = stores
    .map(({ storeKey, storeName }) => ({
      locationId: storeKey,
      name:
        storeKey === storeName
          ? `Store ${storeKey}`
          : `${storeKey} · ${storeName}`,
    }))
    .sort((a, b) =>
      a.locationId.localeCompare(b.locationId, undefined, { numeric: true }),
    );
  function resolve(id?: string | null) {
    if (!id) return null;
    const key = aliases.get(id) ?? id.split(":", 1)[0].replace(/^0+(?=\d)/, "");
    return keys.has(key) ? key : null;
  }
  function purchases<T extends { store_id: string }>(rows: T[]) {
    return rows.flatMap((row) => {
      const key = resolve(row.store_id);
      return key ? [{ ...row, store_id: key }] : [];
    });
  }
  return { costLocations, resolve, purchases };
}
