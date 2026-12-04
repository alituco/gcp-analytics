BEGIN;

-- Supplier identities for ingredient drill-down. Purchasing prices and cost
-- estimates are deliberately outside this catalog extension.
CREATE TABLE IF NOT EXISTS recipe_catalog.products (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  supplier text NOT NULL CHECK (btrim(supplier) <> ''),
  sku text NOT NULL CHECK (btrim(sku) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  pack text,
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, supplier, sku)
);

CREATE TABLE IF NOT EXISTS recipe_catalog.ingredient_products (
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  ingredient_id uuid NOT NULL,
  product_id uuid NOT NULL,
  mapping_status text NOT NULL CHECK (mapping_status IN ('accepted', 'source_match', 'needs_review')),
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, ingredient_id, product_id),
  FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES recipe_catalog.ingredients (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, product_id)
    REFERENCES recipe_catalog.products (brand_key, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS recipe_catalog_ingredient_products_product_idx
  ON recipe_catalog.ingredient_products (brand_key, product_id, ingredient_id);

COMMENT ON COLUMN recipe_catalog.products.sku IS
  'Verbatim supplier identifier; text preserves leading zeroes.';
COMMENT ON COLUMN recipe_catalog.ingredient_products.mapping_status IS
  'Identity review status only; accepted does not imply Operations approval of a recipe cost.';

COMMIT;
