BEGIN;

-- Held observations can have no product ID. Scoped recipe pricing looks them up
-- by supplier SKU and store, including rows still awaiting a catalog match.
CREATE INDEX IF NOT EXISTS recipe_catalog_purchase_observations_sku_store_idx
  ON recipe_catalog.purchase_observations (brand_key, sku, store_id, import_id)
  WHERE supplier = 'Sysco' AND order_uom = 'CS' AND spend > 0 AND cases > 0
    AND status IN ('eligible', 'unmatched_product', 'pack_unverified');

-- Rank common purchases from the index. Workbook metadata is needed only for
-- rows on the latest eligible date for an ingredient, product and store.
CREATE INDEX IF NOT EXISTS recipe_catalog_purchase_observations_eligible_snapshot_idx
  ON recipe_catalog.purchase_observations (brand_key, product_id, import_id, purchase_date DESC)
  INCLUDE (id, store_id)
  WHERE status = 'eligible' AND order_uom = 'CS' AND spend > 0 AND cases > 0;

COMMIT;
