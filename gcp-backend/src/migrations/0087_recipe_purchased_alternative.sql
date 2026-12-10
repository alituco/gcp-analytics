ALTER TABLE recipe_catalog.recipe_versions
  ADD COLUMN purchased_alternative text CHECK (
    purchased_alternative IS NULL OR
    (purchased_alternative = 'bottled_ranch' AND kind = 'prep'
      AND brand_key = 'mooyah' AND recipe_id = '2716c032-24bf-8344-919c-6efc41897d07')
  );
