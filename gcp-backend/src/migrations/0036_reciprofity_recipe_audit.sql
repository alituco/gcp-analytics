BEGIN;

CREATE TABLE IF NOT EXISTS reciprofity.recipe_audit_events (
  audit_event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  brand_key text NOT NULL,
  recipe_id bigint NOT NULL,
  subject_type text NOT NULL,
  subject_id text,
  event_type text NOT NULL,
  field_name text,
  old_value jsonb,
  new_value jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Kept as an immutable snapshot instead of a foreign key so deleting or
  -- anonymizing a user cannot rewrite or invalidate historical audit events.
  actor_user_id bigint,
  actor_email_snapshot text,
  actor_display_name_snapshot text,
  actor_type text NOT NULL DEFAULT 'user',
  source text NOT NULL DEFAULT 'web_app',
  change_set_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reciprofity_recipe_audit_events_recipe_fkey
    FOREIGN KEY (brand_key, recipe_id)
    REFERENCES reciprofity.recipes (brand_key, recipe_id),
  CONSTRAINT reciprofity_recipe_audit_events_event_key_chk
    CHECK (btrim(event_key) <> ''),
  CONSTRAINT reciprofity_recipe_audit_events_subject_type_chk
    CHECK (btrim(subject_type) <> ''),
  CONSTRAINT reciprofity_recipe_audit_events_event_type_chk
    CHECK (btrim(event_type) <> ''),
  CONSTRAINT reciprofity_recipe_audit_events_actor_type_chk
    CHECK (btrim(actor_type) <> ''),
  CONSTRAINT reciprofity_recipe_audit_events_source_chk
    CHECK (btrim(source) <> ''),
  CONSTRAINT reciprofity_recipe_audit_events_change_set_id_chk
    CHECK (btrim(change_set_id) <> ''),
  CONSTRAINT reciprofity_recipe_audit_events_metadata_object_chk
    CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT reciprofity_recipe_audit_events_value_chk
    CHECK (old_value IS NOT NULL OR new_value IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS reciprofity_recipe_audit_events_recipe_time_idx
  ON reciprofity.recipe_audit_events (
    brand_key,
    recipe_id,
    occurred_at DESC,
    audit_event_id DESC
  );

CREATE INDEX IF NOT EXISTS reciprofity_recipe_audit_events_actor_time_idx
  ON reciprofity.recipe_audit_events (
    actor_user_id,
    occurred_at DESC
  )
  WHERE actor_user_id IS NOT NULL;

-- Preserve the current assignment state as the beginning of the audit ledger.
-- The deterministic event key makes this safe if the migration is rerun.
INSERT INTO reciprofity.recipe_audit_events (
  event_key,
  brand_key,
  recipe_id,
  subject_type,
  subject_id,
  event_type,
  field_name,
  new_value,
  metadata,
  actor_user_id,
  actor_email_snapshot,
  actor_type,
  source,
  change_set_id,
  occurred_at
)
SELECT
  'backfill:recipe-tag:' || assignment.brand_key || ':' ||
    assignment.recipe_id::text || ':' || assignment.tag_key,
  assignment.brand_key,
  assignment.recipe_id,
  'recipe_tag_assignment',
  assignment.tag_key,
  'recipe.tag_added',
  'tags',
  to_jsonb(assignment.tag_key),
  jsonb_build_object('backfilledFromAssignments', true),
  assignment.assigned_by_user_id,
  actor.email,
  CASE
    WHEN assignment.assigned_by_user_id IS NULL THEN 'system'
    ELSE 'user'
  END,
  'migration_backfill',
  'backfill:recipe-tags:' || assignment.brand_key || ':' ||
    assignment.recipe_id::text,
  assignment.assigned_at
FROM reciprofity.recipe_tag_assignments assignment
LEFT JOIN public.users actor
  ON actor.id = assignment.assigned_by_user_id
WHERE NOT EXISTS (
  SELECT 1
  FROM reciprofity.recipe_audit_events existing_event
  WHERE existing_event.brand_key = assignment.brand_key
    AND existing_event.recipe_id = assignment.recipe_id
    AND existing_event.subject_type = 'recipe_tag_assignment'
    AND existing_event.subject_id = assignment.tag_key
    AND existing_event.event_type = 'recipe.tag_added'
)
ON CONFLICT (event_key) DO NOTHING;

CREATE OR REPLACE FUNCTION reciprofity.reject_recipe_audit_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'recipe audit events are append-only'
    USING ERRCODE = '55000';
END
$$;

DROP TRIGGER IF EXISTS reciprofity_recipe_audit_events_append_only
  ON reciprofity.recipe_audit_events;

CREATE TRIGGER reciprofity_recipe_audit_events_append_only
BEFORE UPDATE OR DELETE
ON reciprofity.recipe_audit_events
FOR EACH ROW
EXECUTE FUNCTION reciprofity.reject_recipe_audit_event_mutation();

COMMENT ON TABLE reciprofity.recipe_audit_events IS
  'Append-only application audit ledger for recipe tags and future recipe changes.';

COMMENT ON COLUMN reciprofity.recipe_audit_events.change_set_id IS
  'Groups all field-level events created by one user action.';

COMMIT;
