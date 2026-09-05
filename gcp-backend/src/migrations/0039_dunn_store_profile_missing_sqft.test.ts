import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0039_dunn_store_profile_missing_sqft.sql"),
  "utf8",
);

test("Dunn profile seed contains exactly the approved missing square-footage rows", () => {
  const expected = new Map([
    ["29", 1000],
    ["42", 2400],
    ["47", 1000],
    ["110", 2500],
    ["160", 1500],
    ["221", 1500],
    ["232", 1500],
    ["239", 1000],
    ["251", 1500],
    ["252", 1000],
  ]);
  const rows = Array.from(
    migration.matchAll(/^\s*\('(\d+)',\s*'[^']*',\s*(\d+)\),?$/gm),
    (match) => [match[1], Number(match[2])] as const,
  );

  assert.deepEqual(new Map(rows), expected);
  assert.equal(rows.length, expected.size);
});

test("Dunn profile seed is transactional, existing-store-only, and fill-only", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(migration, /INNER JOIN public\.stores store/);
  assert.match(migration, /store\.brand_key = 'dunn_brothers'/);
  assert.match(migration, /store\.is_active = true/);
  assert.doesNotMatch(migration, /INSERT INTO public\.stores/);
  assert.match(
    migration,
    /address = COALESCE\(store_site_profile\.address, EXCLUDED\.address\)/,
  );
  assert.match(
    migration,
    /area_sqft = COALESCE\(store_site_profile\.area_sqft, EXCLUDED\.area_sqft\)/,
  );
  assert.match(migration, /store_site_profile\.address IS NULL/);
  assert.match(migration, /store_site_profile\.area_sqft IS NULL/);
  assert.match(migration, /lower\(email\) = 'alialtaraif@gmail\.com'/);
  assert.match(migration, /updated_by_user_id = COALESCE/);
});
