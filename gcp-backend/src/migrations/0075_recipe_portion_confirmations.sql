BEGIN;

-- The version records who confirmed the measured amount and when it took effect.
-- Later snapshots retain this reference only while the same portion is still in use.
ALTER TABLE recipe_catalog.recipe_version_lines
  ADD COLUMN IF NOT EXISTS portion_confirmed_version_id uuid
    REFERENCES recipe_catalog.recipe_versions (id) ON DELETE RESTRICT;

COMMIT;
