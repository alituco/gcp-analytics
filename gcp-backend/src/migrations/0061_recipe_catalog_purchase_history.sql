BEGIN;

CREATE TABLE IF NOT EXISTS recipe_catalog.purchase_imports (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_file text NOT NULL,
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  catalog_sha256 text NOT NULL CHECK (catalog_sha256 ~ '^[0-9a-f]{64}$'),
  parser_version text NOT NULL,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  source_start date NOT NULL,
  source_end date NOT NULL,
  row_count integer NOT NULL CHECK (row_count > 0),
  counts jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object'),
  status text NOT NULL CHECK (status IN ('active', 'superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, source_sha256, catalog_sha256, parser_version, year),
  CHECK (source_start <= source_end)
);
CREATE UNIQUE INDEX IF NOT EXISTS recipe_catalog_purchase_import_active_idx
  ON recipe_catalog.purchase_imports (brand_key, year) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS recipe_catalog.purchase_observations (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  import_id uuid NOT NULL,
  source_row integer NOT NULL CHECK (source_row > 0),
  purchase_date date NOT NULL,
  product_id uuid,
  supplier text,
  dc text NOT NULL,
  sku text NOT NULL,
  store_id text NOT NULL,
  pack text,
  pack_key text,
  order_uom text NOT NULL,
  spend numeric,
  cases numeric,
  reported_case_price numeric,
  status text NOT NULL CHECK (status IN (
    'eligible', 'unmatched_product', 'invalid_amount', 'credit',
    'zero_quantity', 'zero_spend', 'pack_mismatch', 'pack_unverified',
    'unsupported_billing_unit', 'price_not_reconciled', 'identity_conflict'
  )),
  raw_data jsonb NOT NULL CHECK (jsonb_typeof(raw_data) = 'object'),
  UNIQUE (brand_key, import_id, source_row),
  FOREIGN KEY (brand_key, import_id) REFERENCES recipe_catalog.purchase_imports (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, product_id) REFERENCES recipe_catalog.products (brand_key, id) ON DELETE RESTRICT,
  CHECK (status <> 'eligible' OR (
    product_id IS NOT NULL AND spend IS NOT NULL AND cases IS NOT NULL
    AND spend > 0 AND cases > 0 AND pack_key IS NOT NULL AND order_uom = 'CS'
  ))
);
CREATE INDEX IF NOT EXISTS recipe_catalog_purchase_observations_product_idx
  ON recipe_catalog.purchase_observations (brand_key, product_id, import_id, status, purchase_date);

COMMENT ON TABLE recipe_catalog.purchase_observations IS
  'Product Analysis transaction-day aggregates, not invoices. Preserve source rows including credits and zero quantities. No invoice IDs are inferred.';
COMMENT ON COLUMN recipe_catalog.purchase_observations.cases IS
  'Source Total Cases. Only CS billing rows are eligible for case-price charts; EA rows are retained but excluded because normalization is not established.';
COMMENT ON COLUMN recipe_catalog.purchase_observations.pack_key IS
  'Exact normalized quantity / pack size / unit. Unlike physical units are never converted or pooled.';

COMMIT;
