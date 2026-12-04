BEGIN;

-- A POS identity snapshot may come from dated receipts while configuration
-- access is pending. A configuration capture does not establish past identity.
CREATE TABLE IF NOT EXISTS recipe_catalog.pos_catalog_imports (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_system text NOT NULL CHECK (btrim(source_system) <> ''),
  store_id text NOT NULL CHECK (btrim(store_id) <> ''),
  source_version text NOT NULL CHECK (btrim(source_version) <> ''),
  recipe_source_system text NOT NULL CHECK (btrim(recipe_source_system) <> ''),
  inspection_status text NOT NULL CHECK (inspection_status IN ('pending_access', 'captured')),
  captured_at timestamptz,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  source_files jsonb NOT NULL CHECK (jsonb_typeof(source_files) = 'array'),
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  status text NOT NULL CHECK (status IN ('active', 'superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, source_system, store_id, source_version),
  CHECK ((inspection_status = 'captured') = (captured_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS recipe_catalog_pos_catalog_active_idx
  ON recipe_catalog.pos_catalog_imports (brand_key, source_system, store_id)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS recipe_catalog.pos_catalog_items (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  import_id uuid NOT NULL,
  pos_id text NOT NULL CHECK (btrim(pos_id) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  item_type text NOT NULL CHECK (btrim(item_type) <> ''),
  role text NOT NULL CHECK (role IN ('entree', 'combo', 'side', 'drink', 'other', 'customization')),
  size text,
  context_key text NOT NULL CHECK (btrim(context_key) <> ''),
  parent_pos_id text,
  group_id text,
  identity_hold boolean NOT NULL,
  observed_from date,
  observed_through date,
  observation_evidence jsonb NOT NULL CHECK (jsonb_typeof(observation_evidence) = 'object'),
  raw_data jsonb NOT NULL CHECK (jsonb_typeof(raw_data) = 'object'),
  UNIQUE (brand_key, id),
  UNIQUE (brand_key, import_id, pos_id, role, context_key),
  FOREIGN KEY (brand_key, import_id)
    REFERENCES recipe_catalog.pos_catalog_imports (brand_key, id) ON DELETE RESTRICT,
  CHECK ((observed_from IS NULL AND observed_through IS NULL)
    OR (observed_from IS NOT NULL AND observed_through IS NOT NULL AND observed_from <= observed_through))
);

CREATE TABLE IF NOT EXISTS recipe_catalog.pos_recipe_mappings (
  brand_key text NOT NULL,
  item_id uuid NOT NULL,
  recipe_id uuid,
  definition_import_id uuid,
  decision text NOT NULL CHECK (decision IN ('auto_exact', 'approved', 'rejected', 'unresolved')),
  method text NOT NULL CHECK (method IN ('exact_id_name_role', 'config_direct_link', 'manual_review', 'candidate')),
  scope_basis text NOT NULL CHECK (scope_basis IN ('captured_config_only', 'observed_receipts')),
  review_source_sha256 text NOT NULL CHECK (review_source_sha256 ~ '^[0-9a-f]{64}$'),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  reviewed_by integer REFERENCES public.users (id) ON DELETE RESTRICT,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL CHECK (version > 0),
  PRIMARY KEY (brand_key, item_id),
  FOREIGN KEY (brand_key, item_id)
    REFERENCES recipe_catalog.pos_catalog_items (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, definition_import_id)
    REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT,
  CHECK ((recipe_id IS NULL) = (definition_import_id IS NULL)),
  CHECK (decision NOT IN ('auto_exact', 'approved') OR recipe_id IS NOT NULL),
  CHECK (decision NOT IN ('approved', 'rejected') OR reviewed_by IS NOT NULL),
  CHECK (method <> 'manual_review' OR reviewed_by IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS recipe_catalog.pos_recipe_mapping_history (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  item_id uuid NOT NULL,
  recipe_id uuid,
  definition_import_id uuid,
  decision text NOT NULL CHECK (decision IN ('auto_exact', 'approved', 'rejected', 'unresolved')),
  method text NOT NULL CHECK (method IN ('exact_id_name_role', 'config_direct_link', 'manual_review', 'candidate')),
  scope_basis text NOT NULL CHECK (scope_basis IN ('captured_config_only', 'observed_receipts')),
  review_source_sha256 text NOT NULL CHECK (review_source_sha256 ~ '^[0-9a-f]{64}$'),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  notes text NOT NULL CHECK (char_length(notes) <= 4000),
  reviewed_by integer REFERENCES public.users (id) ON DELETE RESTRICT,
  reviewed_at timestamptz NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  UNIQUE (brand_key, item_id, version),
  FOREIGN KEY (brand_key, item_id)
    REFERENCES recipe_catalog.pos_catalog_items (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, recipe_id)
    REFERENCES recipe_catalog.recipes (brand_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, definition_import_id)
    REFERENCES recipe_catalog.imports (brand_key, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION recipe_catalog.keep_pos_mapping_history()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  RAISE EXCEPTION 'POS recipe mapping history is append-only';
END;
$function$;
DO $block$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'recipe_catalog.pos_recipe_mapping_history'::regclass
      AND tgname = 'recipe_catalog_pos_mapping_history_immutable'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER recipe_catalog_pos_mapping_history_immutable
      BEFORE UPDATE OR DELETE ON recipe_catalog.pos_recipe_mapping_history
      FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_pos_mapping_history();
  END IF;
END;
$block$;

COMMENT ON TABLE recipe_catalog.pos_catalog_imports IS
  'Store/source/version-scoped POS identity snapshots. Receipt observations and current configuration capture are separate evidence.';
COMMENT ON COLUMN recipe_catalog.pos_catalog_items.observed_from IS
  'First receipt observation in this snapshot; not proof that a current configuration or recipe definition was effective on that date.';
COMMENT ON COLUMN recipe_catalog.pos_recipe_mappings.definition_import_id IS
  'Definition version used to resolve the target. A different active recipe import makes this mapping stale until rechecked.';
COMMENT ON COLUMN recipe_catalog.pos_recipe_mappings.scope_basis IS
  'Captured configuration alone is not valid evidence for earlier receipt dates. Customizations and identity holds are excluded by the applied-mapping reader.';

COMMIT;
