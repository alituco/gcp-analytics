BEGIN;

-- A review is an overlay on a source link. Imports retain their original
-- mapping evidence and cannot replace a person's review decision.
CREATE TABLE IF NOT EXISTS recipe_catalog.product_match_reviews (
  brand_key text NOT NULL,
  ingredient_id uuid NOT NULL,
  product_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('good', 'bad', 'unsure')),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  reviewed_by integer NOT NULL REFERENCES public.users (id) ON DELETE RESTRICT,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL CHECK (version > 0),
  PRIMARY KEY (brand_key, ingredient_id, product_id),
  FOREIGN KEY (brand_key, ingredient_id, product_id)
    REFERENCES recipe_catalog.ingredient_products (brand_key, ingredient_id, product_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS recipe_catalog.product_match_review_history (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  ingredient_id uuid NOT NULL,
  product_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('good', 'bad', 'unsure')),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  reviewed_by integer NOT NULL REFERENCES public.users (id) ON DELETE RESTRICT,
  reviewed_at timestamptz NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  UNIQUE (brand_key, ingredient_id, product_id, version),
  FOREIGN KEY (brand_key, ingredient_id, product_id)
    REFERENCES recipe_catalog.ingredient_products (brand_key, ingredient_id, product_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS recipe_catalog_product_match_review_decision_idx
  ON recipe_catalog.product_match_reviews (brand_key, decision, ingredient_id, product_id);

CREATE OR REPLACE FUNCTION recipe_catalog.keep_product_match_review_history()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  RAISE EXCEPTION 'Product match review history is append-only';
END;
$function$;

DO $block$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'recipe_catalog.product_match_review_history'::regclass
      AND tgname = 'recipe_catalog_product_match_review_history_immutable'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER recipe_catalog_product_match_review_history_immutable
      BEFORE UPDATE OR DELETE ON recipe_catalog.product_match_review_history
      FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_product_match_review_history();
  END IF;
END;
$block$;

COMMENT ON TABLE recipe_catalog.product_match_reviews IS
  'User product-identity reviews. Only bad excludes a link from ingredient costing; unsure does not assert confirmation. Source mapping and Operations approvals remain separate.';
COMMENT ON TABLE recipe_catalog.product_match_review_history IS
  'Append-only record of user decisions and notes, independent of source catalog reimports.';

COMMIT;
