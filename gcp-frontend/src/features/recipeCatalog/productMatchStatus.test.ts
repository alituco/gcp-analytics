import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CatalogProduct, CatalogProductDetail } from "./types";

// Node's server renderer has no CSS module loader. Stub styling only; render
// the actual product components so duplicate status blocks cannot pass unnoticed.
const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = (module) => {
  module.exports = {};
};
const { PurchasingProducts } =
  require("./CatalogProducts") as typeof import("./CatalogProducts");
const { CatalogProductDetail: ProductDetail } =
  require("./CatalogProductDetail") as typeof import("./CatalogProductDetail");
const { CostLineAssumptions } =
  require("./RecipeCostDetails") as typeof import("./RecipeCostDetails");
if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
else delete require.extensions[".css"];

const product: CatalogProduct = {
  productId: "supplier-product",
  supplier: "Sysco",
  sku: "123",
  name: "Vanilla mix",
  pack: "2 x 2.5 GAL",
  matchKind: "ingredient_equivalent",
  mappingStatus: "needs_review",
};
const renderProduct = (reviewDecision?: CatalogProduct["reviewDecision"]) =>
  renderToStaticMarkup(
    React.createElement(PurchasingProducts, {
      products: [{ ...product, reviewDecision }],
      onOpenProduct: () => {},
    }),
  );

test("saved approval wins over equivalent and needs-review flags in purchasing rows", () => {
  const html = renderProduct("good");
  assert.match(html, /Approved match/);
  assert.doesNotMatch(
    html,
    /Needs review|Ops review pending|Ingredient equivalent|Ops confirmed/,
  );
  assert.equal((html.match(/Approved match/g) ?? []).length, 1);
});

test("wrong matches remain excluded and uncertain equivalents still need review", () => {
  const bad = renderProduct("bad");
  assert.match(bad, /Wrong match · excluded from costs/);
  assert.doesNotMatch(bad, /Approved match|Needs review|Ops review pending/);
  for (const decision of [undefined, "unsure"] as const) {
    const html = renderProduct(decision);
    assert.match(html, /Needs review/);
    assert.doesNotMatch(html, /Approved match|Ops confirmed/);
  }
});

test("linked ingredient rows show the same saved approval on the product page", () => {
  const detail: CatalogProductDetail = {
    ...product,
    priceHistory: [],
    ingredients: [
      {
        ingredientId: "ingredient",
        sourceId: "1052",
        name: "Vanilla mix",
        mappingStatus: "needs_review",
        reviewDecision: "good",
      },
    ],
  };
  const html = renderToStaticMarkup(
    React.createElement(ProductDetail, {
      product: detail,
      onBack: () => {},
      backLabel: "Back",
      onOpenIngredient: () => {},
    }),
  );
  assert.match(html, /Approved match/);
  assert.doesNotMatch(html, /Needs review|Ops review pending|Ops confirmed/);
});

test("approving product identity keeps the assumption badge without expanded details", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(PurchasingProducts, {
        products: [{ ...product, reviewDecision: "good" }],
      }),
      React.createElement(CostLineAssumptions, {
        line: {
          assumptionBased: true,
          assumptions: ["Estimated mix density: 1.10 kg/L"],
        },
      }),
    ),
  );
  assert.match(html, /Approved match/);
  assert.match(html, /Assumption — Ops pending/);
  assert.doesNotMatch(html, /View assumption|Estimated mix density|<details/);
  assert.doesNotMatch(
    html,
    /Ingredient equivalent · Ops review pending|Ops confirmed/,
  );
});
