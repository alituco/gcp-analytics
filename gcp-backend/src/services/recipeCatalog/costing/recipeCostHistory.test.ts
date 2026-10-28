import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateRecipeCostHistory,
  physicalPack,
  physicalQuantity,
  prepFraction,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "./recipeCostHistory";
const line = (id: string, qty = "16", unit = "oz") => ({
  id,
  name: id,
  quantity: qty,
  unit,
  ingredientId: id,
  childId: null,
});
const root: HistoryRecipe = {
  id: "burger",
  sourceId: "5",
  name: "Burger",
  kind: "menu",
  components: [line("beef"), line("bun", "1", "ea")],
};
const buy = (
  ingredient_id: string,
  store_id: string,
  spend: string,
  cases: string,
  pack: string,
  month = "2025-01",
): MonthlyPurchase => ({ ingredient_id, store_id, spend, cases, pack, month });
const purchases = [
  buy("beef", "A", "80", "2", "2 x 5 LB"),
  buy("beef", "B", "150", "3", "4 x 40 OZ"),
  buy("bun", "A", "40", "2", "1 x 10 CT"),
  buy("bun", "B", "60", "3", "1 x 10 CT"),
];
test("reviewed count conversion prices buns and tomatoes without guessing weight-to-count", () => {
  const r = {
    ...root,
    components: [line("bun", "1", "ea"), line("tomato", "0.11", "ea")],
  };
  const ps = [
    {
      ...buy("bun", "A", "48", "1", "240 x 2.4 OZ"),
      costing_pack: "240 x 1 EA",
    },
    {
      ...buy("tomato", "A", "30", "1", "1 x 50 PK"),
      costing_pack: "50 x 1 EA",
      mapping_note: "Ingredient equivalent; Ops pending",
    },
    buy("tomato", "B", "100", "1", "1 x 20 LB"),
  ];
  const h = calculateRecipeCostHistory("burger", [r], ps, true);
  assert.equal(h.histories[0].summary.total, 0.266);
  assert.equal(h.histories[0].months[0].total, 0.266);
  assert.equal(h.histories.find((x) => x.storeId === "B")!.summary.total, null);
  assert.equal(
    h.histories.find((x) => x.storeId === "B")!.summary.lines[1].missingReason,
    "Portion conversion needed",
  );
  assert.deepEqual(h.assumptions, ["Ingredient equivalent; Ops pending"]);
});
test("supplier volume spellings normalize without treating weight ounces as fluid ounces", () => {
  assert.deepEqual(physicalPack("2 x .5 GL"), { unit: "fl oz", quantity: 128 });
  assert.deepEqual(physicalPack("9 x 0.5 GA"), {
    unit: "fl oz",
    quantity: 576,
  });
  assert.deepEqual(physicalPack("4 x 1 LT"), physicalPack("4 x 1 LTR"));
  assert.notDeepEqual(physicalPack("4 x 32 OZ"), physicalPack("4 x 32 FO"));
});
test("latest recipe prices sum ingredient quantity-weighted rates and isolate stores", () => {
  const result = calculateRecipeCostHistory("burger", [root], purchases, true, {
    year: 2025,
  });
  assert.equal(result.histories[0].months[0].total, 6.6);
  assert.equal(result.histories[1].months[0].total, 6);
  assert.equal(result.histories[2].months[0].total, 7);
  assert.deepEqual(result.stores, ["A", "B"]);
  assert.equal(result.histories[0].months[0].storeCount, 2);
  assert.equal(result.histories[0].months[1].total, 6.6);
  assert.equal(result.histories[0].months[1].knownSubtotal, 6.6);
  assert.equal(result.histories[0].months[1].carriedForward, true);
  assert.equal(result.histories[0].months[1].priceEnd, "2025-01-01");
});
test("missing inputs are not zero, and no other store fills a gap", () => {
  const result = calculateRecipeCostHistory(
    "burger",
    [root],
    purchases.filter((p) => !(p.ingredient_id === "bun" && p.store_id === "B")),
    true,
  );
  const b = result.histories.find((h) => h.storeId === "B")!.months[0];
  assert.equal(b.total, null);
  assert.equal(b.knownSubtotal, 5);
  assert.equal(b.pricedInputs, 1);
  assert.equal(b.requiredInputs, 2);
  assert.match(b.missing[0], /bun/);
});
test("weight and fluid volume stay distinct; counts cannot be guessed from a sized weight pack", () => {
  assert.deepEqual(physicalQuantity("16", "oz"), { unit: "lb", quantity: 1 });
  assert.deepEqual(physicalPack("4 x 1 GAL"), { unit: "fl oz", quantity: 512 });
  assert.equal(physicalPack("1 x PAN"), null);
  const r = {
    ...root,
    components: [line("mix", "16", "oz"), line("bun", "1", "ea")],
  };
  const result = calculateRecipeCostHistory(
    "burger",
    [r],
    [
      buy("mix", "A", "50", "1", "4 x 1 GAL"),
      buy("bun", "A", "50", "1", "240 x 2.4 OZ"),
    ],
    true,
  );
  assert.equal(result.histories[0].months[0].total, null);
  assert.equal(result.histories[0].months[0].knownSubtotal, null);
});
test("nested prep uses saved fraction once, propagates assumptions and detects cycles", () => {
  const prep: HistoryRecipe = {
    id: "prep",
    sourceId: "2047",
    name: "Prep",
    kind: "prep",
    components: [line("cheese", "40", "oz")],
  };
  const parent: HistoryRecipe = {
    ...root,
    components: [
      {
        ...line("prep", "2", "1/6 PAN"),
        ingredientId: null,
        childId: "prep",
        evidence: { allocationFraction: "0.05" },
      },
    ],
  };
  const result = calculateRecipeCostHistory(
    "burger",
    [parent, prep],
    [buy("cheese", "A", "40", "1", "1 x 10 LB")],
    true,
  );
  assert.equal(result.histories[0].months[0].total, 0.5);
  assert.equal(result.assumptions.length, 1);
  const cycle = {
    ...parent,
    components: [{ ...parent.components[0], childId: "burger" }],
  };
  assert.match(
    calculateRecipeCostHistory("burger", [cycle], [], true).histories[0].summary
      .missing[0],
    /cycle/,
  );
});
test("saved scoped inferred portion rules are replayed; arbitrary pan quantities are not batches", () => {
  const prep: HistoryRecipe = {
    id: "prep",
    sourceId: "2047",
    name: "Queso",
    kind: "prep",
    components: [line("cheese", "40", "oz")],
  };
  const c = {
    ...line("prep", "2", "1/6 PAN"),
    ingredientId: null,
    childId: "prep",
  };
  const parent = {
    ...root,
    components: [c],
    evidence: {
      inferredPortion: {
        id: "saved",
        prepId: "2047",
        sourceRecipeUnit: "1/6 PAN",
        acceptedBy: "User",
        weightOzPerRecipeUnit: "1",
        nominalBatchInputWeightOz: "40",
      },
    },
  };
  assert.equal(prepFraction(parent, c, prep)?.fraction, 0.05);
  assert.equal(prepFraction({ ...parent, evidence: {} }, c, prep), null);
  assert.equal(prepFraction(parent, { ...c, unit: "HOTEL PAN" }, prep), null);
  assert.equal(
    calculateRecipeCostHistory(
      "burger",
      [{ ...parent, evidence: {} }, prep],
      [],
      true,
    ).histories[0].summary.total,
    null,
  );
});

