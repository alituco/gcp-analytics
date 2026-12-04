import assert from "node:assert/strict";
import test from "node:test";

import {
  componentQuantity,
  costAmount,
  costLineAmount,
  costingNotes,
  costingQuantityDiffers,
  costStatusLabel,
  costTier,
  filterCatalogRecipes,
  parseCatalogId,
  parseCostLocation,
  recipeTypeLabel,
} from "./catalogDisplay";
import type { CatalogCostSummary, CatalogRecipeSummary } from "./types";

const recipes: CatalogRecipeSummary[] = [
  {
    recipeId: "internal-1",
    sourceId: "110",
    name: "Apple Sauce",
    recipeType: "menu",
    category: null,
    componentCount: 1,
  },
  {
    recipeId: "internal-2",
    sourceId: "2044",
    name: "Spicy Ranch",
    recipeType: "prep",
    category: "Sauces",
    componentCount: 2,
  },
  {
    recipeId: "internal-3",
    sourceId: "12",
    name: "Burger",
    recipeType: "menu",
    category: null,
    componentCount: 10,
  },
];

test("costing notes preserve measurements and estimate qualifications from older records", () => {
  assert.deepEqual(
    costingNotes([
      "Ops confirmed",
      "Operations confirmed for this product and pack",
      "Ops confirmed conversion: One pail yields 22 lb.",
      "One pail yields 22 lb.",
      "Ops confirmed ⅓ head for The Low Cal.",
      "Assumption — Ops pending: This is not an Ops-confirmed serving volume.",
      "The batch yield has not been confirmed by Operations.",
      "The recipe uses the portion Ops confirmed for The Low Cal.",
    ]),
    [
      "One pail yields 22 lb.",
      "Records show ⅓ head for The Low Cal.",
      "This is not a documented serving volume.",
      "The batch yield has not been documented.",
      "The recipe uses the portion documented for The Low Cal.",
    ],
  );
});

test("nested recipes retain menu, prep or unspecified source type", () => {
  assert.equal(recipeTypeLabel("menu"), "Menu recipe");
  assert.equal(recipeTypeLabel("prep"), "Prep recipe");
  assert.equal(recipeTypeLabel("recipe"), "Recipe");
});

test("recipe search uses workbook IDs, names and categories, never internal UUIDs", () => {
  assert.equal(
    filterCatalogRecipes(recipes, "#110", "all", "name", "asc")[0]?.name,
    "Apple Sauce",
  );
  assert.equal(
    filterCatalogRecipes(recipes, "  SPICY ", "prep", "name", "asc")[0]
      ?.sourceId,
    "2044",
  );
  assert.equal(
    filterCatalogRecipes(recipes, "sauces", "all", "name", "asc").length,
    1,
  );
  assert.equal(
    filterCatalogRecipes(recipes, "internal-1", "all", "name", "asc").length,
    0,
  );
  assert.equal(
    filterCatalogRecipes(recipes, "ranch", "menu", "name", "asc").length,
    0,
  );
});

test("recipe IDs and component counts sort numerically without changing source data", () => {
  assert.deepEqual(
    filterCatalogRecipes(recipes, "", "all", "sourceId", "asc").map(
      (recipe) => recipe.sourceId,
    ),
    ["12", "110", "2044"],
  );
  assert.deepEqual(
    filterCatalogRecipes(recipes, "", "all", "componentCount", "desc").map(
      (recipe) => recipe.componentCount,
    ),
    [10, 2, 1],
  );
  assert.equal(recipes[0].sourceId, "110");
});

test("ingredient sorting keeps unresolved counts last while cost loads", () => {
  const rows = [
    { ...recipes[2], componentCountPending: true },
    recipes[0],
    recipes[1],
  ];
  for (const direction of ["asc", "desc"] as const) {
    const sorted = filterCatalogRecipes(
      rows,
      "",
      "all",
      "componentCount",
      direction,
    );
    assert.equal(sorted.at(-1)?.recipeId, recipes[2].recipeId);
    assert.equal(sorted[0].componentCount, direction === "asc" ? 1 : 2);
  }
});

test("original quantity precision and custom units remain intact; unknown is never zero", () => {
  assert.equal(componentQuantity("0.062500", "BOTTLE"), "0.062500 BOTTLE");
  assert.equal(componentQuantity("1", "1/6 PAN"), "1 1/6 PAN");
  assert.equal(componentQuantity("0", "oz"), "0 oz");
  assert.equal(componentQuantity(null, "oz"), "—");
});

test("catalog navigation accepts one UUID and rejects source IDs or repeated query parameters", () => {
  assert.equal(
    parseCatalogId("A35F22E3-F2CD-55ED-A1FC-C147E43CE6CF"),
    "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf",
  );
  for (const value of [
    "110",
    "../ingredients/123",
    "",
    undefined,
    ["a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf"],
  ]) {
    assert.equal(parseCatalogId(value), null);
  }
});

const goodCost: CatalogCostSummary = {
  runId: "run-1",
  status: "good_estimate",
  complete: true,
  total: "0.52",
  knownSubtotal: "0.52",
  scope: "menu_inputs",
  purchaseStart: "2026-09-21",
  purchaseEnd: "2026-09-27",
};

