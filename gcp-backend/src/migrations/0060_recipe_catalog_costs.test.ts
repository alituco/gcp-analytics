import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
const sql = readFileSync(
  path.join(__dirname, "0060_recipe_catalog_costs.sql"),
  "utf8",
);
test("cost migration creates exactly three immutable snapshot tables and preserves definitions", () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  for (const table of ["cost_runs", "recipe_costs", "recipe_cost_lines"])
    assert.match(
      sql,
      new RegExp(`CREATE TABLE IF NOT EXISTS recipe_catalog\\.${table}`),
    );
  assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) ?? []).length, 3);
  assert.doesNotMatch(sql, /^\s*(?:DROP|DELETE|UPDATE|INSERT|ALTER)\b/m);
  assert.match(sql, /UNIQUE \(brand_key, content_sha256\)/);
  assert.match(sql, /FOREIGN KEY \(brand_key, definition_import_id\)/);
});
test("cost snapshots enforce brand-scoped relationships, null incomplete totals and Operations Pending", () => {
  for (const column of [
    "recipe_id",
    "recipe_cost_id",
    "component_id",
    "ingredient_id",
    "component_recipe_id",
    "product_id",
  ])
    assert.match(sql, new RegExp(`FOREIGN KEY \\(brand_key, ${column}\\)`));
  assert.match(sql, /status = 'incomplete' AND total_cost IS NULL/);
  assert.match(sql, /operations_approval = 'Pending'/);
  assert.doesNotMatch(sql, /REFERENCES public.stores/);
  assert.match(sql, /UNIQUE \(brand_key, run_id, recipe_id, location_id\)/);
});
