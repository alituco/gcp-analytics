import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import { loadScopedPattyPurchases } from "./recipeCatalogScopedPattyPurchases.repo";

test("scoped beef recovery checks rejected matches by ingredient and supplier SKU even for unmatched purchase rows", async (t) => {
  const ingredientId = "00000000-0000-4000-8000-000000000001";
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.equal(values[0], "mooyah");
    assert.deepEqual(values[1], ["active-import"]);
    assert.equal(values[4], ingredientId);
    assert.match(sql, /FROM recipe_catalog\.product_match_reviews review/);
    assert.match(
      sql,
      /review\.ingredient_id=\$5::uuid AND review\.decision='bad'/,
    );
    assert.match(
      sql,
      /reviewed_product\.supplier=o\.supplier AND reviewed_product\.sku=o\.sku/,
    );
    assert.doesNotMatch(sql, /review\.product_id=o\.product_id/);
    assert.match(
      sql,
      /o\.status='eligible' OR \(\(imported\.parser_version NOT LIKE 'mooyah-incremental-%'/,
    );
    return {
      rows: [
        {
          date: "2026-01-10",
          store_id: "340",
          sku: "7236418",
          supplier: "Sysco",
          dc: "SYSCO NORTH TEXAS",
          pack: "54 x 4 OZ",
          status: "unmatched_product",
          spend: "54",
          cases: "1",
          reported_case_price: "54",
          description: "BEEF PATTY 80/20 RND FRSH",
          upc: "10889356130879",
        },
      ],
    };
  });
  const purchases = await loadScopedPattyPurchases(
    "mooyah",
    ["active-import"],
    ingredientId,
  );
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0].ingredient_id, ingredientId);
  assert.equal(purchases[0].scoped_patty_sku, "7236418");
});

test("a filtered scoped purchase never falls back to a stored whole-patty reference price", async (t) => {
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  assert.deepEqual(
    await loadScopedPattyPurchases("mooyah", ["active-import"], "beef"),
    [],
  );
});
