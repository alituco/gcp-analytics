import { pool } from "../config/db";
import type { ItemSalesCatalogItem } from "../services/dunn/itemSales/types";
import { ItemCatalogUnavailableError } from "../services/itemCatalog/errors";

export type ItemCatalogBrand = "dunn_brothers" | "rusty_taco";
export type ItemCatalogSearchResult = {
  items: ItemSalesCatalogItem[];
  availableThrough: string | null;
  truncated: boolean;
};

type MatchRow = {
  pos_item_id: string;
  exact_name: string;
  first_seen: string;
  last_seen: string;
  store_count: number;
};
type SearchRow = {
  ready: boolean;
  available_through: string | null;
  items: MatchRow[];
};

function substringPattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** One statement gives publication metadata and rows the same MVCC snapshot. */
export async function searchPublishedItemCatalog(input: {
  brandKey: ItemCatalogBrand;
  storeIds: number[];
  search?: string;
  ids?: string[];
}): Promise<ItemCatalogSearchResult> {
  const term = input.search?.trim().toLowerCase() ?? "";
  const ids = [...new Set(input.ids ?? [])];
  let rows: SearchRow[];
  try {
    ({ rows } = await pool.query<SearchRow>(
      `WITH authorized_stores AS (
         SELECT id, ltrim(store_key, '0') AS store_number FROM public.stores
         WHERE brand_key = $1
           AND ltrim(store_key, '0') = ANY($2::text[])
       ), publication AS (
         SELECT window_end::text AS available_through,
           last_success_at IS NOT NULL AND window_start IS NOT NULL
             AND window_end IS NOT NULL AS ready
         FROM serving.item_catalog_sync_state WHERE brand_key = $1
       ), matches AS (
         SELECT c.pos_item_id, c.exact_name,
           MIN(c.first_seen)::text AS first_seen,
           MAX(c.last_seen)::text AS last_seen,
           COUNT(DISTINCT a.store_number)::integer AS store_count
         FROM serving.item_catalog c
         JOIN authorized_stores a ON a.id = c.store_id
         WHERE c.brand_key = $1 AND c.observed_days > 0
           AND (
             ($3::text = '' AND cardinality($4::text[]) = 0)
             OR c.pos_item_id = ANY($4::text[])
             OR ($3::text <> '' AND (
               lower(c.exact_name COLLATE "default") LIKE $5 ESCAPE '\\'
               OR lower(c.pos_item_id COLLATE "default") LIKE $5 ESCAPE '\\'
             ))
           )
         GROUP BY c.pos_item_id, c.exact_name
         ORDER BY last_seen DESC, lower(c.exact_name COLLATE "default"), c.exact_name, c.pos_item_id
         LIMIT 201
       )
       SELECT COALESCE((SELECT ready FROM publication), false) AS ready,
         CASE WHEN EXISTS (
           SELECT 1 FROM serving.item_catalog c
           JOIN authorized_stores a ON a.id = c.store_id
           WHERE c.brand_key = $1 AND c.observed_days > 0
         ) THEN (SELECT available_through FROM publication) ELSE NULL END AS available_through,
         COALESCE((SELECT jsonb_agg(matches ORDER BY last_seen DESC,
           lower(exact_name COLLATE "default"), exact_name, pos_item_id) FROM matches), '[]'::jsonb) AS items`,
      [
        input.brandKey,
        input.storeIds.map(String),
        term,
        ids,
        substringPattern(term),
      ],
    ));
  } catch (error) {
    if (
      ["42P01", "3F000"].includes(String((error as { code?: string })?.code))
    ) {
      throw new ItemCatalogUnavailableError();
    }
    throw error;
  }
  const result = rows[0];
  if (!result?.ready) throw new ItemCatalogUnavailableError();
  return {
    items: result.items.slice(0, 200).map((item) => ({
      itemId: item.pos_item_id,
      itemName: item.exact_name,
      buttonNames: [item.exact_name],
      firstSeen: item.first_seen,
      lastSeen: item.last_seen,
      storeCount: item.store_count,
    })),
    availableThrough: result.available_through,
    truncated: result.items.length > 200,
  };
}
