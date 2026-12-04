import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const sql = readFileSync(
  path.join(__dirname, "0059_recipe_catalog_products.sql"),
  "utf8",
);

test("supplier catalog adds exactly two price-free tables transactionally", () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS recipe_catalog\.products/);
  assert.match(
    sql,
    /CREATE TABLE IF NOT EXISTS recipe_catalog\.ingredient_products/,
  );
  assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) ?? []).length, 2);
  assert.match(sql, /sku text NOT NULL/);
  assert.match(sql, /UNIQUE \(brand_key, supplier, sku\)/);
  assert.doesNotMatch(
    sql,
    /\b(?:price|cost|amount|spend)_\w+\s+(?:numeric|text|jsonb)/i,
  );
  assert.doesNotMatch(sql, /^\s*(?:DROP|DELETE|UPDATE|INSERT|ALTER)\b/m);
});

test("ingredient/product links enforce brand isolation, provenance and review status", () => {
  assert.match(sql, /PRIMARY KEY \(brand_key, ingredient_id, product_id\)/);
  assert.match(sql, /FOREIGN KEY \(brand_key, ingredient_id\)/);
  assert.match(sql, /FOREIGN KEY \(brand_key, product_id\)/);
  assert.match(sql, /'accepted', 'source_match', 'needs_review'/);
  assert.equal((sql.match(/source_data jsonb NOT NULL/g) ?? []).length, 2);
});
