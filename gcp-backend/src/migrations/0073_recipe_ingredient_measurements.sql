BEGIN;

CREATE TABLE IF NOT EXISTS recipe_catalog.ingredient_measurements (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_key text NOT NULL,
  ingredient_id uuid NOT NULL,
  product_id uuid NOT NULL,
  purchase_unit text NOT NULL CHECK (purchase_unit IN ('fl_oz', 'each')),
  weight_oz numeric NOT NULL CHECK (weight_oz > 0 AND weight_oz < 'Infinity'::numeric),
  effective_date date NOT NULL CHECK (isfinite(effective_date)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by integer NOT NULL REFERENCES public.users (id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_key, ingredient_id, product_id)
    REFERENCES recipe_catalog.ingredient_products (brand_key, ingredient_id, product_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS ingredient_measurements_effective ON recipe_catalog.ingredient_measurements
  (brand_key, ingredient_id, product_id, purchase_unit, effective_date DESC, sequence DESC);

CREATE OR REPLACE FUNCTION recipe_catalog.keep_measurement_history()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Ingredient measurement history is append-only';
END;
$$;
CREATE OR REPLACE TRIGGER keep_measurement_history
  BEFORE UPDATE OR DELETE ON recipe_catalog.ingredient_measurements
  FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_measurement_history();

COMMIT;
