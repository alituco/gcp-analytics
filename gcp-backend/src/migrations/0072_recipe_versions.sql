BEGIN;

-- Full definitions preserve both the prior recipe and future scheduled edits.
CREATE TABLE IF NOT EXISTS recipe_catalog.recipe_versions (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  brand_key text NOT NULL,
  recipe_id uuid NOT NULL,
  effective_date date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by integer REFERENCES public.users (id) ON DELETE RESTRICT,
  replaced_version_id uuid,
  is_baseline boolean NOT NULL DEFAULT false,
  name text NOT NULL CHECK (btrim(name) <> ''),
  kind text NOT NULL CHECK (kind IN ('menu','prep','recipe')),
  batch_yield_oz numeric CHECK (batch_yield_oz IS NULL OR (batch_yield_oz > 0 AND kind = 'prep')),
  request_id uuid,
  request_hash text,
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, recipe_id, id),
  UNIQUE (recorded_by, request_id),
  CHECK (is_baseline = (effective_date = '-infinity'::date)),
  CHECK (is_baseline = (recorded_by IS NULL)),
  CHECK ((request_id IS NULL) = (request_hash IS NULL)),
  FOREIGN KEY (brand_key, recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, recipe_id, replaced_version_id)
    REFERENCES recipe_catalog.recipe_versions (brand_key, recipe_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS recipe_versions_baseline
  ON recipe_catalog.recipe_versions (brand_key, recipe_id) WHERE is_baseline;
CREATE INDEX IF NOT EXISTS recipe_versions_effective
  ON recipe_catalog.recipe_versions (brand_key, recipe_id, effective_date DESC, sequence DESC);

CREATE TABLE IF NOT EXISTS recipe_catalog.recipe_version_lines (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL,
  version_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  source_component_id uuid,
  ingredient_id uuid,
  sub_recipe_id uuid,
  quantity numeric,
  quantity_raw text,
  unit text,
  UNIQUE (version_id, position),
  CHECK (num_nonnulls(ingredient_id, sub_recipe_id) = 1),
  FOREIGN KEY (brand_key, version_id)
    REFERENCES recipe_catalog.recipe_versions (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, source_component_id)
    REFERENCES recipe_catalog.recipe_components (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, ingredient_id)
    REFERENCES recipe_catalog.ingredients (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, sub_recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION recipe_catalog.effective_recipe_versions(p_brand text, p_date date)
RETURNS SETOF recipe_catalog.recipe_versions LANGUAGE sql STABLE AS $$
  SELECT DISTINCT ON (v.recipe_id) v.*
    FROM recipe_catalog.recipe_versions v
    WHERE v.brand_key = p_brand AND v.effective_date <= p_date
    ORDER BY v.recipe_id, v.effective_date DESC, v.sequence DESC
$$;

CREATE OR REPLACE FUNCTION recipe_catalog.keep_recipe_version_history()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Recipe version history is append-only';
END;
$$;

CREATE OR REPLACE TRIGGER keep_recipe_versions BEFORE UPDATE OR DELETE
  ON recipe_catalog.recipe_versions FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_recipe_version_history();
CREATE OR REPLACE TRIGGER keep_recipe_version_lines BEFORE UPDATE OR DELETE
  ON recipe_catalog.recipe_version_lines FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_recipe_version_history();

COMMIT;
