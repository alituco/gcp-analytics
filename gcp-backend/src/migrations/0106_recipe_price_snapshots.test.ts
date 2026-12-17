import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const read = (path: string) => readFileSync(resolve(__dirname, path), "utf8");
const sql = read("0106_recipe_price_snapshots.sql");

test("pricing migration preserves installed revisions, historical evidence and old snapshots", () => {
  assert.match(sql, /^BEGIN;[\s\S]*COMMIT;\s*$/);
  assert.match(
    sql,
    /CREATE TABLE IF NOT EXISTS recipe_catalog\.price_revision \([\s\S]*revision bigint NOT NULL DEFAULT 1/,
  );
  assert.match(
    sql,
    /VALUES \('mooyah'\)\s+ON CONFLICT \(brand_key\) DO NOTHING/,
  );
  assert.match(
    sql,
    /CREATE TABLE IF NOT EXISTS recipe_catalog\.price_snapshots \([\s\S]*payload jsonb NOT NULL[\s\S]*PRIMARY KEY \(brand_key, business_date, revision, algorithm, scope\)/,
  );
  assert.doesNotMatch(sql, /\b(?:DROP|ALTER|TRUNCATE TABLE)\b/i);
  const writes = [
    ...sql.matchAll(
      /\b(?:INSERT INTO|DELETE FROM|UPDATE)\s+((?:public|recipe_catalog)\.\w+)/gi,
    ),
  ];
  assert.deepEqual(
    new Set(writes.map((w) => w[1])),
    new Set([
      "recipe_catalog.price_revision",
      "recipe_catalog.price_revision_pending",
    ]),
  );
});

test("every recipe pricing input is watched, excluding sales, poll runs, snapshots and warning logs", () => {
  const inputs = new Set(["public.stores", "public.mooyah_plum_franchisees"]);
  for (const file of [
    "repositories/recipeCatalogCostHistory.repo",
    "repositories/recipeCatalogCurrent",
    "repositories/recipeCatalogReviewedPurchases",
    "repositories/recipeCatalogScopedPattyPurchases.repo",
    "repositories/recipeViewerStoreRoster",
    "services/recipeCatalog/ingredientMeasurements",
    "services/recipeCatalog/prepBatchMeasurements",
    "services/recipeCatalog/recipeUnitConversions",
  ]) {
    const references = read("../" + file + ".ts").matchAll(
      /\b(?:FROM|JOIN)\s+(recipe_catalog\.\w+)/gi,
    );
    for (const [, table] of references) {
      if (
        ![
          "recipe_catalog.effective_recipe_versions",
          "recipe_catalog.itrade_format_prices",
          "recipe_catalog.price_snapshots",
          "recipe_catalog.price_revision",
        ].includes(table)
      )
        inputs.add(table);
    }
  }
  const watched = [...sql.matchAll(/'(recipe_catalog\.\w+|public\.\w+)'/g)]
    .map((match) => match[1])
    .filter((table) => table !== "recipe_catalog.price_revision_pending");
  assert.deepEqual(new Set(watched), inputs);
  assert.match(sql, /\]::regclass\[\] LOOP/);
});

test("transition tables distinguish real writes from empty upserts and unchanged roster refreshes", () => {
  for (const event of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
    assert.match(
      sql,
      new RegExp(
        "CREATE OR REPLACE TRIGGER price_inputs_\\w+ AFTER " +
          event +
          " ON %s[^;]*FOR EACH STATEMENT",
      ),
    );
  }
  assert.match(
    sql,
    /REFERENCING OLD TABLE AS prior_rows NEW TABLE AS changed_rows/,
  );
  assert.match(
    sql,
    /EXISTS \(SELECT 1 FROM changed_rows WHERE brand_key = 'mooyah'\)/,
  );
  assert.match(
    sql,
    /FROM prior_rows p WHERE p\.brand_key = 'mooyah'[\s\S]*FROM changed_rows c WHERE c\.brand_key = 'mooyah'[\s\S]*HAVING sum\(delta\) <> 0/,
  );
  assert.match(
    sql,
    /coalesce\(p\.dsr_included, false\) IS DISTINCT FROM coalesce\(c\.dsr_included, false\)/,
  );
  assert.match(sql, /p\.display_name IS DISTINCT FROM c\.display_name/);
  assert.doesNotMatch(sql, /\b(?:observed_at|run_id|comp)\b(?=\s*(?:,|=|IS))/);
});

test("multiple writes coalesce into a deferred revision increment with no grants to data writers", () => {
  assert.match(sql, /writer_xid xid8 PRIMARY KEY/);
  assert.match(
    sql,
    /VALUES \(pg_current_xact_id\(\)\) ON CONFLICT \(writer_xid\) DO NOTHING/,
  );
  assert.match(
    sql,
    /AFTER INSERT ON recipe_catalog\.price_revision_pending\s+DEFERRABLE INITIALLY DEFERRED FOR EACH ROW/,
  );
  assert.match(
    sql,
    /revision = revision \+ 1[\s\S]*DELETE FROM recipe_catalog\.price_revision_pending WHERE writer_xid = NEW\.writer_xid/,
  );
  assert.equal(
    sql.match(/SECURITY DEFINER SET search_path = pg_catalog, pg_temp/g)
      ?.length,
    2,
  );
  assert.equal(
    sql.match(/REVOKE ALL ON FUNCTION recipe_catalog\.\w+\(\) FROM PUBLIC/g)
      ?.length,
    2,
  );
  assert.doesNotMatch(sql, /\bGRANT\b/i);
});