test("latest summary uses each product/store latest purchase, not monthly averages", () => {
  const result = calculateRecipeCostHistory(
    "burger",
    [root],
    [
      buy("beef", "A", "10", "1", "1 x 1 LB", "2025-01"),
      buy("beef", "A", "30", "3", "1 x 1 LB", "2025-02"),
      buy("bun", "A", "2", "1", "1 x 1 CT", "2025-01"),
      buy("bun", "A", "36", "9", "1 x 1 CT", "2025-02"),
      buy("beef", "B", "100", "10", "1 x 1 LB", "2025-03"),
      buy("bun", "B", "80", "10", "1 x 1 CT", "2025-03"),
    ],
    true,
  );
  const all = result.histories[0];
  assert.equal(all.summary.total, 10 + 116 / 19); // Latest A buns: $36/9; B: $80/10.
  const a = result.histories.find((scope) => scope.storeId === "A")!;
  assert.equal(a.summary.total, 14); // Latest February buns are $4 each.
  assert.notEqual(
    a.summary.total,
    (a.months[0].total! + a.months[1].total!) / 2,
  );
  assert.equal(a.summary.componentCosts[0].cost, 10);
  assert.equal(a.summary.componentCosts[1].cost, 4);
  assert.equal(a.summary.total, a.months.at(-1)!.total);
});

