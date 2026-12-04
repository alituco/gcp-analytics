BEGIN;

-- Legacy confirmations had prep-wide scope. New reviews record the exact uses
-- (and workbook quantities) Ops saw, allowing newly imported rows to be reviewed
-- separately even when their effective date is the same.
ALTER TABLE recipe_catalog.prep_batch_measurements
  ADD COLUMN reviewed_members jsonb
    CHECK (reviewed_members IS NULL OR (
      jsonb_typeof(reviewed_members) = 'object' AND reviewed_members <> '{}'::jsonb
    )),
  DROP CONSTRAINT prep_batch_measurements_pkey,
  ADD PRIMARY KEY (brand_key, prep_id, effective_date, review_revision);

COMMIT;
