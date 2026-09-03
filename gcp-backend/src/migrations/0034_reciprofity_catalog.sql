BEGIN;

CREATE SCHEMA IF NOT EXISTS reciprofity;

CREATE TABLE IF NOT EXISTS reciprofity.import_runs (
  brand_key text NOT NULL
    REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_snapshot_id text NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  export_schema_version integer NOT NULL,
  catalog_schema_version integer NOT NULL,
  catalog_sha256 text NOT NULL,
  manifest_sha256 text NOT NULL,
  manifest jsonb NOT NULL,
  status text NOT NULL DEFAULT 'loading',
  source_generated_at timestamptz,
  source_completed_at timestamptz NOT NULL,
  history_completed_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_text text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, source_snapshot_id),
  CONSTRAINT reciprofity_import_runs_manifest_uq
    UNIQUE (brand_key, manifest_sha256),
  CONSTRAINT reciprofity_import_runs_export_version_chk
    CHECK (export_schema_version >= 1 AND catalog_schema_version >= 1),
  CONSTRAINT reciprofity_import_runs_catalog_sha_chk
    CHECK (catalog_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_import_runs_manifest_sha_chk
    CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_import_runs_manifest_object_chk
    CHECK (jsonb_typeof(manifest) = 'object'),
  CONSTRAINT reciprofity_import_runs_status_chk
    CHECK (status IN ('loading', 'validated', 'active', 'failed', 'superseded')),
  CONSTRAINT reciprofity_import_runs_finished_chk
    CHECK (
      (status = 'loading' AND finished_at IS NULL)
      OR (status <> 'loading' AND finished_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS reciprofity_import_runs_one_active_idx
  ON reciprofity.import_runs (brand_key)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS reciprofity.recipes (
  brand_key text NOT NULL,
  recipe_id bigint NOT NULL,
  name text NOT NULL,
  recipe_type text,
  category text,
  categories text[] NOT NULL DEFAULT '{}'::text[],
  group_name text,
  primary_category_id bigint,
  primary_category_name text,
  allergens_raw text,
  source_created_date date,
  source_updated_date date,
  source_relayed_date date,
  sells_for_amount numeric,
  yield_cost_amount numeric,
  portion_cost_amount numeric,
  margin_fraction numeric,
  plu_code_id bigint,
  plu_code text,
  scale_code text,
  primary_location jsonb,
  locked boolean NOT NULL,
  tied_to_active_production_order boolean NOT NULL,
  tied_to_any_production_order boolean NOT NULL,
  tied_to_in_production_production_order boolean NOT NULL,
  description text,
  notes text,
  method text,
  label_servings_raw text,
  label_per_container_raw text,
  label_serving_size_raw text,
  label_serving_weight_raw text,
  label_added_sugar_per_serving_raw text,
  no_unit_conversion_count integer NOT NULL,
  too_many_units_count integer NOT NULL,
  pricing_history_available boolean NOT NULL,
  source_list_row_sha256 text NOT NULL,
  source_record_sha256 text NOT NULL,
  source_show_path text NOT NULL,
  source_edit_path text NOT NULL,
  source_history_path text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  source_snapshot_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  PRIMARY KEY (brand_key, recipe_id),
  CONSTRAINT reciprofity_recipes_snapshot_fkey
    FOREIGN KEY (brand_key, source_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipes_name_chk CHECK (btrim(name) <> ''),
  CONSTRAINT reciprofity_recipes_source_hash_chk
    CHECK (source_list_row_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_recipes_record_hash_chk
    CHECK (source_record_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_recipes_issue_counts_chk
    CHECK (no_unit_conversion_count >= 0 AND too_many_units_count >= 0)
);

CREATE INDEX IF NOT EXISTS reciprofity_recipes_active_name_idx
  ON reciprofity.recipes (brand_key, lower(name), recipe_id)
  WHERE retired_at IS NULL;

CREATE INDEX IF NOT EXISTS reciprofity_recipes_active_type_idx
  ON reciprofity.recipes (brand_key, recipe_type, recipe_id)
  WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS reciprofity.ingredients (
  brand_key text NOT NULL,
  ingredient_id bigint NOT NULL,
  name text NOT NULL,
  category text,
  categories text[] NOT NULL DEFAULT '{}'::text[],
  group_id bigint,
  group_name text,
  primary_category_id bigint,
  primary_category_name text,
  allergen_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
  allergens_raw text,
  source_created_date date,
  source_updated_date date,
  current_cost_amount numeric,
  unit_cost_amount numeric,
  unit_cost_unit text,
  unit_cost_raw text,
  selling_unit text,
  vendor_name text,
  item_code text,
  plu_code text,
  primary_product_id bigint,
  primary_location jsonb,
  contains_transactions boolean NOT NULL,
  added_sugar boolean NOT NULL,
  sub_ingredients text,
  pricing_history_available boolean NOT NULL,
  source_list_row_sha256 text NOT NULL,
  source_record_sha256 text NOT NULL,
  source_show_path text NOT NULL,
  source_edit_path text NOT NULL,
  source_history_path text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  source_snapshot_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  PRIMARY KEY (brand_key, ingredient_id),
  CONSTRAINT reciprofity_ingredients_snapshot_fkey
    FOREIGN KEY (brand_key, source_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_ingredients_name_chk CHECK (btrim(name) <> ''),
  CONSTRAINT reciprofity_ingredients_source_hash_chk
    CHECK (source_list_row_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_ingredients_record_hash_chk
    CHECK (source_record_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS reciprofity_ingredients_active_name_idx
  ON reciprofity.ingredients (brand_key, lower(name), ingredient_id)
  WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS reciprofity.products (
  brand_key text NOT NULL,
  product_id bigint NOT NULL,
  ingredient_id bigint NOT NULL,
  name text,
  source_name_raw text,
  vendor_id bigint,
  vendor_name text,
  item_code text,
  used_in_recipe boolean NOT NULL,
  preferred boolean NOT NULL,
  broken_case boolean NOT NULL,
  units_per_pack numeric,
  units_per_pack_raw text,
  unit_raw text,
  unit_description text,
  pack_description text,
  as_purchased_price_amount numeric,
  as_purchased_price_raw text,
  locations jsonb NOT NULL DEFAULT '[]'::jsonb,
  location_options jsonb NOT NULL DEFAULT '[]'::jsonb,
  location_response_captured boolean NOT NULL,
  source_record_sha256 text NOT NULL,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  source_snapshot_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  PRIMARY KEY (brand_key, product_id),
  CONSTRAINT reciprofity_products_ingredient_product_uq
    UNIQUE (brand_key, ingredient_id, product_id),
  CONSTRAINT reciprofity_products_ingredient_fkey
    FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES reciprofity.ingredients (brand_key, ingredient_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_products_snapshot_fkey
    FOREIGN KEY (brand_key, source_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_products_locations_array_chk
    CHECK (jsonb_typeof(locations) = 'array'),
  CONSTRAINT reciprofity_products_location_options_array_chk
    CHECK (jsonb_typeof(location_options) = 'array'),
  CONSTRAINT reciprofity_products_record_hash_chk
    CHECK (source_record_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS reciprofity_products_active_ingredient_idx
  ON reciprofity.products (brand_key, ingredient_id, used_in_recipe DESC, product_id)
  WHERE retired_at IS NULL;

CREATE INDEX IF NOT EXISTS reciprofity_products_vendor_item_idx
  ON reciprofity.products (brand_key, vendor_id, item_code);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'reciprofity_ingredients_primary_product_fkey'
      AND conrelid = 'reciprofity.ingredients'::regclass
  ) THEN
    ALTER TABLE reciprofity.ingredients
      ADD CONSTRAINT reciprofity_ingredients_primary_product_fkey
      FOREIGN KEY (brand_key, ingredient_id, primary_product_id)
      REFERENCES reciprofity.products (brand_key, ingredient_id, product_id)
      ON DELETE RESTRICT
      DEFERRABLE INITIALLY DEFERRED;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS reciprofity.recipe_components (
  brand_key text NOT NULL,
  component_row_id text NOT NULL,
  recipe_id bigint NOT NULL,
  line_id bigint,
  source_ordinal integer NOT NULL,
  position integer NOT NULL,
  component_type text NOT NULL,
  component_recipe_id bigint,
  component_ingredient_id bigint,
  component_name text,
  source_component_name text,
  amount_raw text,
  prep text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  source_snapshot_id text NOT NULL,
  PRIMARY KEY (brand_key, component_row_id),
  CONSTRAINT reciprofity_recipe_components_recipe_fkey
    FOREIGN KEY (brand_key, recipe_id)
    REFERENCES reciprofity.recipes (brand_key, recipe_id)
    ON DELETE CASCADE,
  CONSTRAINT reciprofity_recipe_components_component_recipe_fkey
    FOREIGN KEY (brand_key, component_recipe_id)
    REFERENCES reciprofity.recipes (brand_key, recipe_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipe_components_component_ingredient_fkey
    FOREIGN KEY (brand_key, component_ingredient_id)
    REFERENCES reciprofity.ingredients (brand_key, ingredient_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipe_components_snapshot_fkey
    FOREIGN KEY (brand_key, source_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipe_components_hash_chk
    CHECK (component_row_id ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_recipe_components_ordinal_chk
    CHECK (source_ordinal >= 1),
  CONSTRAINT reciprofity_recipe_components_type_chk
    CHECK (
      (component_type = 'recipe'
        AND component_recipe_id IS NOT NULL
        AND component_ingredient_id IS NULL)
      OR
      (component_type = 'ingredient'
        AND component_recipe_id IS NULL
        AND component_ingredient_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS reciprofity_recipe_components_line_uq
  ON reciprofity.recipe_components (brand_key, recipe_id, line_id)
  WHERE line_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS reciprofity_recipe_components_recipe_idx
  ON reciprofity.recipe_components (brand_key, recipe_id, position, source_ordinal);

CREATE TABLE IF NOT EXISTS reciprofity.unit_conversions (
  brand_key text NOT NULL,
  conversion_row_id text NOT NULL,
  owner_type text NOT NULL,
  owner_id bigint NOT NULL,
  recipe_id bigint,
  ingredient_id bigint,
  equivalent_id bigint,
  source_ordinal integer NOT NULL,
  unprepped_unit_raw text,
  prepped_unit_raw text,
  yield_percent numeric,
  prep text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  source_snapshot_id text NOT NULL,
  PRIMARY KEY (brand_key, conversion_row_id),
  CONSTRAINT reciprofity_unit_conversions_recipe_fkey
    FOREIGN KEY (brand_key, recipe_id)
    REFERENCES reciprofity.recipes (brand_key, recipe_id)
    ON DELETE CASCADE,
  CONSTRAINT reciprofity_unit_conversions_ingredient_fkey
    FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES reciprofity.ingredients (brand_key, ingredient_id)
    ON DELETE CASCADE,
  CONSTRAINT reciprofity_unit_conversions_snapshot_fkey
    FOREIGN KEY (brand_key, source_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_unit_conversions_hash_chk
    CHECK (conversion_row_id ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_unit_conversions_ordinal_chk
    CHECK (source_ordinal >= 1),
  CONSTRAINT reciprofity_unit_conversions_owner_chk
    CHECK (
      (owner_type = 'recipe'
        AND recipe_id = owner_id
        AND ingredient_id IS NULL)
      OR
      (owner_type = 'ingredient'
        AND ingredient_id = owner_id
        AND recipe_id IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS reciprofity_unit_conversions_owner_idx
  ON reciprofity.unit_conversions (brand_key, owner_type, owner_id, source_ordinal);

CREATE INDEX IF NOT EXISTS reciprofity_unit_conversions_equivalent_idx
  ON reciprofity.unit_conversions (brand_key, equivalent_id)
  WHERE equivalent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS reciprofity.recipe_price_history (
  brand_key text NOT NULL,
  recipe_id bigint NOT NULL,
  history_row_id text NOT NULL,
  source_ordinal integer NOT NULL,
  effective_date date,
  date_missing boolean NOT NULL,
  description text,
  sells_for_amount numeric,
  sells_for_raw text,
  yield_cost_amount numeric,
  yield_cost_raw text,
  margin_food_cost_percent numeric,
  margin_food_cost_raw text,
  servings numeric,
  servings_raw text,
  source_date_raw text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  first_seen_snapshot_id text NOT NULL,
  last_seen_snapshot_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, recipe_id, history_row_id),
  CONSTRAINT reciprofity_recipe_price_history_recipe_fkey
    FOREIGN KEY (brand_key, recipe_id)
    REFERENCES reciprofity.recipes (brand_key, recipe_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipe_price_history_first_snapshot_fkey
    FOREIGN KEY (brand_key, first_seen_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipe_price_history_last_snapshot_fkey
    FOREIGN KEY (brand_key, last_seen_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_recipe_price_history_hash_chk
    CHECK (history_row_id ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_recipe_price_history_date_chk
    CHECK (date_missing = (effective_date IS NULL)),
  CONSTRAINT reciprofity_recipe_price_history_ordinal_chk
    CHECK (source_ordinal >= 1)
);

CREATE INDEX IF NOT EXISTS reciprofity_recipe_price_history_lookup_idx
  ON reciprofity.recipe_price_history
  (brand_key, recipe_id, effective_date DESC NULLS LAST, source_ordinal);

CREATE TABLE IF NOT EXISTS reciprofity.ingredient_price_history (
  brand_key text NOT NULL,
  ingredient_id bigint NOT NULL,
  history_row_id text NOT NULL,
  source_ordinal integer NOT NULL,
  effective_date date,
  date_missing boolean NOT NULL,
  description text,
  sells_for_amount numeric,
  sells_for_raw text,
  margin_food_cost_percent numeric,
  margin_food_cost_raw text,
  selling_unit text,
  serving_cost_amount numeric,
  serving_cost_raw text,
  source_date_raw text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  first_seen_snapshot_id text NOT NULL,
  last_seen_snapshot_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, ingredient_id, history_row_id),
  CONSTRAINT reciprofity_ingredient_price_history_ingredient_fkey
    FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES reciprofity.ingredients (brand_key, ingredient_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_ingredient_price_history_first_snapshot_fkey
    FOREIGN KEY (brand_key, first_seen_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_ingredient_price_history_last_snapshot_fkey
    FOREIGN KEY (brand_key, last_seen_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_ingredient_price_history_hash_chk
    CHECK (history_row_id ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_ingredient_price_history_date_chk
    CHECK (date_missing = (effective_date IS NULL)),
  CONSTRAINT reciprofity_ingredient_price_history_ordinal_chk
    CHECK (source_ordinal >= 1)
);

CREATE INDEX IF NOT EXISTS reciprofity_ingredient_price_history_lookup_idx
  ON reciprofity.ingredient_price_history
  (brand_key, ingredient_id, effective_date DESC NULLS LAST, source_ordinal);

CREATE TABLE IF NOT EXISTS reciprofity.product_price_history (
  brand_key text NOT NULL,
  ingredient_id bigint NOT NULL,
  product_id bigint,
  history_row_id text NOT NULL,
  product_resolution text NOT NULL,
  source_ordinal integer NOT NULL,
  effective_date date,
  date_missing boolean NOT NULL,
  description text,
  item_code text,
  product_name text,
  vendor_name text,
  as_purchased_price_amount numeric,
  as_purchased_price_unit text,
  as_purchased_price_raw text,
  unit_price_amount numeric,
  unit_price_unit text,
  unit_price_raw text,
  source_date_raw text,
  record_schema_version integer NOT NULL,
  source_run_id text NOT NULL,
  history_run_id text,
  first_seen_snapshot_id text NOT NULL,
  last_seen_snapshot_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, ingredient_id, history_row_id),
  CONSTRAINT reciprofity_product_price_history_ingredient_fkey
    FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES reciprofity.ingredients (brand_key, ingredient_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_product_price_history_product_fkey
    FOREIGN KEY (brand_key, ingredient_id, product_id)
    REFERENCES reciprofity.products (brand_key, ingredient_id, product_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_product_price_history_first_snapshot_fkey
    FOREIGN KEY (brand_key, first_seen_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_product_price_history_last_snapshot_fkey
    FOREIGN KEY (brand_key, last_seen_snapshot_id)
    REFERENCES reciprofity.import_runs (brand_key, source_snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT reciprofity_product_price_history_hash_chk
    CHECK (history_row_id ~ '^[0-9a-f]{64}$'),
  CONSTRAINT reciprofity_product_price_history_date_chk
    CHECK (date_missing = (effective_date IS NULL)),
  CONSTRAINT reciprofity_product_price_history_ordinal_chk
    CHECK (source_ordinal >= 1),
  CONSTRAINT reciprofity_product_price_history_resolution_chk
    CHECK (
      (product_resolution = 'exact' AND product_id IS NOT NULL)
      OR
      (product_resolution IN ('ambiguous', 'unmatched') AND product_id IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS reciprofity_product_price_history_ingredient_idx
  ON reciprofity.product_price_history
  (brand_key, ingredient_id, effective_date DESC NULLS LAST, source_ordinal);

CREATE INDEX IF NOT EXISTS reciprofity_product_price_history_product_idx
  ON reciprofity.product_price_history
  (brand_key, product_id, effective_date DESC NULLS LAST)
  WHERE product_id IS NOT NULL;

COMMIT;
