import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

interface PlumStore {
  store_key: string;
  store_code: string;
  site_id: number;
  franchise_id: number;
}

test("every MOOYAH ingestion candidate has one distinct host mapping", () => {
  const migration = readFileSync(
    resolve(__dirname, "0083_mooyah_plum_sales.sql"),
    "utf8",
  );
  const mappings: PlumStore[] = JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        "../../../plum_scraping/data/mooyah_sales_store_mapping.json",
      ),
      "utf8",
    ),
  );
  const storeKeys = mappings.map((store) => store.store_key);
  const siteIds = new Set(mappings.map((store) => store.site_id));
  const seededKeys = Array.from(
    migration.matchAll(/^\s*\('(\d+)', '/gm),
    (match) => match[1],
  );
  assert.equal(mappings.length, 17);
  assert.equal(new Set(storeKeys).size, mappings.length);
  assert.equal(siteIds.size, mappings.length);
  assert.deepEqual(seededKeys.sort(), storeKeys.sort());
  for (const store of mappings) {
    assert.match(store.store_key, /^[1-9]\d*$/);
    assert.match(store.store_code, /^\d+$/);
    assert.equal(Number(store.store_code), Number(store.store_key));
    assert.ok(Number.isSafeInteger(store.site_id) && store.site_id > 0);
    assert.ok(
      Number.isSafeInteger(store.franchise_id) && store.franchise_id > 0,
    );
  }
  // Preserve the report's padded code and both distinct Charlotte restaurants.
  assert.equal(
    mappings.find((store) => store.store_key === "353")?.store_code,
    "0353",
  );
  assert.equal(
    mappings.find((store) => store.store_key === "356")?.site_id,
    402,
  );
  assert.equal(
    mappings.find((store) => store.store_key === "338")?.site_id,
    192,
  );
  assert.equal(
    mappings.find((store) => store.store_key === "363")?.site_id,
    652,
  );
  for (const excluded of [12, 22, 562, 502, 653, 522, 552]) {
    assert.equal(
      siteIds.has(excluded),
      false,
      `Unexpected lab/ambiguous site ${excluded}`,
    );
  }
});
