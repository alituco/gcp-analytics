BEGIN;

-- Source-neutral definitions. Prices, product-match approvals and estimated
-- costs intentionally remain in their source systems for this catalog release.
CREATE SCHEMA IF NOT EXISTS recipe_catalog;

CREATE TABLE IF NOT EXISTS recipe_catalog.imports (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_system text NOT NULL CHECK (btrim(source_system) <> ''),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('loading', 'active', 'superseded')),
  source_files jsonb NOT NULL CHECK (jsonb_typeof(source_files) = 'array'),
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  counts jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, source_system, content_sha256),
  CHECK ((status = 'loading') = (completed_at IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS recipe_catalog_imports_one_active_idx
  ON recipe_catalog.imports (brand_key, source_system) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS recipe_catalog.recipes (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('menu', 'prep', 'recipe')),
  name text NOT NULL CHECK (btrim(name) <> ''),
  category text,
  description text,
  source_import_id uuid NOT NULL,
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  FOREIGN KEY (brand_key, source_import_id)
    REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS recipe_catalog_recipes_name_idx
  ON recipe_catalog.recipes (brand_key, lower(name), id);

CREATE TABLE IF NOT EXISTS recipe_catalog.ingredients (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> ''),
  category text,
  base_unit text,
  source_import_id uuid NOT NULL,
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  FOREIGN KEY (brand_key, source_import_id)
    REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS recipe_catalog_ingredients_name_idx
  ON recipe_catalog.ingredients (brand_key, lower(name), id);

CREATE TABLE IF NOT EXISTS recipe_catalog.recipe_components (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  recipe_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  source_ordinal integer NOT NULL CHECK (source_ordinal >= 1),
  ingredient_id uuid,
  sub_recipe_id uuid,
  quantity numeric,
  quantity_raw text,
  unit_raw text,
  source_import_id uuid NOT NULL,
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  CHECK ((ingredient_id IS NOT NULL)::integer + (sub_recipe_id IS NOT NULL)::integer = 1),
  CHECK (sub_recipe_id IS NULL OR sub_recipe_id <> recipe_id),
  FOREIGN KEY (brand_key, recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES recipe_catalog.ingredients (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, sub_recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, source_import_id)
    REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS recipe_catalog_components_recipe_idx
  ON recipe_catalog.recipe_components (brand_key, recipe_id, position, source_ordinal)
  WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS recipe_catalog.source_mappings (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_system text NOT NULL CHECK (btrim(source_system) <> ''),
  entity_kind text NOT NULL CHECK (entity_kind IN ('recipe', 'ingredient', 'component')),
  external_id text NOT NULL CHECK (btrim(external_id) <> ''),
  recipe_id uuid,
  ingredient_id uuid,
  component_id uuid,
  last_import_id uuid NOT NULL,
  source_data jsonb NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, source_system, entity_kind, external_id),
  CHECK (
    (entity_kind = 'recipe' AND recipe_id IS NOT NULL AND ingredient_id IS NULL AND component_id IS NULL)
    OR (entity_kind = 'ingredient' AND recipe_id IS NULL AND ingredient_id IS NOT NULL AND component_id IS NULL)
    OR (entity_kind = 'component' AND recipe_id IS NULL AND ingredient_id IS NULL AND component_id IS NOT NULL)
  ),
  FOREIGN KEY (brand_key, recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES recipe_catalog.ingredients (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, component_id)
    REFERENCES recipe_catalog.recipe_components (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, last_import_id)
    REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT
);

COMMENT ON TABLE recipe_catalog.imports IS
  'Immutable source snapshots and hashes for normalized recipe definitions; no cost estimates.';
COMMENT ON COLUMN recipe_catalog.recipe_components.quantity_raw IS
  'Verbatim source quantity, or combined source amount for an unparsed Reciprofity amount.';
COMMENT ON COLUMN recipe_catalog.recipe_components.quantity IS
  'Source-provided numeric quantity only; NULL when the source has no separately defined numeric quantity.';
COMMENT ON COLUMN recipe_catalog.recipe_components.retired_at IS
  'An old component superseded inside an imported recipe; its source mapping and import snapshot remain available.';

COMMIT;