test("complete costs stay ahead of incomplete recipes for every sort direction", () => {
  const rows: CatalogRecipeSummary[] = [
    { ...recipes[0], name: "A missing", cost: null },
    { ...recipes[1], name: "Z supported", cost: goodCost },
    {
      ...recipes[2],
      name: "B draft",
      cost: { ...goodCost, status: "needs_information" },
    },
    {
      ...recipes[0],
      recipeId: "partial",
      name: "C incomplete",
      cost: {
        ...goodCost,
        complete: false,
        total: null,
        knownSubtotal: "2.50",
        status: "needs_information",
      },
    },
  ];
  for (const key of ["name", "cost", "sourceId"] as const) {
    for (const direction of ["asc", "desc"] as const) {
      const sorted = filterCatalogRecipes(rows, "", "all", key, direction);
      assert.ok(sorted.slice(0, 2).every((row) => row.cost?.complete));
      assert.ok(
        sorted.slice(2).every((row) => !row.cost || !row.cost.complete),
      );
    }
  }
});

test("sorting uses only the selected location cost supplied for each recipe", () => {
  const firstStore = [
    { ...recipes[0], cost: goodCost },
    { ...recipes[1], cost: null },
  ];
  const secondStore = [
    { ...recipes[0], cost: null },
    { ...recipes[1], cost: { ...goodCost, total: "1.10" } },
  ];
  assert.equal(
    filterCatalogRecipes(firstStore, "", "all", "name", "asc")[0].name,
    "Apple Sauce",
  );
  assert.equal(
    filterCatalogRecipes(secondStore, "", "all", "name", "asc")[0].name,
    "Spicy Ranch",
  );
  assert.equal(costStatusLabel(secondStore[0].cost), "Cost unavailable");
});

test("unknown cost is distinct from zero; partial costs are not presented as recipe totals", () => {
  assert.equal(costAmount(null), "—");
  assert.equal(costAmount(undefined), "—");
  assert.equal(costAmount(""), "—");
  assert.equal(costAmount("0"), "$0.00");
  assert.equal(costAmount("0.524"), "$0.52");
  assert.equal(costStatusLabel(goodCost), null);
  assert.equal(
    costStatusLabel({ ...goodCost, complete: false, total: null }),
    "Incomplete cost",
  );
  assert.equal(
    costStatusLabel({ ...goodCost, status: "needs_information" }),
    null,
  );
});

test("accepted averages display and sort like other complete costs", () => {
  const assumption = { ...goodCost, assumptionBased: true };
  assert.equal(costStatusLabel(assumption), null);
  assert.equal(costTier(assumption), costTier(goodCost));
  assert.equal(
    costStatusLabel({ ...assumption, complete: false, total: null }),
    "Incomplete cost",
  );
  assert.ok(
    costTier({ ...assumption, complete: false, total: null }) >
      costTier(goodCost),
  );
  const rows = [
    { ...recipes[0], name: "A assumption", cost: assumption },
    { ...recipes[1], name: "Z supported", cost: goodCost },
  ];
  assert.equal(
    filterCatalogRecipes(rows, "", "all", "name", "asc")[0].name,
    "A assumption",
  );
});

test("partially priced nested prep is a known subtotal, never a complete or zero input cost", () => {
  assert.equal(
    costLineAmount({ cost: null, knownSubtotal: "0.062113" }),
    "Known subtotal $0.06",
  );
  assert.equal(
    costLineAmount({ cost: null, knownSubtotal: "0" }),
    "Known subtotal $0.00",
  );
  assert.equal(costLineAmount({ cost: null, knownSubtotal: null }), "—");
  assert.equal(costLineAmount({ cost: null }), "—");
  assert.equal(costLineAmount(undefined), "—");
  assert.equal(costLineAmount({ cost: "0", knownSubtotal: "0" }), "$0.00");
  assert.equal(
    costLineAmount({ cost: "1.25", knownSubtotal: "1.25" }),
    "$1.25",
  );
});

test("location state accepts a single store key and rejects repeated or malformed query values", () => {
  assert.equal(parseCostLocation("117"), "117");
  assert.equal(parseCostLocation("store-117"), "store-117");
  const purchasingLocation = "267887:MOOYAH BURGERS #356 ROCKWALL";
  assert.equal(parseCostLocation(purchasingLocation), purchasingLocation);
  for (const input of [
    ["117"],
    "../117",
    "",
    "  ",
    "a\nb",
    "a".repeat(161),
    null,
    undefined,
  ]) {
    assert.equal(parseCostLocation(input), null);
  }
});

test("inferred costing quantities are distinguished from source units without decimal-format noise", () => {
  assert.equal(costingQuantityDiffers("0.0625", "BOTTLE", "1", "fl oz"), true);
  assert.equal(costingQuantityDiffers("24", "oz", "24.000000", "OZ"), false);
  assert.equal(costingQuantityDiffers("0", "oz", "0.000000", "oz"), false);
  assert.equal(costingQuantityDiffers("1", "BOTTLE", null, null), false);
});
