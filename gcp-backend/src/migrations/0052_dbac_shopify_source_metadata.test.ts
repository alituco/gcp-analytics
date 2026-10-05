import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const sql = readFileSync(
  join(__dirname, "0052_dbac_shopify_source_metadata.sql"),
  "utf8",
);

test("metadata migration alters only an existing table and preserves unknown tags", () => {
  assert.match(
    sql,
    /IF to_regclass\('serving\.shopify_orders'\) IS NOT NULL THEN/,
  );
  assert.match(sql, /ALTER TABLE serving\.shopify_orders/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS order_tags text\[\]/);
  assert.match(sql, /source_metadata_snapshot_id text/);
  assert.match(sql, /source_metadata_captured_at timestamptz/);
  assert.doesNotMatch(
    sql,
    /\b(CREATE TABLE|DROP|DELETE|GRANT|REVOKE|INSERT INTO|UPDATE)\b/i,
  );
  assert.doesNotMatch(sql, /order_tags text\[\] (NOT NULL|DEFAULT)/);
});
