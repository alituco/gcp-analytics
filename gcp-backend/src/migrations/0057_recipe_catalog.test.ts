import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const sql = readFileSync(
  path.join(__dirname, "0057_recipe_catalog.sql"),
  "utf8",
);

test("catalog migration creates five source-neutral definition tables atomically", () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  for (const table of [
    "imports",
    "recipes",
    "ingredients",
    "recipe_components",
    "source_mappings",
  ]) {
    assert.match(
      sql,
      new RegExp(`CREATE TABLE IF NOT EXISTS recipe_catalog\\.${table}`),
    );
  }
  assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) ?? []).length, 5);
  assert.doesNotMatch(sql, /(?:DROP|DELETE FROM|ALTER TABLE)\s+reciprofity\./i);
  assert.doesNotMatch(
    sql,
    /\b(?:price|cost|margin)_\w+\s+(?:numeric|text|jsonb)/i,
  );
});

test("typed crosswalks and component targets are constrained to the same brand", () => {
  assert.match(
    sql,
    /UNIQUE \(brand_key, source_system, entity_kind, external_id\)/,
  );
  assert.match(
    sql,
    /entity_kind = 'component' AND recipe_id IS NULL AND ingredient_id IS NULL AND component_id IS NOT NULL/,
  );
  assert.match(
    sql,
    /\(ingredient_id IS NOT NULL\)::integer \+ \(sub_recipe_id IS NOT NULL\)::integer = 1/,
  );
  for (const field of [
    "recipe_id",
    "ingredient_id",
    "component_id",
    "sub_recipe_id",
    "source_import_id",
    "last_import_id",
  ]) {
    assert.match(sql, new RegExp(`FOREIGN KEY \\(brand_key, ${field}\\)`));
  }
});

test("per-import source snapshots, original units and history survive normalization", () => {
  assert.match(sql, /source_snapshot jsonb NOT NULL/);
  assert.match(sql, /source_files jsonb NOT NULL/);
  assert.match(sql, /content_sha256 text NOT NULL/);
  assert.match(sql, /quantity numeric,/);
  assert.match(sql, /quantity_raw text,/);
  assert.match(sql, /unit_raw text,/);
  assert.match(sql, /WHERE retired_at IS NULL/);
});
