import assert from "node:assert/strict";
import test from "node:test";
import {
  nestedPrepBatchReference,
  recipeHistoryUnavailableMessage,
} from "./nestedRecipeCostDisplay";
import type {
  CatalogComponent,
  CatalogCostSummary,
  CatalogHistoricalCost,
  CatalogRecipeCostHistory,
  CatalogRecipeSummary,
} from "./types";

const component: CatalogComponent = {
  componentId: "sauce-serving",
  position: 1,
  componentType: "recipe",
  quantity: "1",
  unit: "BOTTLE",
  recipe: {
    recipeId: "sauce-prep",
    sourceId: "2044",
    name: "SPICY RANCH BOTTLE",
    recipeType: "prep",
  },
};
const blocked = {
  componentId: component.componentId,
  complete: false,
  cost: null,
  knownSubtotal: null,
  missingReason: "Portion conversion needed",
};
const childCost: CatalogCostSummary = {
  runId: "purchase-history-all-active",
  status: "good_estimate",
  complete: true,
  total: "2.439",
  knownSubtotal: "2.439",
  scope: "prep_batch",
  purchaseStart: "2026-10-01",
  purchaseEnd: "2026-10-22",
  storeId: null,
  basis: "latest_available_purchase_prices",
  asOf: "2026-10-22",
};
const child: CatalogRecipeSummary = {
  recipeId: "sauce-prep",
  sourceId: "2044",
  name: "SPICY RANCH BOTTLE",
  recipeType: "prep",
  category: null,
  componentCount: 3,
  cost: childCost,
};
function history(components = [blocked]): CatalogRecipeCostHistory {
  const summary: CatalogHistoricalCost = {
    month: "2026-10",
    asOf: "2026-10-22",
    total: null,
    knownSubtotal: 3,
    complete: false,
    pricedInputs: 3,
    requiredInputs: 4,
    storeCount: 3,
    missing: ["SPICY RANCH: prep serving/yield conversion missing"],
    lines: [],
    componentCosts: components,
  };
  return {
    year: null,
    basis: "latest_available_purchase_prices",
    asOf: "2026-10-22",
    sourceLoaded: true,
    scope: "listed_recipe_inputs",
    assumptions: [],
    stores: [],
    histories: [{ storeId: null, summary, months: [summary] }],
  };
}

test("an unresolved serving can display its known prep batch as separate context", () => {
  assert.equal(
    nestedPrepBatchReference(component, blocked, child, history(), null),
    2.439,
  );
  assert.equal(blocked.cost, null);
  assert.equal(history().histories[0].summary.total, null);
  assert.equal(
    nestedPrepBatchReference(
      component,
      blocked,
      { ...child, cost: { ...childCost, total: "0" } },
      history(),
      null,
    ),
    0,
  );
});

test("prep batch context never substitutes all-store or stale pricing into a selected-store serving", () => {
  assert.equal(
    nestedPrepBatchReference(component, blocked, child, history(), "356"),
    null,
  );
  for (const cost of [
    { ...childCost, storeId: "356" },
    { ...childCost, storeId: undefined },
    { ...childCost, asOf: "2025-12-31" },
    { ...childCost, asOf: undefined },
    { ...childCost, basis: "latest_available_2025_prices" },
    { ...childCost, complete: false },
    { ...childCost, total: null },
    { ...childCost, total: "" },
    { ...childCost, total: "NaN" },
    { ...childCost, total: "-1" },
    { ...childCost, scope: "menu_inputs" as const },
  ])
    assert.equal(
      nestedPrepBatchReference(
        component,
        blocked,
        { ...child, cost },
        history(),
        null,
      ),
      null,
    );
  assert.equal(
    nestedPrepBatchReference(
      component,
      blocked,
      child,
      { ...history(), asOf: null },
      null,
    ),
    null,
  );
});

test("batch references require the exact blocked child prep and never appear for actual missing prices", () => {
  assert.equal(
    nestedPrepBatchReference(component, blocked, undefined, history(), null),
    null,
  );
  assert.equal(
    nestedPrepBatchReference(
      component,
      blocked,
      { ...child, recipeId: "another-prep" },
      history(),
      null,
    ),
    null,
  );
  assert.equal(
    nestedPrepBatchReference(
      component,
      blocked,
      { ...child, recipeType: "menu" },
      history(),
      null,
    ),
    null,
  );
  assert.equal(
    nestedPrepBatchReference(
      component,
      { ...blocked, missingReason: "No linked purchase price" },
      child,
      history(),
      null,
    ),
    null,
  );
  assert.equal(
    nestedPrepBatchReference(
      component,
      { ...blocked, complete: true },
      child,
      history(),
      null,
    ),
    null,
  );
  assert.equal(
    nestedPrepBatchReference(
      { ...component, componentType: "ingredient" },
      blocked,
      child,
      history(),
      null,
    ),
    null,
  );
});

test("unavailable history copy separates serving conversions from missing purchase prices", () => {
  assert.equal(
    recipeHistoryUnavailableMessage(history(), null),
    "Full recipe history unavailable: serving amounts or prep yields still need confirmation.",
  );
  const missingPrice = {
    ...blocked,
    componentId: "other",
    missingReason: "No linked purchase price",
  };
  assert.equal(
    recipeHistoryUnavailableMessage(history([missingPrice]), null),
    "Full recipe history unavailable: some linked purchase prices are missing.",
  );
  assert.equal(
    recipeHistoryUnavailableMessage(history([blocked, missingPrice]), null),
    "Full recipe history unavailable: some purchase prices and serving or yield conversions are still missing.",
  );
  assert.equal(
    recipeHistoryUnavailableMessage(
      { ...history(), sourceLoaded: false },
      null,
    ),
    "Purchase history has not been loaded yet.",
  );
  assert.equal(
    recipeHistoryUnavailableMessage(history(), "356"),
    "Full recipe history unavailable for this store.",
  );
});