test("an explicitly selected year never borrows another year, store, or a saved cost", () => {
  const recipe = {
    ...root,
    evidence: { cost: 999 },
    components: root.components.map((c) => ({ ...c, evidence: { cost: 999 } })),
  };
  const source = [
    buy("beef", "A", "10", "1", "1 x 1 LB"),
    buy("bun", "B", "2", "1", "1 x 1 CT"),
    buy("bun", "A", "9", "1", "1 x 1 CT", "2026-09"),
  ];
  const result = calculateRecipeCostHistory("burger", [recipe], source, true, {
    year: 2025,
  });
  const a = result.histories.find((scope) => scope.storeId === "A")!.summary;
  assert.equal(a.total, null);
  assert.equal(a.knownSubtotal, 10);
  assert.equal(a.componentCosts[1].cost, null);
  assert.equal(a.pricedInputs, 1);
  assert.equal(a.requiredInputs, 2);
  assert.equal(
    calculateRecipeCostHistory("burger", [recipe], source, false).histories[0]
      .summary.total,
    null,
  );
});

test("nested ingredients retain direct component attribution and partial prep stays incomplete", () => {
  const parent = {
    ...root,
    components: [
      {
        ...line("prep-component", "1", "ea"),
        ingredientId: null,
        childId: "nested",
      },
    ],
  };
  const nested = {
    ...root,
    id: "nested",
    sourceId: "nested",
    components: [line("beef"), line("bun", "1", "ea")],
  };
  const result = calculateRecipeCostHistory(
    "burger",
    [parent, nested],
    [buy("beef", "A", "40", "1", "1 x 10 LB")],
    true,
  );
  const annual = result.histories[0].summary;
  assert.equal(annual.total, null);
  assert.deepEqual(
    annual.lines.map((line) => line.componentId),
    ["prep-component", "prep-component"],
  );
  assert.deepEqual(annual.componentCosts, [
    {
      componentId: "prep-component",
      recipeQuantity: null,
      recipeUnit: null,
      missingReason: "No linked purchase price",
      cost: null,
      knownSubtotal: 4,
      complete: false,
      priceStart: "2025-01-01",
      priceEnd: "2025-01-01",
      carriedForward: false,
      assumptions: [],
      opsConfirmations: [],
    },
  ]);
  const summarized = calculateRecipeCostHistory(
    "burger",
    [parent, nested],
    [buy("beef", "A", "40", "1", "1 x 10 LB")],
    true,
    { summaryOnly: true },
  );
  assert.deepEqual(summarized.histories[0].summary, annual);
  assert.deepEqual(summarized.histories[0].months, []);
});

test("saved density conversion prices 2025 portions and marks only the costs using it", () => {
  const recipe = { ...root, components: [line("mix", "8", "oz")] };
  const conversion = "Assumption — Ops pending: use saved vanilla mix density";
  const result = calculateRecipeCostHistory(
    "burger",
    [recipe],
    [
      {
        ...buy("mix", "A", "50", "1", "5 x 1 GAL"),
        costing_pack: "1 x 50 LB",
        conversion_reason: conversion,
      },
      {
        ...buy("mix", "B", "20", "1", "1 x 10 LB"),
        costing_pack: "10 x 1 LB",
        conversion_reason: "Equivalent explicit weight pack; no inference",
      },
      {
        ...buy("mix", "A", "999", "1", "5 x 1 GAL", "2026-01"),
        costing_pack: "1 x 50 LB",
        conversion_reason: "Future conversion must not leak",
      },
      {
        ...buy("mix", "C", "80", "1", "5 x 1 GAL"),
        conversion_reason: "No authorized weight conversion",
      },
    ],
    true,
    { year: 2025 },
  );
  const a = result.histories.find((scope) => scope.storeId === "A")!;
  const b = result.histories.find((scope) => scope.storeId === "B")!;
  const c = result.histories.find((scope) => scope.storeId === "C")!;
  assert.equal(a.summary.total, 0.5);
  assert.equal(a.summary.componentCosts[0].cost, 0.5);
  assert.equal(a.months[11].total, 0.5);
  assert.deepEqual(a.summary.assumptions, [conversion]);
  assert.deepEqual(a.summary.componentCosts[0].assumptions, [conversion]);
  assert.deepEqual(a.months[0].lines[0].assumptions, [conversion]);
  assert.equal(b.summary.total, 1);
  assert.deepEqual(b.summary.assumptions, []);
  assert.equal(c.summary.total, null);
  assert.deepEqual(c.summary.assumptions, []);
  assert.deepEqual(result.assumptions, [conversion]);
});

