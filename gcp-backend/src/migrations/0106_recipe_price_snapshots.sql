BEGIN;
SET LOCAL lock_timeout = '3s';

-- Keep the last complete results separate from the mutable pricing inputs.
-- Readers select the current business date, revision, algorithm and scope.
CREATE TABLE IF NOT EXISTS recipe_catalog.price_revision (
  brand_key text PRIMARY KEY,
  revision bigint NOT NULL DEFAULT 1,
  changed_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO recipe_catalog.price_revision (brand_key) VALUES ('mooyah')
ON CONFLICT (brand_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS recipe_catalog.price_snapshots (
  brand_key text NOT NULL,
  business_date date NOT NULL,
  revision bigint NOT NULL,
  algorithm text NOT NULL,
  scope text NOT NULL,
  payload jsonb NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, business_date, revision, algorithm, scope)
);

-- One signal per transaction, even for a multi-statement invoice upload.
-- Defer the shared revision lock until after the writer has acquired its
-- business locks. The signal and revision change roll back with the inputs.
CREATE TABLE IF NOT EXISTS recipe_catalog.price_revision_pending (
  writer_xid xid8 PRIMARY KEY
);

REVOKE ALL ON recipe_catalog.price_revision, recipe_catalog.price_snapshots,
  recipe_catalog.price_revision_pending FROM PUBLIC;

-- Existing store and invoice writers need no privileges on the cache tables.
CREATE OR REPLACE FUNCTION recipe_catalog.advance_price_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE recipe_catalog.price_revision
     SET revision = revision + 1, changed_at = clock_timestamp()
   WHERE brand_key = 'mooyah';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MOOYAH price revision is missing';
  END IF;
  DELETE FROM recipe_catalog.price_revision_pending WHERE writer_xid = NEW.writer_xid;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION recipe_catalog.advance_price_revision() FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'recipe_catalog.price_revision_pending'::regclass
      AND tgname = 'advance_price_revision'
  ) THEN
    CREATE CONSTRAINT TRIGGER advance_price_revision
      AFTER INSERT ON recipe_catalog.price_revision_pending
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      EXECUTE FUNCTION recipe_catalog.advance_price_revision();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION recipe_catalog.mark_price_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  changed boolean;
  audit_fields constant text[] := ARRAY['updated_at', 'reviewed_at', 'reviewed_by',
                                         'recorded_at', 'notes', 'version', 'counts'];
BEGIN
  IF EXISTS (SELECT 1 FROM recipe_catalog.price_revision_pending
             WHERE writer_xid = pg_current_xact_id_if_assigned()) THEN
    RETURN NULL;
  END IF;

  -- INSERT and DELETE each expose their affected rows as changed_rows.
  -- An upsert can fire both statement triggers with one or both sets empty.
  IF TG_OP = 'TRUNCATE' THEN
    changed := true;
  ELSIF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'mooyah_plum_franchisees' THEN
    IF TG_OP = 'UPDATE' THEN
      -- Viewer membership only. Observed timestamps and group labels can
      -- refresh independently without changing any store's cost.
      changed := EXISTS (
        SELECT 1 FROM prior_rows p FULL JOIN changed_rows c USING (store_key)
        WHERE coalesce(p.dsr_included, false) IS DISTINCT FROM coalesce(c.dsr_included, false)
      );
    ELSE
      changed := EXISTS (SELECT 1 FROM changed_rows WHERE dsr_included);
    END IF;
  ELSIF TG_OP <> 'UPDATE' THEN
    changed := EXISTS (SELECT 1 FROM changed_rows WHERE brand_key = 'mooyah');
  ELSIF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'stores' THEN
    -- Mirrors the viewer's store key and label. Ignore comp and other fields.
    changed := EXISTS (
      SELECT 1 FROM (SELECT store_key, display_name FROM prior_rows WHERE brand_key = 'mooyah') p
      FULL JOIN (SELECT store_key, display_name FROM changed_rows WHERE brand_key = 'mooyah') c
        USING (store_key)
      WHERE p.store_key IS NULL OR c.store_key IS NULL OR p.display_name IS DISTINCT FROM c.display_name
    );
  ELSE
    -- Both sides matter for bulk edits, including a change of brand. Ignore
    -- audit-only edits. Import INSERTs never serialize invoice rows here.
    changed := EXISTS (
      SELECT 1 FROM (
        SELECT to_jsonb(p) - audit_fields AS data, -1 AS delta
          FROM prior_rows p WHERE p.brand_key = 'mooyah'
        UNION ALL
        SELECT to_jsonb(c) - audit_fields, 1
          FROM changed_rows c WHERE c.brand_key = 'mooyah'
      ) edits GROUP BY data HAVING sum(delta) <> 0
    );
  END IF;

  IF changed THEN
    INSERT INTO recipe_catalog.price_revision_pending (writer_xid)
      VALUES (pg_current_xact_id()) ON CONFLICT (writer_xid) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION recipe_catalog.mark_price_revision() FROM PUBLIC;

-- Definitions, baseline evidence, invoice pricing, reviews and the current
-- viewer roster. Sales, polling runs and dismissed warnings are independent.
DO $$
DECLARE
  source_table regclass;
BEGIN
  FOREACH source_table IN ARRAY ARRAY[
    'recipe_catalog.imports', 'recipe_catalog.recipes', 'recipe_catalog.ingredients',
    'recipe_catalog.recipe_components', 'recipe_catalog.source_mappings',
    'recipe_catalog.recipe_versions', 'recipe_catalog.recipe_version_lines',
    'recipe_catalog.cost_runs', 'recipe_catalog.recipe_costs', 'recipe_catalog.recipe_cost_lines',
    'recipe_catalog.products', 'recipe_catalog.ingredient_products', 'recipe_catalog.product_match_reviews',
    'recipe_catalog.purchase_imports', 'recipe_catalog.purchase_observations', 'recipe_catalog.itrade_formats',
    'recipe_catalog.ingredient_measurements', 'recipe_catalog.recipe_unit_conversions',
    'recipe_catalog.prep_batch_measurements', 'recipe_catalog.purchase_store_aliases',
    'public.stores', 'public.mooyah_plum_franchisees'
  ]::regclass[] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER price_inputs_insert AFTER INSERT ON %s
        REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT
        EXECUTE FUNCTION recipe_catalog.mark_price_revision()', source_table);
    EXECUTE format('CREATE OR REPLACE TRIGGER price_inputs_update AFTER UPDATE ON %s
        REFERENCING OLD TABLE AS prior_rows NEW TABLE AS changed_rows FOR EACH STATEMENT
        EXECUTE FUNCTION recipe_catalog.mark_price_revision()', source_table);
    EXECUTE format('CREATE OR REPLACE TRIGGER price_inputs_delete AFTER DELETE ON %s
        REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT
        EXECUTE FUNCTION recipe_catalog.mark_price_revision()', source_table);
    EXECUTE format('CREATE OR REPLACE TRIGGER price_inputs_truncate AFTER TRUNCATE ON %s
        FOR EACH STATEMENT EXECUTE FUNCTION recipe_catalog.mark_price_revision()', source_table);
  END LOOP;
END;
$$;
COMMIT;
