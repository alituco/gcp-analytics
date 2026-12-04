BEGIN;

ALTER TABLE recipe_catalog.recipe_unit_conversions
  ADD COLUMN reviewed_members jsonb CHECK (jsonb_typeof(reviewed_members) = 'object'),
  ADD COLUMN review_kind text NOT NULL DEFAULT 'measurement'
    CHECK (review_kind IN ('measurement', 'workbook_unit')),
  ADD CONSTRAINT workbook_unit_is_label_confirmation CHECK (
    review_kind <> 'workbook_unit' OR (quantity = 1 AND reviewed_members IS NOT NULL)
  ),
  DROP CONSTRAINT recipe_unit_conversions_pkey,
  ADD PRIMARY KEY (brand_key, ingredient_id, source_unit, effective_date, review_kind, review_revision);

COMMIT;
