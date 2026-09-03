import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0035_reciprofity_recipe_tags.sql"),
  "utf8",
);

test("recipe tags are an app-owned, transactional catalog overlay", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS reciprofity\.recipe_tag_assignments/,
  );
  assert.match(migration, /PRIMARY KEY \(brand_key, recipe_id, tag_key\)/);
  assert.match(
    migration,
    /REFERENCES reciprofity\.recipes \(brand_key, recipe_id\)/,
  );
});

test("the database restricts fixed tags and exclusive lifecycle tags", () => {
  for (const tag of [
    "current",
    "archive_historic",
    "lto_summer",
    "lto_fall",
    "lto_spring",
    "lto_winter",
  ]) {
    assert.match(migration, new RegExp(`'${tag}'`));
  }
  assert.match(migration, /enforce_recipe_lifecycle_tag_exclusivity/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(
    migration,
    /cannot be tagged both current and archive\/historic/,
  );
});
