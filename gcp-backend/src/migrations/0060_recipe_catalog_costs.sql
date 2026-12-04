BEGIN;

-- Dated estimates are immutable snapshots, independent of recipe definitions.
CREATE TABLE IF NOT EXISTS recipe_catalog.cost_runs (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  definition_import_id uuid NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  calculation_version text NOT NULL CHECK (btrim(calculation_version) <> ''),
  purchase_start date,
  purchase_end date,
  source_files jsonb NOT NULL CHECK (jsonb_typeof(source_files) = 'array'),
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, content_sha256),
  FOREIGN KEY (brand_key, definition_import_id) REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT,
  CHECK ((purchase_start IS NULL AND purchase_end IS NULL) OR
    (purchase_start IS NOT NULL AND purchase_end IS NOT NULL AND purchase_start <= purchase_end))
);

CREATE TABLE IF NOT EXISTS recipe_catalog.recipe_costs (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  run_id uuid NOT NULL,
  recipe_id uuid NOT NULL,
  location_id text NOT NULL CHECK (btrim(location_id) <> ''),
  location_name text NOT NULL CHECK (btrim(location_name) <> ''),
  status text NOT NULL CHECK (status IN ('supported', 'draft', 'incomplete')),
  basis text NOT NULL CHECK (basis IN ('menu_definition', 'prep_batch')),
  currency text NOT NULL CHECK (currency = 'USD'),
  total_cost numeric(20,6) CHECK (total_cost >= 0),
  known_subtotal numeric(20,6) CHECK (known_subtotal >= 0),
  purchase_start date,
  purchase_end date,
  assumptions jsonb NOT NULL CHECK (jsonb_typeof(assumptions) = 'array'),
  issues jsonb NOT NULL CHECK (jsonb_typeof(issues) = 'array'),
  operations_approval text NOT NULL CHECK (operations_approval = 'Pending'),
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, run_id, recipe_id, location_id),
  FOREIGN KEY (brand_key, run_id) REFERENCES recipe_catalog.cost_runs (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, recipe_id) REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  CHECK ((status = 'incomplete' AND total_cost IS NULL) OR (status <> 'incomplete' AND total_cost IS NOT NULL)),
  CHECK ((purchase_start IS NULL AND purchase_end IS NULL) OR
    (purchase_start IS NOT NULL AND purchase_end IS NOT NULL AND purchase_start <= purchase_end))
);

CREATE INDEX IF NOT EXISTS recipe_catalog_recipe_costs_location_idx
  ON recipe_catalog.recipe_costs (brand_key, run_id, location_id, recipe_id);

CREATE TABLE IF NOT EXISTS recipe_catalog.recipe_cost_lines (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  recipe_cost_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  source_position integer,
  component_id uuid,
  ingredient_id uuid,
  component_recipe_id uuid,
  product_id uuid,
  description text NOT NULL CHECK (btrim(description) <> ''),
  quantity numeric,
  unit text,
  unit_cost numeric CHECK (unit_cost >= 0),
  cost numeric(20,6) CHECK (cost >= 0),
  known_subtotal numeric(20,6) CHECK (known_subtotal >= 0),
  status text NOT NULL CHECK (status IN ('supported', 'draft', 'missing')),
  supplier text,
  product_skus jsonb NOT NULL CHECK (jsonb_typeof(product_skus) = 'array'),
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  UNIQUE (brand_key, recipe_cost_id, position),
  FOREIGN KEY (brand_key, recipe_cost_id) REFERENCES recipe_catalog.recipe_costs (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, component_id) REFERENCES recipe_catalog.recipe_components (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, ingredient_id) REFERENCES recipe_catalog.ingredients (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, component_recipe_id) REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, product_id) REFERENCES recipe_catalog.products (brand_key, id) ON DELETE RESTRICT,
  CHECK (ingredient_id IS NULL OR component_recipe_id IS NULL),
  CHECK ((status = 'missing' AND cost IS NULL) OR (status <> 'missing' AND cost IS NOT NULL))
);

COMMENT ON COLUMN recipe_catalog.recipe_costs.location_id IS
  'Verbatim purchasing location ID; not assumed to identify a public.stores row.';
COMMENT ON COLUMN recipe_catalog.recipe_costs.known_subtotal IS
  'Sum of known input costs; NULL means none are known. Never a replacement for an incomplete total.';
COMMENT ON COLUMN recipe_catalog.recipe_costs.operations_approval IS
  'Accepted local inferences remain estimates pending Operations review.';
COMMENT ON COLUMN recipe_catalog.recipe_cost_lines.component_id IS
  'Nullable because an expanded prep input need not be a direct component of the root recipe.';

COMMIT;
