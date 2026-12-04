BEGIN;

CREATE TABLE recipe_catalog.recipe_unit_conversions (
  brand_key text NOT NULL,
  ingredient_id uuid NOT NULL,
  source_unit text NOT NULL CHECK (source_unit IN ('ea', 'oz', 'fl oz')),
  purchase_unit text NOT NULL CHECK (purchase_unit IN ('ea', 'oz', 'fl oz') AND purchase_unit <> source_unit),
  quantity numeric NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'::numeric),
  effective_date date NOT NULL CHECK (isfinite(effective_date)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by integer NOT NULL REFERENCES public.users(id),
  review_revision text NOT NULL,
  PRIMARY KEY (brand_key, ingredient_id, source_unit, effective_date),
  FOREIGN KEY (brand_key,ingredient_id) REFERENCES recipe_catalog.ingredients(brand_key,id)
);

CREATE TRIGGER keep_conversion_history BEFORE UPDATE OR DELETE ON recipe_catalog.recipe_unit_conversions
  FOR EACH ROW EXECUTE FUNCTION recipe_catalog.keep_measurement_history();

COMMIT;
