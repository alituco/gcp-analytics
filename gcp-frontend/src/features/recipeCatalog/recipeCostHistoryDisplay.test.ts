import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptedComponentQuantity,
  recipeComponentQuantityLabel,
  fullRecipeCostHistoryMetric,
  recipeAtHistoryStore,
} from "./recipeCostHistoryDisplay";
import type {
  CatalogChartMonth,
  CatalogHistoricalCost,
  CatalogRecipe,
} from "./types";

const month: CatalogHistoricalCost = {
  month: "2025-01",
  asOf: "2025-01-31",
  total: null,
  knownSubtotal: 0.12,
  complete: false,
  pricedInputs: 1,
  requiredInputs: 5,
  storeCount: 53,
  missing: ["Turkey patty", "Bun", "Lettuce", "Tomato"],
  lines: [],
  componentCosts: [],
};

test("recipe table formats source and computed floating artifacts without changing custom quantity text", () => {
  assert.equal(
    recipeComponentQuantityLabel("35.270000000000003", "oz"),
    "35.27 oz",
  );
  assert.equal(recipeComponentQuantityLabel("0.0000125", "oz"), "0.0000125 oz");
  assert.equal(recipeComponentQuantityLabel("1 1/2", "PAN"), "1 1/2 PAN");
  assert.equal(recipeComponentQuantityLabel("0", "ea"), "0 ea");
  assert.equal(recipeComponentQuantityLabel(null, "oz"), "—");
  assert.equal(recipeComponentQuantityLabel("", "oz"), "—");
});

test("accepted serving quantities replace source display only when quantity and unit are both available", () => {
  const component = {
    componentId: "tea",
    cost: 1,
    knownSubtotal: 1,
    complete: true,
  };
  assert.deepEqual(
    acceptedComponentQuantity({
      ...component,
      recipeQuantity: "1",
      recipeUnit: "ea",
    }),
    { quantity: "1", unit: "ea" },
  );
  assert.deepEqual(
    acceptedComponentQuantity({
      ...component,
      recipeQuantity: "0",
      recipeUnit: "oz",
    }),
    { quantity: "0", unit: "oz" },
  );
  assert.equal(acceptedComponentQuantity(component), null);
  assert.equal(
    acceptedComponentQuantity({
      ...component,
      recipeQuantity: "1",
      recipeUnit: null,
    }),
    null,
  );
  assert.deepEqual(
    acceptedComponentQuantity({
      ...component,
      recipeQuantity: "35.270000000000003",
      recipeUnit: "oz",
    }),
    { quantity: "35.27", unit: "oz" },
  );
  assert.deepEqual(
    acceptedComponentQuantity({
      ...component,
      recipeQuantity: "0.0000125",
      recipeUnit: "oz",
    }),
    { quantity: "0.0000125", unit: "oz" },
  );
});

test("confirmed serving quantities retain raw, finished, and fractional head units", () => {
  const component = {
    componentId: "confirmed-serving",
    cost: 0.5,
    knownSubtotal: 0.5,
    complete: true,
    opsConfirmations: ["Ops confirmed this serving quantity."],
  };
  for (const [quantity, unit, label] of [
    ["2", "oz raw", "2 oz raw"],
    ["7", "oz raw", "7 oz raw"],
    ["1", "oz", "1 oz"],
    ["1/3", "head", "1/3 head"],
  ]) {
    const accepted = acceptedComponentQuantity({
      ...component,
      recipeQuantity: quantity,
      recipeUnit: unit,
    });
    assert.ok(accepted);
    assert.equal(
      recipeComponentQuantityLabel(accepted.quantity, accepted.unit),
      label,
    );
  }
});

test("accepted averages retain their value without an Ops warning", () => {
  const metric = fullRecipeCostHistoryMetric(
    [{ ...month, complete: true, total: 0.5, assumptions: ["Saved density"] }],
    "prep_batch",
  );
  assert.equal(metric.points[0].value, 0.5);
  assert.equal(metric.unit, "batch");
  assert.equal(
    fullRecipeCostHistoryMetric([month], "prep_batch", true).unit,
    "serving",
  );
  assert.equal(
    fullRecipeCostHistoryMetric([month], "listed_recipe_inputs", true).unit,
    "recipe",
  );
  assert.doesNotMatch(metric.points[0].description ?? "", /Ops pending/);
});

