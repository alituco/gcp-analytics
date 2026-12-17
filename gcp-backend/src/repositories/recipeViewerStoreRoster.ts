import { pool } from "../config/db";
import { listMooyahPlumReportStores } from "./stores.repo";

type Store = { storeKey: string; storeName: string };

export async function loadViewerStoreRoster(
  brandKey: string,
  db: Pick<typeof pool, "query"> = pool,
) {
  if (brandKey !== "mooyah") return null;
  const [roster, mapping] = await Promise.all([
    listMooyahPlumReportStores(db),
    db.query<{ invoice_store_id: string; plum_store_key: string }>(
      "SELECT invoice_store_id,plum_store_key FROM recipe_catalog.purchase_store_aliases WHERE brand_key=$1",
      [brandKey],
    ),
  ]);
  const stores = roster
    .filter((store) => store.included)
    .map(({ storeKey, displayName }) => ({ storeKey, storeName: displayName }));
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
      name: `${storeName} (${storeKey})`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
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
