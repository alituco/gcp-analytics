BEGIN;

CREATE TABLE recipe_catalog.prep_batch_measurements (
  brand_key text NOT NULL,
  prep_id uuid NOT NULL,
  effective_date date NOT NULL CHECK (isfinite(effective_date)),
  unit text NOT NULL CHECK (unit IN ('batch','fl oz','oz')),
  quantity numeric NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'::numeric),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by integer NOT NULL REFERENCES public.users(id),
  review_revision text NOT NULL,
  PRIMARY KEY (brand_key, prep_id, effective_date),
  CHECK (unit <> 'batch' OR quantity = 1),
  FOREIGN KEY (brand_key,prep_id) REFERENCES recipe_catalog.recipes(brand_key,id)
);

CREATE TRIGGER keep_prep_batch_history BEFORE UPDATE OR DELETE ON recipe_catalog.prep_batch_measurements
  FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_measurement_history();

COMMIT;
