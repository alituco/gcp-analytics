BEGIN;

-- Measured raw ingredient used on this recipe line, including one-ingredient preps.
ALTER TABLE recipe_catalog.recipe_version_lines
  ADD COLUMN purchase_ingredient_id uuid,
  ADD COLUMN purchase_quantity numeric,
  ADD COLUMN purchase_unit text,
  ADD FOREIGN KEY (brand_key, purchase_ingredient_id)
    REFERENCES recipe_catalog.ingredients (brand_key, id) ON DELETE RESTRICT,
  ADD CHECK (num_nonnulls(purchase_ingredient_id, purchase_quantity, purchase_unit) IN (0, 3)),
  ADD CHECK (purchase_quantity > 0 AND purchase_unit IN ('ea','oz','lb','fl oz')),
  ADD CHECK (ingredient_id IS NULL OR ingredient_id = purchase_ingredient_id);

COMMIT;
