import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const sql = readFileSync(
  path.join(__dirname, "0062_recipe_catalog_product_reviews.sql"),
  "utf8",
);

test("product reviews preserve source mappings and enforce link and author identity", () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /PRIMARY KEY \(brand_key, ingredient_id, product_id\)/);
  assert.equal(
    (
      sql.match(
        /REFERENCES recipe_catalog\.ingredient_products \(brand_key, ingredient_id, product_id\) ON DELETE RESTRICT/g,
      ) || []
    ).length,
    2,
  );
  assert.equal(
    (sql.match(/REFERENCES public\.users \(id\) ON DELETE RESTRICT/g) || [])
      .length,
    2,
  );
  assert.equal(
    (sql.match(/decision IN \('good', 'bad', 'unsure'\)/g) || []).length,
    2,
  );
  assert.equal((sql.match(/char_length\(notes\) <= 4000/g) || []).length, 2);
  assert.doesNotMatch(
    sql,
    /UPDATE\s+recipe_catalog\.(?:ingredient_products|products|purchase_observations)/i,
  );
});

test("history keeps immutable versions even when source imports or current decisions change", () => {
  assert.match(sql, /UNIQUE \(brand_key, ingredient_id, product_id, version\)/);
  assert.match(sql, /version integer NOT NULL CHECK \(version > 0\)/);
  assert.match(
    sql,
    /BEFORE UPDATE OR DELETE ON recipe_catalog\.product_match_review_history/,
  );
  assert.match(
    sql,
    /RAISE EXCEPTION 'Product match review history is append-only'/,
  );
  assert.doesNotMatch(sql, /ON DELETE CASCADE/);
});
