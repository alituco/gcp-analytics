BEGIN;

-- One replaceable annual baseline plus any non-overlapping purchase uploads.
ALTER TABLE recipe_catalog.purchase_imports ADD COLUMN IF NOT EXISTS uploaded_by text;
DROP INDEX IF EXISTS recipe_catalog.recipe_catalog_purchase_import_active_idx;
CREATE UNIQUE INDEX recipe_catalog_purchase_import_active_idx
  ON recipe_catalog.purchase_imports (brand_key, year) WHERE status = 'active' AND uploaded_by IS NULL;
CREATE INDEX IF NOT EXISTS recipe_catalog_purchase_observations_date_idx
  ON recipe_catalog.purchase_observations (brand_key, purchase_date, import_id);

COMMIT;
