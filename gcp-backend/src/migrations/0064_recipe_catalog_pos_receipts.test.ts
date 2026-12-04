import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
const sql = readFileSync(
  path.join(__dirname, "0064_recipe_catalog_pos_receipts.sql"),
  "utf8",
);
test("receipt scope is tied to the exact parent catalog and physical rows cannot duplicate", () => {
  assert.match(
    sql,
    /FOREIGN KEY \(brand_key,source_system,store_id,source_version,pos_catalog_import_id\)/,
  );
  assert.match(
    sql,
    /REFERENCES recipe_catalog\.pos_catalog_imports \(brand_key,source_system,store_id,source_version,id\)/,
  );
  assert.match(
    sql,
    /REFERENCES recipe_catalog\.pos_catalog_items \(brand_key,import_id,id\)/,
  );
  assert.match(sql, /UNIQUE \(brand_key,import_id,check_id,root_journal\)/);
  assert.match(sql, /UNIQUE \(brand_key,import_id,check_id,journal\)/);
  assert.match(sql, /partial_dates date\[\] NOT NULL/);
  assert.match(
    sql,
    /BEFORE UPDATE OR DELETE ON recipe_catalog\.pos_receipt_groups/,
  );
  assert.match(
    sql,
    /BEFORE UPDATE OR DELETE ON recipe_catalog\.pos_receipt_choices/,
  );
});
test("receipt migration does not save static recipe costs or change reviewed mappings/source facts", () => {
  assert.doesNotMatch(
    sql,
    /CREATE TABLE[\s\S]*?\b(?:unit_price|recipe_cost|estimated_cost)\s+(?:numeric|float)/i,
  );
  assert.doesNotMatch(
    sql,
    /(?:UPDATE|INSERT INTO|ALTER TABLE) recipe_catalog\.(?:recipes|recipe_components|pos_recipe_mappings|purchase_observations)/i,
  );
  assert.match(sql, /\(brand_key,catalog_item_id,business_date\)/);
  assert.match(sql, /\(brand_key,group_id\)/);
});
