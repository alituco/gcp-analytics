import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
const sql = readFileSync(
  path.join(__dirname, "0063_recipe_catalog_pos_mappings.sql"),
  "utf8",
);
test("POS mapping schema scopes identities by brand/source/store/version/context without touching source catalogs", () => {
  assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) ?? []).length, 4);
  assert.match(
    sql,
    /UNIQUE \(brand_key, source_system, store_id, source_version\)/,
  );
  assert.match(
    sql,
    /UNIQUE \(brand_key, import_id, pos_id, role, context_key\)/,
  );
  assert.match(sql, /REFERENCES recipe_catalog\.recipes \(brand_key, id\)/);
  assert.match(sql, /REFERENCES recipe_catalog\.imports \(brand_key, id\)/);
  assert.doesNotMatch(
    sql,
    /(?:UPDATE|INSERT INTO|ALTER TABLE) recipe_catalog\.(?:source_mappings|recipes|ingredients|recipe_components|purchase_observations)/i,
  );
  assert.match(
    sql,
    /\(inspection_status = 'captured'\) = \(captured_at IS NOT NULL\)/,
  );
});
test("review history retains authors, artifact hashes and immutable versions", () => {
  assert.match(sql, /UNIQUE \(brand_key, item_id, version\)/);
  assert.match(sql, /review_source_sha256 text NOT NULL/);
  assert.match(
    sql,
    /decision NOT IN \('approved', 'rejected'\) OR reviewed_by IS NOT NULL/,
  );
  assert.match(
    sql,
    /BEFORE UPDATE OR DELETE ON recipe_catalog\.pos_recipe_mapping_history/,
  );
  assert.match(sql, /POS recipe mapping history is append-only/);
});
