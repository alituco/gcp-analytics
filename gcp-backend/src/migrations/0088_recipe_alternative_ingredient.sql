ALTER TABLE recipe_catalog.recipe_versions
  ADD COLUMN alternative_ingredient_id uuid,
  ADD CHECK (alternative_ingredient_id IS NULL OR kind = 'prep'),
  ADD FOREIGN KEY (brand_key, alternative_ingredient_id)
    REFERENCES recipe_catalog.ingredients (brand_key, id);