test("January prices carry into March, new same-store prices replace them, and future/2024 prices never leak", () => {
  const recipe = { ...root, components: [line("beef")] };
  const dated = (
    date: string,
    store_id: string,
    spend: string,
    cases = "1",
    product_id = "same-product",
  ) => ({
    ...buy("beef", store_id, spend, cases, "1 x 10 LB", date.slice(0, 7)),
    date,
    product_id,
  });
  const result = calculateRecipeCostHistory(
    "burger",
    [recipe],
    [
      dated("2024-12-30", "A", "1"),
      dated("2025-01-15", "A", "40"),
      dated("2025-04-02", "A", "60"),
      dated("2026-01-01", "A", "999"),
      dated("2025-02-10", "B", "100", "2"),
      dated("2025-02-10", "B", "50", "1"), // same-day records aggregate
      dated("2025-02-20", "B", "80", "1", "another-product"),
    ],
    true,
    { year: 2025 },
  );
  const a = result.histories.find((scope) => scope.storeId === "A")!;
  assert.equal(a.months[0].total, 4);
  assert.equal(a.months[2].total, 4);
  assert.equal(a.months[2].lines[0].priceEnd, "2025-01-15");
  assert.equal(a.months[2].carriedForward, true);
  assert.equal(a.months[3].total, 6);
  assert.equal(a.months[3].carriedForward, false);
  assert.equal(a.summary.total, 6);
  const all = result.histories[0];
  assert.equal(all.months[0].total, 4); // B's February purchase is not backfilled.
  assert.equal(all.months[2].total, (40 + 150 + 80) / (10 + 30 + 10));
  assert.equal(all.summary.total, (60 + 150 + 80) / (10 + 30 + 10));
  assert.equal(all.months[2].priceStart, "2025-01-15");
  assert.equal(all.months[2].priceEnd, "2025-02-20");
});

test("selected year isolates prices and stops monthly history at the imported cutoff", () => {
  const recipe = { ...root, components: [line("beef")] };
  const source = [
    buy("beef", "A", "10", "1", "1 x 1 LB", "2025-12"),
    {
      ...buy("beef", "A", "20", "1", "1 x 1 LB", "2026-01"),
      date: "2026-01-12",
    },
    {
      ...buy("beef", "A", "30", "1", "1 x 1 LB", "2026-10"),
      date: "2026-10-22",
    },
    {
      ...buy("beef", "A", "99", "1", "1 x 1 LB", "2026-10"),
      date: "2026-10-23",
    },
    buy("beef", "A", "100", "1", "1 x 1 LB", "2026-11"),
  ];
  const current = calculateRecipeCostHistory("burger", [recipe], source, true, {
    year: 2026,
    sourceStart: "2026-01-01",
    sourceEnd: "2026-10-22",
  });
  assert.equal(current.year, 2026);
  assert.equal(current.basis, "latest_available_2026_prices");
  assert.equal(current.asOf, "2026-10-22");
  assert.equal(current.histories[0].summary.total, 30);
  assert.equal(current.histories[0].months.length, 10);
  assert.equal(current.histories[0].months[0].total, 20);
  assert.equal(current.histories[0].months[9].asOf, "2026-10-22");
  assert.equal(current.histories[0].months[9].total, 30);
  const previous = calculateRecipeCostHistory(
    "burger",
    [recipe],
    source,
    true,
    { year: 2025 },
  );
  assert.equal(previous.histories[0].summary.total, 10);
  assert.equal(previous.histories[0].months.length, 12);
  const missing = calculateRecipeCostHistory(
    "burger",
    [recipe],
    source.slice(0, 1),
    true,
    {
      year: 2026,
      sourceEnd: "2026-10-22",
    },
  );
  assert.equal(missing.histories[0].summary.total, null);
  assert.match(
    missing.histories[0].summary.missing[0],
    /No linked 2026 purchase price/,
  );
});

