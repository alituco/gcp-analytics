import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0034_reciprofity_catalog.sql"),
  "utf8",
);

test("Reciprofity migration is transactional and creates the complete schema", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(migration, /CREATE SCHEMA IF NOT EXISTS reciprofity/);
  for (const table of [
    "import_runs",
    "recipes",
    "ingredients",
    "products",
    "recipe_components",
    "unit_conversions",
    "recipe_price_history",
    "ingredient_price_history",
    "product_price_history",
  ]) {
    assert.match(
      migration,
      new RegExp(`CREATE TABLE IF NOT EXISTS reciprofity\\.${table}`),
    );
  }
});

test("import runs bind a normalized export to one active brand snapshot", () => {
  assert.match(migration, /export_schema_version integer NOT NULL/);
  assert.match(migration, /catalog_sha256 text NOT NULL/);
  assert.match(migration, /manifest_sha256 text NOT NULL/);
  assert.match(migration, /UNIQUE \(brand_key, manifest_sha256\)/);
  assert.match(
    migration,
    /reciprofity_import_runs_one_active_idx[\s\S]+WHERE status = 'active'/,
  );
});

test("current entities retain source hashes and use source-fidelity numerics", () => {
  assert.equal(/numeric\s*\(/i.test(migration), false);
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS reciprofity\.recipes[\s\S]+source_record_sha256 text NOT NULL/,
  );
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS reciprofity\.ingredients[\s\S]+source_record_sha256 text NOT NULL/,
  );
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS reciprofity\.products[\s\S]+source_record_sha256 text NOT NULL/,
  );
});

test("component and conversion identities align with the NDJSON contract", () => {
  assert.match(migration, /PRIMARY KEY \(brand_key, component_row_id\)/);
  assert.match(migration, /line_id bigint/);
  assert.match(
    migration,
    /reciprofity_recipe_components_line_uq[\s\S]+WHERE line_id IS NOT NULL/,
  );
  assert.match(migration, /PRIMARY KEY \(brand_key, conversion_row_id\)/);
  assert.match(migration, /equivalent_id bigint/);
});

test("history preserves undated and unresolved source records without guessing", () => {
  assert.match(migration, /date_missing = \(effective_date IS NULL\)/);
  assert.match(
    migration,
    /product_resolution = 'exact' AND product_id IS NOT NULL/,
  );
  assert.match(
    migration,
    /product_resolution IN \('ambiguous', 'unmatched'\) AND product_id IS NULL/,
  );
  assert.match(migration, /first_seen_snapshot_id text NOT NULL/);
  assert.match(migration, /last_seen_snapshot_id text NOT NULL/);
});