test("confirmation evidence follows its applied month and remains distinct from assumptions", () => {
  const confirmation = "Onion strings: 19 portions per prep; 1 oz per topping.";
  const metric = fullRecipeCostHistoryMetric(
    [
      {
        ...month,
        complete: true,
        total: 0.5,
        opsConfirmations: ["Ops confirmed: " + confirmation, confirmation],
        assumptions: ["Purchasing product equivalence still needs review."],
      },
      {
        ...month,
        month: "2025-02",
        complete: true,
        total: 0.4,
      },
      {
        ...month,
        month: "2025-03",
        opsConfirmations: [confirmation],
      },
    ],
    "listed_recipe_inputs",
  );
  assert.doesNotMatch(metric.points[0].description ?? "", /Ops confirmed/i);
  assert.equal(metric.points[0].description?.split(confirmation).length, 2);
  assert.ok(metric.points[0].description?.includes(confirmation));
  assert.doesNotMatch(metric.points[0].description ?? "", /Ops pending/);
  assert.doesNotMatch(
    metric.points[1].description ?? "",
    /Ops confirmed|19 portions|Ops pending/,
  );
  assert.match(metric.points[2].description ?? "", /^Incomplete:/);
  assert.ok(metric.points[2].description?.includes(confirmation));
});

test("a dressing subtotal never appears as a recipe total, even if an incomplete month has a total value", () => {
  const metric = fullRecipeCostHistoryMetric(
    [month, { ...month, month: "2025-02", total: 0.12 }],
    "listed_recipe_inputs",
  );
  assert.deepEqual(
    metric.points.map((point) => point.value),
    [null, null],
  );
  assert.equal(metric.preserveGaps, true);
});

test("complete totals, including zero, plot while incomplete months remain gaps", () => {
  const metric = fullRecipeCostHistoryMetric(
    [
      { ...month, complete: true, total: 1.8, pricedInputs: 5, missing: [] },
      { ...month, month: "2025-02" },
      {
        ...month,
        month: "2025-03",
        complete: true,
        total: 0,
        pricedInputs: 5,
        missing: [],
      },
      { ...month, month: "2025-04", complete: true, total: null },
    ],
    "listed_recipe_inputs",
  );
  assert.deepEqual(
    metric.points.map((point) => point.value),
    [1.8, null, 0, null],
  );
  assert.deepEqual(
    metric.points.map((point) => point.date),
    ["2025-01-31", "2025-02-28", "2025-03-31", "2025-04-30"],
  );
  assert.match(
    metric.note ?? "",
    /latest available purchase prices at each month-end/i,
  );
  assert.match(metric.note ?? "", /Earlier prices carry forward/);
});

test("monthly records expose their actual purchase dates and carried-forward prices", () => {
  const line = {
    componentId: "ingredient-component",
    ingredientId: "ingredient",
    name: "Turkey",
    quantity: 1,
    unit: "ea",
    unitPrice: 1.8,
    cost: 1.8,
    priceStart: "2025-01-12",
    priceEnd: "2025-03-02",
    carriedForward: true,
  };
  const metric = fullRecipeCostHistoryMetric(
    [{ ...month, month: "2025-03", complete: true, total: 1.8, lines: [line] }],
    "listed_recipe_inputs",
  );
  assert.match(metric.points[0].description ?? "", /2025-01-12–2025-03-02/);
  assert.match(
    metric.points[0].description ?? "",
    /Includes carried-forward prices/,
  );
});

test("partial-year history plots its actual October cutoff without future month-end dates", () => {
  const metric = fullRecipeCostHistoryMetric(
    [
      {
        ...month,
        month: "2026-09",
        asOf: "2026-09-30",
        complete: true,
        total: 1.8,
      },
      {
        ...month,
        month: "2026-10",
        asOf: "2026-10-22",
        complete: true,
        total: 1.9,
      },
    ],
    "listed_recipe_inputs",
  );
  assert.deepEqual(
    metric.points.map((point) => point.date),
    ["2026-09-30", "2026-10-22"],
  );
  assert.deepEqual(
    metric.points.map((point) => point.value),
    [1.8, 1.9],
  );
  assert.match(metric.note ?? "", /Earlier prices carry forward across years/);
  assert.doesNotMatch(metric.note ?? "", /2025|2026/);
});