test("latest prices carry across January and keep older ingredients until replaced", () => {
  const source = [
    {
      ...buy("beef", "A", "40", "1", "1 x 10 LB", "2025-12"),
      date: "2025-12-12",
      product_id: "beef-product",
    },
    {
      ...buy("bun", "A", "20", "1", "1 x 10 CT", "2025-12"),
      date: "2025-12-15",
      product_id: "bun-product",
    },
    {
      ...buy("beef", "A", "60", "1", "1 x 10 LB", "2026-01"),
      date: "2026-01-05",
      product_id: "beef-product",
    },
    {
      ...buy("beef", "A", "80", "1", "1 x 10 LB", "2026-10"),
      date: "2026-10-22",
      product_id: "beef-product",
    },
    {
      ...buy("beef", "A", "999", "1", "1 x 10 LB", "2026-10"),
      date: "2026-10-23",
      product_id: "beef-product",
    },
    buy("bun", "A", "999", "1", "1 x 10 CT", "2026-11"),
  ];
  const result = calculateRecipeCostHistory("burger", [root], source, true, {
    sourceStart: "2025-01-01",
    sourceEnd: "2026-10-22",
  });
  assert.equal(result.year, null);
  assert.equal(result.basis, "latest_available_purchase_prices");
  assert.equal(result.asOf, "2026-10-22");
  assert.equal(result.sourceStart, "2025-01-01");
  assert.equal(result.sourceEnd, "2026-10-22");
  const all = result.histories[0];
  assert.equal(all.months.length, 22);
  assert.equal(all.months[0].month, "2025-01");
  assert.equal(all.months[0].total, null); // No purchase is backfilled.
  assert.equal(all.months[11].total, 6);
  assert.equal(all.months[12].month, "2026-01");
  assert.equal(all.months[12].total, 8); // $6 beef plus the latest $2 bun.
  assert.equal(all.months[12].lines[1].priceEnd, "2025-12-15");
  assert.equal(all.months[12].lines[1].carriedForward, true);
  assert.equal(all.months[21].month, "2026-10");
  assert.equal(all.months[21].asOf, "2026-10-22");
  assert.equal(all.months[21].total, 10);
  assert.equal(all.summary.total, 10);
  assert.deepEqual(
    all.summary.componentCosts.map((c) => c.cost),
    [8, 2],
  );
  assert.equal(
    all.summary.componentCosts.reduce((sum, c) => sum + c.cost!, 0),
    all.summary.total,
  );
  assert.equal(all.summary.priceStart, "2025-12-15");
  assert.equal(all.summary.priceEnd, "2026-10-22");
  assert.ok(
    all.months.every((month) =>
      month.lines.every(
        (input) => !input.priceEnd || input.priceEnd <= month.asOf!,
      ),
    ),
  );
  const currentYearOnly = calculateRecipeCostHistory(
    "burger",
    [root],
    source,
    true,
    {
      year: 2026,
      sourceEnd: "2026-10-22",
    },
  );
  assert.equal(currentYearOnly.histories[0].summary.total, null);
  assert.equal(currentYearOnly.histories[0].summary.knownSubtotal, 8);
});

test("unbounded latest history derives its dates from observations without assuming a year", () => {
  const recipe = { ...root, components: [line("beef")] };
  const result = calculateRecipeCostHistory(
    "burger",
    [recipe],
    [
      {
        ...buy("beef", "A", "40", "1", "1 x 10 LB", "2024-12"),
        date: "2024-12-20",
      },
      {
        ...buy("beef", "A", "70", "1", "1 x 10 LB", "2026-03"),
        date: "2026-03-04",
      },
      {
        ...buy("beef", "A", "99", "1", "1 x 10 LB", "2026-13"),
        date: "2026-13-02",
      },
    ],
    true,
  );
  assert.equal(result.sourceStart, "2024-12-20");
  assert.equal(result.sourceEnd, "2026-03-04");
  assert.equal(result.asOf, "2026-03-04");
  assert.equal(result.histories[0].months.length, 16);
  assert.equal(result.histories[0].months[1].total, 4);
  assert.equal(result.histories[0].summary.total, 7);
});

