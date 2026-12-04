import assert from "node:assert/strict";
import test from "node:test";

import {
  filterProductMatchIngredients,
  productMatchReviewSummary,
  productMatchReviewKey,
  rebaseProductMatchReviewDrafts,
  safeProductMatchSourceUrl,
  sourceReferenceLabel,
} from "./productMatchReviewDisplay";
import type {
  CatalogProductMatch,
  CatalogProductMatchIngredient,
  CatalogProductMatchReviewDecision,
} from "./types";

function product(
  sku: string,
  decision: CatalogProductMatchReviewDecision | null = null,
  equivalent = false,
): CatalogProductMatch {
  return {
    productId: `product-${sku}`,
    supplier: sku.startsWith("00") ? "Shamrock Foods" : "Sysco",
    sku,
    name: `Purchased product ${sku}`,
    pack: "2 x 4 LB",
    mappingStatus: "accepted",
    matchKind: equivalent ? "ingredient_equivalent" : null,
    matchReason: "Reviewed product description and pack.",
    sourceRefs: [],
    review: {
      decision,
      notes: "",
      reviewedAt: null,
      reviewedBy: null,
      version: decision ? 1 : 0,
    },
    history: [],
  };
}

function ingredient(
  name: string,
  products: CatalogProductMatch[],
): CatalogProductMatchIngredient {
  return {
    ingredientId: name,
    sourceId: "1019",
    name,
    baseUnit: "oz",
    recipeCount: 3,
    products,
  };
}

test("unreviewed equivalents are shown before catalog-only matches, without promoting reviewed equivalents", () => {
  const ordinary = ingredient("A cheese", [product("510", null)]);
  const assumed = ingredient("Z chocolate", [product("0033107", null, true)]);
  const reviewed = ingredient("A reviewed ingredient", [
    product("002", "good", true),
  ]);
  const input = [ordinary, reviewed, assumed];
  const visible = filterProductMatchIngredients(input, "", "all");
  assert.deepEqual(
    visible.map((row) => row.name),
    ["Z chocolate", "A cheese", "A reviewed ingredient"],
  );
  assert.deepEqual(
    input.map((row) => row.name),
    ["A cheese", "A reviewed ingredient", "Z chocolate"],
  );
});

test("supplier and zero-prefixed SKU searches identify the specific linked product", () => {
  const row = ingredient("Chocolate flakes", [
    product("0033107"),
    product("5132234"),
  ]);
  const result = filterProductMatchIngredients(
    [row],
    "Shamrock 0033107",
    "all",
  );
  assert.equal(result.length, 1);
  assert.deepEqual(
    result[0].products.map((item) => item.sku),
    ["0033107"],
  );
  assert.equal(
    filterProductMatchIngredients([row], "Shamrock 5132234", "all").length,
    0,
  );
  assert.equal(
    filterProductMatchIngredients([row], "Chocolate flakes", "all")[0].products
      .length,
    2,
  );
});

test("review and equivalent filters preserve the individual per-product decisions", () => {
  const row = ingredient("Chocolate", [
    product("001", "good", true),
    product("002", "bad"),
    product("003", "unsure", true),
    product("004", null, true),
    product("005", null),
  ]);
  assert.deepEqual(
    filterProductMatchIngredients(
      [row],
      "",
      "unreviewed",
      true,
    )[0].products.map((item) => item.sku),
    ["004"],
  );
  assert.deepEqual(
    filterProductMatchIngredients([row], "", "bad")[0].products.map(
      (item) => item.sku,
    ),
    ["002"],
  );
  assert.deepEqual(productMatchReviewSummary([row]), {
    ingredients: 1,
    links: 5,
    good: 1,
    bad: 1,
    unsure: 1,
    unreviewed: 2,
    equivalent: 3,
  });
});

test("manufacturer and brand evidence can be searched without exposing unrelated products", () => {
  const source = product("001");
  source.purchaseEvidence = { manufacturer: "Saputo", brand: "Dairy mix" };
  const row = ingredient("Vanilla mix", [source, product("002")]);
  assert.deepEqual(
    filterProductMatchIngredients([row], "Saputo dairy", "all")[0].products.map(
      (item) => item.sku,
    ),
    ["001"],
  );
});

test("explicit refresh rebases stale review versions without losing the reviewer's choices or notes", () => {
  const saved = product("001", "good");
  saved.review.version = 3;
  saved.review.notes = "Another reviewer checked the label.";
  const row = ingredient("Cheese", [saved]);
  const key = productMatchReviewKey(row.ingredientId, saved.productId);
  const oldDraft = {
    decision: "bad" as const,
    notes: "My unsaved note after the conflict.",
    expectedVersion: 1,
  };
  const absentDraft = {
    decision: "unsure" as const,
    notes: "Keep this note if the link disappears from the response.",
    expectedVersion: 2,
  };
  const drafts = { [key]: oldDraft, "missing:link": absentDraft };
  const refreshed = rebaseProductMatchReviewDrafts(drafts, [row]);
  assert.deepEqual(refreshed[key], {
    decision: "bad",
    notes: "My unsaved note after the conflict.",
    expectedVersion: 3,
  });
  assert.deepEqual(refreshed["missing:link"], absentDraft);
  assert.equal(drafts[key].expectedVersion, 1);
  assert.equal(saved.review.notes, "Another reviewer checked the label.");
  assert.equal(
    filterProductMatchIngredients([row], "", "unreviewed", false, refreshed)[0]
      .products[0].sku,
    "001",
    "The retained draft remains visible after refresh changes the saved review status",
  );
  assert.equal(
    filterProductMatchIngredients([row], "", "unreviewed").length,
    0,
    "Reviewed products without unsaved drafts stay outside the unreviewed filter",
  );
});

test("source references are readable and unsafe local or executable links are never used", () => {
  assert.equal(
    sourceReferenceLabel({
      fileName: "scratch/cogs/mooyah/10.01.26 EXPORT.xlsx",
      row: 3743,
    }),
    "10.01.26 EXPORT.xlsx · row 3743",
  );
  assert.equal(
    sourceReferenceLabel({
      fileName: "path/Catalog.xlsx",
      row: 3743,
      label: "Row 3743",
    }),
    "Catalog.xlsx · row 3743",
  );
  assert.equal(
    sourceReferenceLabel({ fileName: "file.csv", label: "Original invoice" }),
    "Original invoice",
  );
  assert.equal(
    safeProductMatchSourceUrl("/api/recipe-catalog/mooyah/evidence/abc"),
    "/api/recipe-catalog/mooyah/evidence/abc",
  );
  assert.equal(
    safeProductMatchSourceUrl("https://example.com/product"),
    "https://example.com/product",
  );
  for (const value of [
    "javascript:alert(1)",
    "file:///Users/user/staging.env",
    "data:text/html,test",
    "//example.com/source",
    "/api/recipe-catalog/\\evil",
    "https://user:password@example.com/source",
    "scratch/cogs/file.csv",
  ])
    assert.equal(safeProductMatchSourceUrl(value), null, value);
});
