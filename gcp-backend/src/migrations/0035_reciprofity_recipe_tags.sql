BEGIN;

CREATE TABLE IF NOT EXISTS reciprofity.recipe_tag_assignments (
  brand_key text NOT NULL,
  recipe_id bigint NOT NULL,
  tag_key text NOT NULL,
  assigned_by_user_id bigint
    REFERENCES public.users (id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, recipe_id, tag_key),
  CONSTRAINT reciprofity_recipe_tag_assignments_recipe_fkey
    FOREIGN KEY (brand_key, recipe_id)
    REFERENCES reciprofity.recipes (brand_key, recipe_id)
    ON DELETE CASCADE,
  CONSTRAINT reciprofity_recipe_tag_assignments_tag_key_chk
    CHECK (
      tag_key IN (
        'current',
        'archive_historic',
        'lto_summer',
        'lto_fall',
        'lto_spring',
        'lto_winter'
      )
    )
);

CREATE INDEX IF NOT EXISTS reciprofity_recipe_tag_assignments_tag_idx
  ON reciprofity.recipe_tag_assignments (brand_key, tag_key, recipe_id);

-- Serialize lifecycle-tag writes on the parent recipe so the database also
-- enforces the invariant when writes happen outside the application API.
CREATE OR REPLACE FUNCTION reciprofity.enforce_recipe_lifecycle_tag_exclusivity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  conflicting_tag text;
BEGIN
  IF NEW.tag_key NOT IN ('current', 'archive_historic') THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM reciprofity.recipes recipe
  WHERE recipe.brand_key = NEW.brand_key
    AND recipe.recipe_id = NEW.recipe_id
  FOR UPDATE;

  conflicting_tag := CASE
    WHEN NEW.tag_key = 'current' THEN 'archive_historic'
    ELSE 'current'
  END;

  IF EXISTS (
    SELECT 1
    FROM reciprofity.recipe_tag_assignments assignment
    WHERE assignment.brand_key = NEW.brand_key
      AND assignment.recipe_id = NEW.recipe_id
      AND assignment.tag_key = conflicting_tag
  ) THEN
    RAISE EXCEPTION
      'recipe cannot be tagged both current and archive/historic'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS reciprofity_recipe_tag_lifecycle_guard
  ON reciprofity.recipe_tag_assignments;

CREATE TRIGGER reciprofity_recipe_tag_lifecycle_guard
BEFORE INSERT OR UPDATE OF brand_key, recipe_id, tag_key
ON reciprofity.recipe_tag_assignments
FOR EACH ROW
EXECUTE FUNCTION reciprofity.enforce_recipe_lifecycle_tag_exclusivity();

COMMENT ON TABLE reciprofity.recipe_tag_assignments IS
  'Application-owned Dunn recipe classifications; source catalog imports do not update this table.';

COMMIT;
