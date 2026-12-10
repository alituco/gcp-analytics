BEGIN;
ALTER TABLE recipe_catalog.recipe_unit_conversions
  DROP CONSTRAINT recipe_unit_conversions_check,
  ADD CONSTRAINT recipe_unit_conversions_check CHECK (
    purchase_unit IN ('ea','oz','fl oz') AND (
      purchase_unit <> source_unit OR (review_kind = 'workbook_unit' AND source_unit = 'oz')
    )
  );
COMMIT;