test("a continuous recipe history includes earlier-year prices without a January reset", () => {
  const metric = fullRecipeCostHistoryMetric(
    [
      {
        ...month,
        month: "2025-12",
        asOf: "2025-12-31",
        complete: true,
        total: 1.8,
      },
      {
        ...month,
        month: "2026-01",
        asOf: "2026-01-31",
        complete: true,
        total: 1.8,
      },
      {
        ...month,
        month: "2026-10",
        asOf: "2026-10-22",
        complete: true,
        total: 1.9,
      },
    ],
    "listed_recipe_inputs",
  );
  assert.deepEqual(
    metric.points.map((point) => point.date),
    ["2025-12-31", "2026-01-31", "2026-10-22"],
  );
  assert.deepEqual(
    metric.points.map((point) => point.value),
    [1.8, 1.8, 1.9],
  );
  assert.match(metric.note ?? "", /carry forward across years/);
});

test("compact and itemized histories produce identical chart points, evidence, zero totals and gaps", () => {
  const complete: CatalogChartMonth = {
    month: "2025-01",
    asOf: "2025-01-26",
    complete: true,
    total: 0,
    knownSubtotal: 0,
    pricedInputs: 2,
    missing: [],
    opsConfirmations: ["Ops confirmed: 2 oz of sauce."],
    priceStart: "2024-12-11",
    priceEnd: "2025-01-11",
    carriedForward: true,
  };
  const incomplete: CatalogChartMonth = {
    month: "2025-02",
    asOf: "2025-02-14",
    complete: false,
    total: null,
    knownSubtotal: 0.42,
    pricedInputs: 1,
    missing: ["Bun"],
    opsConfirmations: ["1 portion"],
  };
  const line = {
    componentId: "a",
    ingredientId: "sauce",
    name: "Sauce",
    quantity: 1,
    unit: "oz",
    unitPrice: 0,
    cost: 0,
  };
  const legacy: CatalogHistoricalCost = {
    ...month,
    asOf: complete.asOf,
    complete: true,
    total: 0,
    knownSubtotal: 0,
    pricedInputs: 2,
    missing: [],
    opsConfirmations: complete.opsConfirmations,
    lines: [
      { ...line, priceStart: "2025-01-11", priceEnd: "2025-01-11" },
      {
        ...line,
        priceStart: "2024-12-11",
        priceEnd: "2024-12-13",
        carriedForward: true,
      },
      { ...line, cost: null, priceStart: "2024-01-01", priceEnd: "2025-01-31" },
    ],
  };
  const compact = fullRecipeCostHistoryMetric(
    [complete, incomplete],
    "prep_batch",
    true,
  );
  assert.deepEqual(
    compact,
    fullRecipeCostHistoryMetric(
      [legacy, { ...month, ...incomplete }],
      "prep_batch",
      true,
    ),
  );
  assert.deepEqual(
    compact.points.map((p) => p.value),
    [0, null],
  );
  assert.match(
    compact.points[0].description!,
    /2024-12-11–2025-01-11.*carried-forward.*2 oz/,
  );
  assert.match(compact.points[1].description!, /Incomplete: Bun.*1 portion/);
});

test("switching history stores reuses only authorized scopes with complete summary data", () => {
  const recipe: CatalogRecipe = {
    recipeId: "recipe",
    sourceId: "147",
    name: "Burger",
    recipeType: "menu",
    category: null,
    componentCount: 1,
    components: [],
    source: { system: "workbook", fileName: null, importedAt: null },
    currentCosts: {
      year: null,
      basis: "latest_available_purchase_prices",
      scope: "listed_recipe_inputs",
      sourceLoaded: true,
      assumptions: [],
      stores: ["123", "220", "345"],
      costLocations: [
        { locationId: "123", name: "North" },
        { locationId: "220", name: "West" },
      ],
      selectedLocationId: null,
      histories: [null, "123", "345"].map((storeId) => ({
        storeId,
        months: [],
        summary: month,
      })),
    },
  };
  const local = recipeAtHistoryStore(recipe, "123");
  assert.equal(local?.currentCosts?.selectedLocationId, "123");
  assert.equal(local?.currentCosts?.histories, recipe.currentCosts?.histories);
  assert.equal(recipe.currentCosts?.selectedLocationId, null);
  assert.equal(
    recipeAtHistoryStore(local!, null)?.currentCosts?.selectedLocationId,
    null,
  );
  assert.equal(
    recipeAtHistoryStore(recipe, "220"),
    null,
    "no summary for this store",
  );
  assert.equal(
    recipeAtHistoryStore(recipe, "345"),
    null,
    "store is not in the permitted list",
  );
  assert.equal(recipeAtHistoryStore(recipe, "alias"), null);
  assert.equal(
    recipeAtHistoryStore({ ...recipe, currentCosts: null }, "123"),
    null,
  );
  assert.equal(recipeAtHistoryStore(undefined, null), null);
});
