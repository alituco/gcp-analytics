import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0036_reciprofity_recipe_audit.sql"),
  "utf8",
);

test("recipe audit migration creates a transactional future-ready ledger", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS reciprofity\.recipe_audit_events/,
  );
  assert.match(migration, /event_key text NOT NULL UNIQUE/);
  assert.match(migration, /subject_type text NOT NULL/);
  assert.match(migration, /old_value jsonb/);
  assert.match(migration, /new_value jsonb/);
  assert.match(migration, /metadata jsonb NOT NULL/);
  assert.match(migration, /change_set_id text NOT NULL/);
});

test("recipe audit records actor snapshots and cannot be rewritten", () => {
  assert.match(migration, /actor_user_id bigint/);
  assert.match(migration, /actor_email_snapshot text/);
  assert.match(migration, /actor_display_name_snapshot text/);
  assert.match(migration, /reject_recipe_audit_event_mutation/);
  assert.match(migration, /BEFORE UPDATE OR DELETE/);
  assert.match(migration, /recipe audit events are append-only/);
});

test("existing recipe tag assignments are idempotently backfilled", () => {
  assert.match(
    migration,
    /FROM reciprofity\.recipe_tag_assignments assignment/,
  );
  assert.match(migration, /'recipe\.tag_added'/);
  assert.match(migration, /assignment\.assigned_at/);
  assert.match(migration, /WHERE NOT EXISTS \(/);
  assert.match(migration, /ON CONFLICT \(event_key\) DO NOTHING/);
});
