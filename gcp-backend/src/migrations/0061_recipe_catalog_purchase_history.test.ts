import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
const sql = readFileSync(
  path.join(__dirname, "0061_recipe_catalog_purchase_history.sql"),
  "utf8",
);
test("purchase observations retain immutable source provenance and exact brand/product identity", () => {
  assert.match(sql, /UNIQUE \(brand_key, import_id, source_row\)/);
  assert.match(
    sql,
    /FOREIGN KEY \(brand_key, product_id\) REFERENCES recipe_catalog.products \(brand_key, id\)/,
  );
  assert.match(sql, /source_sha256 text NOT NULL/);
  assert.match(sql, /raw_data jsonb NOT NULL/);
  assert.match(sql, /WHERE status = 'active'/);
  assert.match(sql, /spend > 0 AND cases > 0/);
  assert.match(sql, /spend IS NOT NULL AND cases IS NOT NULL/);
  assert.match(sql, /order_uom = 'CS'/);
  assert.doesNotMatch(
    sql,
    /invoice_id|ALTER TABLE public\.stores|UPDATE public/,
  );
});
