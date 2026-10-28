import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptedComponentQuantity,
  recipeComponentQuantityLabel,
  componentCostAssumptions,
  fullRecipeCostHistoryMetric,
} from "./recipeCostHistoryDisplay";
import type { CatalogCostLine, CatalogRecipeCostHistory } from "./types";

type Month = CatalogRecipeCostHistory["histories"][number]["months"][number];
const month: Month = {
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

test("selected cost evidence replaces stale saved assumptions and preserves applied portions", () => {
  const saved = {
    assumptionBased: true,
    assumptions: ["Unused store 141 assumption"],
  } as CatalogCostLine;
  const current = {
    componentId: "mix",
    complete: true,
    cost: 0.5,
    knownSubtotal: 0.5,
    assumptions: ["Saved density", "Saved portion"],
  };
  assert.deepEqual(componentCostAssumptions(current, saved), {
    assumptionBased: true,
    assumptions: ["Saved density", "Saved portion"],
  });
  assert.deepEqual(
    componentCostAssumptions({ ...current, assumptions: [] }, saved),
    { assumptionBased: false, assumptions: [] },
  );
  assert.deepEqual(componentCostAssumptions(undefined, saved), {
    assumptionBased: true,
    assumptions: ["Unused store 141 assumption"],
  });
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
  assert.match(metric.points[0].description ?? "", /Assumption — Ops pending/);
});

test("confirmation evidence follows its applied month and remains distinct from assumptions", () => {
  const confirmation = "Onion strings: 19 portions per prep; 1 oz per topping.";
  const metric = fullRecipeCostHistoryMetric(
    [
      {
        ...month,
        complete: true,
        total: 0.5,
        opsConfirmations: [confirmation],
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
  assert.match(metric.points[0].description ?? "", /Ops confirmed/);
  assert.ok(metric.points[0].description?.includes(confirmation));
  assert.match(metric.points[0].description ?? "", /Assumption — Ops pending/);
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
