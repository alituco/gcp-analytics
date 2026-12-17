import assert from "node:assert/strict";
import test from "node:test";
import { calculateRecipeCostHistory } from "../services/recipeCatalog/costing/recipeCostHistory";
import { isRecipeHistoryChart, recipeHistoryChart } from "./recipeHistoryChart";

function fixture(): Parameters<typeof recipeHistoryChart>[0] {
  const history = calculateRecipeCostHistory(
    "burger",
    [
      {
        id: "burger",
        sourceId: "5",
        kind: "menu",
        name: "Burger",
        components: ["beef", "bun"].map((id) => ({
          id,
          name: id,
          ingredientId: id,
          childId: null,
          quantity: id === "beef" ? "16" : "1",
          unit: id === "beef" ? "oz" : "ea",
        })),
      },
    ],
    [
      {
        ingredient_id: "beef",
        store_id: "A",
        spend: "40",
        cases: "1",
        pack: "2 x 5 LB",
        month: "2025-12",
        date: "2025-12-18",
      },
      {
        ingredient_id: "bun",
        store_id: "A",
        spend: "15",
        cases: "1",
        pack: "1 x 10 CT",
        month: "2026-01",
        date: "2026-01-09",
      },
    ],
    true,
    {
      storeIds: ["A", "B"],
      sourceStart: "2025-12-01",
      sourceEnd: "2026-01-12",
    },
  );
  return {
    ...history,
    definitionDate: "2026-01-15",
    runtimeComponents: [],
    costLocations: history.stores.map((id) => ({ locationId: id, name: id })),
    priceSource: {
      importId: null,
      importIds: ["one", "two"],
      sourceFile: null,
      sourceFiles: [],
      start: "2025-12-01",
      end: "2026-01-12",
      year: null,
      sources: [
        {
          id: "one",
          year: 2025,
          sourceFile: null,
          start: "2025-12-01",
          end: "2025-12-31",
        },
        {
          id: "two",
          year: 2026,
          sourceFile: null,
          start: "2026-01-01",
          end: "2026-01-12",
        },
      ],
    },
  };
}

test("only monthly details are projected, preserving incomplete costs, carry-forward and partial cutoffs", () => {
  const input = fixture();
  input.histories[1].months[1].opsConfirmations.push("Ops confirmed portion");
  const original = structuredClone(input);
  const chart = recipeHistoryChart(input);
  assert.deepEqual(input, original);
  const { histories, ...metadata } = chart;
  const { histories: full, ...source } = input;
  assert.deepEqual(metadata, source);
  assert.deepEqual(
    histories.map((h) => h.storeId),
    [null, "A", "B"],
  );
  for (const [i, h] of histories.entries())
    assert.deepEqual(h.summary, full[i].summary);
  assert.equal(histories[1].months[0].total, null);
  assert.equal(histories[1].months[0].knownSubtotal, 4);
  assert.deepEqual(histories[1].months[0].missing, full[1].months[0].missing);
  assert.deepEqual(histories[1].months[1], {
    month: "2026-01",
    asOf: "2026-01-12",
    total: 5.5,
    knownSubtotal: 5.5,
    complete: true,
    pricedInputs: 2,
    missing: [],
    opsConfirmations: ["Ops confirmed portion"],
    priceStart: "2025-12-18",
    priceEnd: "2026-01-09",
    carriedForward: true,
  });
  const gap = histories[2].months[1];
  assert.equal(gap.total, null);
  assert.equal(gap.knownSubtotal, null);
  assert.equal(gap.priceStart, null);
  assert.equal(gap.priceEnd, null);
  assert.equal(gap.carriedForward, false);
  assert(isRecipeHistoryChart(JSON.parse(JSON.stringify(chart))));
});

test("unpriced lines cannot contribute dates or carry-forward, but a zero cost is priced", () => {
  const input = fixture();
  const period = input.histories[0].months[1];
  period.lines[0].cost = null;
  period.lines[1].cost = 0;
  const month = recipeHistoryChart(input).histories[0].months[1];
  assert.equal(month.priceStart, "2026-01-09");
  assert.equal(month.priceEnd, "2026-01-09");
  assert.equal(month.carriedForward, false);
});

test("reject a malformed cached history or missing store before the detail panel uses it", () => {
  const input = fixture();
  const valid = recipeHistoryChart(input);
  const [all, a, b] = valid.histories;
  const [december] = all.months;
  for (const changed of [
    null,
    [],
    input,
    { ...valid, scope: "unknown" },
    { ...valid, sourceEnd: 20260112 },
    { ...valid, assumptions: null },
    { ...valid, basis: "unsupported" },
    { ...valid, histories: [all, b] },
    { ...valid, histories: [all, a, a] },
    { ...valid, histories: [{ ...all, summary: null }, a, b] },
    {
      ...valid,
      histories: [
        { ...all, summary: { ...all.summary, componentCosts: null } },
        a,
        b,
      ],
    },
    {
      ...valid,
      histories: [{ ...all, summary: { ...all.summary, lines: [null] } }, a, b],
    },
    ...[
      null,
      { ...december, missing: null },
      { ...december, knownSubtotal: "4.00" },
      { ...december, month: "invalid" },
      { ...december, opsConfirmations: [1] },
    ].map((month) => ({
      ...valid,
      histories: [{ ...all, months: [month] }, a, b],
    })),
  ])
    assert.equal(isRecipeHistoryChart(changed), false);
});