test("no purchase source leaves dates and cost unknown instead of inventing a year", () => {
  const result = calculateRecipeCostHistory("burger", [root], [], false);
  assert.equal(result.year, null);
  assert.equal(result.sourceStart, null);
  assert.equal(result.sourceEnd, null);
  assert.equal(result.asOf, null);
  assert.equal(result.histories[0].summary.total, null);
  assert.deepEqual(result.histories[0].months, []);
  assert.ok(
    result.histories[0].summary.missing.every(
      (reason) => !reason.includes("null"),
    ),
  );
});

test("known source bounds skip unrelated purchase dates while preserving costs", () => {
  const unrelated: MonthlyPurchase = {
    ...buy("unrelated", "B", "999", "1", "1 x 1 LB"),
    get date(): string {
      throw new Error(
        "Unrelated dates need not be parsed when bounds are known",
      );
    },
  };
  const result = calculateRecipeCostHistory(
    "burger",
    [root],
    [unrelated, ...purchases],
    true,
    {
      sourceStart: "2025-01-01",
      sourceEnd: "2026-10-22",
    },
  );
  assert.equal(result.histories[0].summary.total, 6.6);
  assert.equal(result.histories[0].months.length, 22);
  assert.equal(result.sourceStart, "2025-01-01");
  assert.equal(result.sourceEnd, "2026-10-22");
});

test("missing source bounds still derive from all valid observed dates, including unrelated ingredients", () => {
  const source = [
    ...purchases,
    {
      ...buy("unrelated", "B", "1", "1", "1 x 1 LB", "2024-12"),
      date: "2024-12-12",
    },
    {
      ...buy("unrelated", "B", "1", "1", "1 x 1 LB", "2026-10"),
      date: "2026-10-22",
    },
    {
      ...buy("unrelated", "B", "1", "1", "1 x 1 LB", "2026-13"),
      date: "2026-13-01",
    },
  ];
  const inferred = calculateRecipeCostHistory("burger", [root], source, true);
  const bounded = calculateRecipeCostHistory("burger", [root], source, true, {
    sourceStart: "2024-12-12",
    sourceEnd: "2026-10-22",
  });
  assert.deepEqual(inferred, bounded);
  assert.equal(inferred.histories[0].months.length, 23);
  const partial = calculateRecipeCostHistory("burger", [root], source, true, {
    sourceStart: "2025-01-01",
  });
  assert.equal(partial.sourceEnd, "2026-10-22");
  assert.equal(partial.histories[0].summary.total, 6.6);
});

test("confirmed purchase conversion provenance reaches lines, components and summaries only when used", () => {
  const recipe = { ...root, components: [line("pickle", "0.35", "oz")] };
  const confirmation =
    "Ops confirmed: the exact reviewed five-gallon pickle pail contains 22 lb usable pickles";
  const estimate =
    "Assumption — Ops pending: use the reviewed equivalent five-gallon pail yield";
  const history = calculateRecipeCostHistory(
    "burger",
    [recipe],
    [
      {
        ...buy("pickle", "A", "44", "1", "1 x 5 GAL"),
        costing_pack: "1 x 22 LB",
        conversion_confirmation: confirmation,
      },
      {
        ...buy("pickle", "B", "66", "1", "1 x 5 GAL"),
        costing_pack: "1 x 22 LB",
        conversion_reason: estimate,
      },
    ],
    true,
  );
  const all = history.histories[0].summary;
  assert.deepEqual(all.lines[0].opsConfirmations, [confirmation]);
  assert.deepEqual(all.componentCosts[0].opsConfirmations, [confirmation]);
  assert.deepEqual(all.opsConfirmations, [confirmation]);
  assert.deepEqual(history.opsConfirmations, [confirmation]);
  assert.ok(all.assumptions.includes(estimate));
  assert.deepEqual(
    history.histories.find((entry) => entry.storeId === "B")!.summary
      .opsConfirmations,
    [],
  );
});
