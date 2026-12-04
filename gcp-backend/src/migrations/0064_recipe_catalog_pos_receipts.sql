BEGIN;

-- Extra scoped keys bind receipt rows to the exact inspected POS catalog.
CREATE UNIQUE INDEX IF NOT EXISTS recipe_catalog_pos_catalog_scope_id_idx
  ON recipe_catalog.pos_catalog_imports (brand_key,source_system,store_id,source_version,id);
CREATE UNIQUE INDEX IF NOT EXISTS recipe_catalog_pos_item_import_id_idx
  ON recipe_catalog.pos_catalog_items (brand_key,import_id,id);

CREATE TABLE IF NOT EXISTS recipe_catalog.pos_receipt_imports (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  source_system text NOT NULL,
  store_id text NOT NULL,
  store_name text NOT NULL,
  source_version text NOT NULL,
  receipt_version text NOT NULL CHECK (btrim(receipt_version) <> ''),
  pos_catalog_import_id uuid NOT NULL,
  catalog_sha256 text NOT NULL CHECK (catalog_sha256 ~ '^[0-9a-f]{64}$'),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  source_files jsonb NOT NULL CHECK (jsonb_typeof(source_files)='array'),
  date_start date NOT NULL,
  date_end date NOT NULL,
  partial_dates date[] NOT NULL DEFAULT '{}',
  reconciliation jsonb NOT NULL CHECK (jsonb_typeof(reconciliation)='object'),
  nonfood_exclusions jsonb NOT NULL CHECK (jsonb_typeof(nonfood_exclusions)='array'),
  group_count integer NOT NULL CHECK (group_count > 0),
  choice_count integer NOT NULL CHECK (choice_count >= 0),
  status text NOT NULL CHECK (status IN ('active','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_key,id),
  UNIQUE (brand_key,id,pos_catalog_import_id),
  UNIQUE (brand_key,source_system,store_id,receipt_version),
  FOREIGN KEY (brand_key,source_system,store_id,source_version,pos_catalog_import_id)
    REFERENCES recipe_catalog.pos_catalog_imports (brand_key,source_system,store_id,source_version,id) ON DELETE RESTRICT,
  CHECK (date_start <= date_end)
);
CREATE UNIQUE INDEX IF NOT EXISTS recipe_catalog_pos_receipts_active_idx
  ON recipe_catalog.pos_receipt_imports (brand_key,source_system,store_id)
  WHERE status='active';

CREATE TABLE IF NOT EXISTS recipe_catalog.pos_receipt_groups (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL,
  import_id uuid NOT NULL,
  pos_catalog_import_id uuid NOT NULL,
  catalog_item_id uuid NOT NULL,
  business_date date NOT NULL,
  check_id text NOT NULL CHECK (btrim(check_id) <> ''),
  root_journal text NOT NULL CHECK (btrim(root_journal) <> ''),
  root_pos_id text NOT NULL CHECK (btrim(root_pos_id) <> ''),
  root_name text NOT NULL CHECK (btrim(root_name) <> ''),
  root_role text NOT NULL CHECK (root_role IN ('entree','combo','side','drink','other')),
  root_context_key text NOT NULL CHECK (root_context_key='root'),
  signed_quantity numeric(20,6) NOT NULL,
  net_sales_cents bigint NOT NULL,
  source_line_key text NOT NULL CHECK (btrim(source_line_key) <> ''),
  ignored_context_rows integer NOT NULL CHECK (ignored_context_rows >= 0),
  UNIQUE (brand_key,id),
  UNIQUE (brand_key,import_id,id),
  UNIQUE (brand_key,import_id,check_id,root_journal),
  UNIQUE (brand_key,import_id,source_line_key),
  FOREIGN KEY (brand_key,import_id,pos_catalog_import_id)
    REFERENCES recipe_catalog.pos_receipt_imports (brand_key,id,pos_catalog_import_id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key,pos_catalog_import_id,catalog_item_id)
    REFERENCES recipe_catalog.pos_catalog_items (brand_key,import_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS recipe_catalog_pos_receipt_group_item_date_idx
  ON recipe_catalog.pos_receipt_groups (brand_key,catalog_item_id,business_date);
CREATE INDEX IF NOT EXISTS recipe_catalog_pos_receipt_group_import_date_idx
  ON recipe_catalog.pos_receipt_groups (brand_key,import_id,business_date);

CREATE TABLE IF NOT EXISTS recipe_catalog.pos_receipt_choices (
  id uuid PRIMARY KEY,
  brand_key text NOT NULL,
  import_id uuid NOT NULL,
  group_id uuid NOT NULL,
  pos_catalog_import_id uuid NOT NULL,
  catalog_item_id uuid NOT NULL,
  business_date date NOT NULL,
  check_id text NOT NULL CHECK (btrim(check_id) <> ''),
  journal text NOT NULL CHECK (btrim(journal) <> ''),
  parent_journal text NOT NULL CHECK (btrim(parent_journal) <> ''),
  pos_id text NOT NULL CHECK (btrim(pos_id) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  role text NOT NULL CHECK (role IN ('side','drink')),
  context_key text NOT NULL CHECK (btrim(context_key) <> ''),
  signed_quantity numeric(20,6) NOT NULL,
  source_line_key text NOT NULL CHECK (btrim(source_line_key) <> ''),
  UNIQUE (brand_key,import_id,check_id,journal),
  UNIQUE (brand_key,import_id,source_line_key),
  FOREIGN KEY (brand_key,import_id,group_id)
    REFERENCES recipe_catalog.pos_receipt_groups (brand_key,import_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key,import_id,pos_catalog_import_id)
    REFERENCES recipe_catalog.pos_receipt_imports (brand_key,id,pos_catalog_import_id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key,pos_catalog_import_id,catalog_item_id)
    REFERENCES recipe_catalog.pos_catalog_items (brand_key,import_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS recipe_catalog_pos_receipt_choice_group_idx
  ON recipe_catalog.pos_receipt_choices (brand_key,group_id);
CREATE INDEX IF NOT EXISTS recipe_catalog_pos_receipt_choice_item_date_idx
  ON recipe_catalog.pos_receipt_choices (brand_key,catalog_item_id,business_date);

CREATE OR REPLACE FUNCTION recipe_catalog.keep_pos_receipt_rows()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  RAISE EXCEPTION 'Saved receipt rows are immutable; import a new receipt version';
END;
$function$;
DO $block$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='recipe_catalog.pos_receipt_groups'::regclass AND tgname='recipe_catalog_pos_receipt_groups_immutable' AND NOT tgisinternal) THEN
    CREATE TRIGGER recipe_catalog_pos_receipt_groups_immutable BEFORE UPDATE OR DELETE ON recipe_catalog.pos_receipt_groups
      FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_pos_receipt_rows();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='recipe_catalog.pos_receipt_choices'::regclass AND tgname='recipe_catalog_pos_receipt_choices_immutable' AND NOT tgisinternal) THEN
    CREATE TRIGGER recipe_catalog_pos_receipt_choices_immutable BEFORE UPDATE OR DELETE ON recipe_catalog.pos_receipt_choices
      FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_pos_receipt_rows();
  END IF;
END;
$block$;

COMMENT ON TABLE recipe_catalog.pos_receipt_imports IS
  'Immutable, anonymized receipt populations tied to an inspected POS catalog. Current mapping decisions may evolve without reimporting receipts. No prices or recipe costs are stored here.';
COMMENT ON COLUMN recipe_catalog.pos_receipt_groups.net_sales_cents IS
  'Reconciled net sales for the root and all its receipt descendants. Selected choice revenue must not be added again.';
COMMENT ON COLUMN recipe_catalog.pos_receipt_imports.partial_dates IS
  'Known partial business dates in this saved receipt population; not complete-day sales.';
COMMENT ON COLUMN recipe_catalog.pos_receipt_imports.reconciliation IS
  'Includes unattached source rows and their net sales. They remain in population totals without invented recipe cost.';
COMMIT;
