BEGIN;

ALTER TABLE recipe_catalog.recipe_versions
  ADD COLUMN IF NOT EXISTS batch_yield_fl_oz numeric
    CHECK (batch_yield_fl_oz IS NULL OR
      (kind = 'prep' AND batch_yield_oz IS NULL AND
       batch_yield_fl_oz > 0 AND batch_yield_fl_oz < 'Infinity'::numeric));

COMMIT;
