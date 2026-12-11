import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { inspectProductLinksFile } from "../imports/importProducts";
import type { IngredientMeasurement } from "../ingredientMeasurements";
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

test("a combo prices each nested menu item using the selected store's ingredient prices", () => {
  const fries: HistoryRecipe = {
    id: "fries",
    sourceId: "81",
    name: "Personal Fries",
    kind: "menu",
    components: [line("potatoes", "8", "oz")],
  };
  const combo: HistoryRecipe = {
    ...root,
    components: [
      {
        ...line("fries-serving", "2", "ea"),
        ingredientId: null,
        childId: fries.id,
      },
    ],
  };
  const { histories } = calculateRecipeCostHistory(
    combo.id,
    [combo, fries],
    [
      buy("potatoes", "A", "8", "1", "1 x 4 LB"),
      buy("potatoes", "B", "12", "1", "1 x 4 LB"),
    ],
    true,
  );
  assert.deepEqual(
    histories.slice(1).map(({ summary }) => summary.total),
    [2, 3],
  );
});

test("an unusable purchase price does not ask Ops for a portion measurement", () => {
  const recipe = {
    ...root,
    brandKey: "mooyah",
    components: [line("sauce", "1", "oz")],
  };
  const rows = [
    buy("sauce", "A", "0", "1", "1 x 1 GAL"),
    buy("sauce", "A", "10", "1", "1 x BUCKET"),
  ];
  const result = calculateRecipeCostHistory(recipe.id, [recipe], rows, false);
  const cost = result.histories[0].summary.componentCosts[0];
  assert.equal(cost.cost, null);
  assert.match(cost.missingReason ?? "", /purchase price/);
  assert.equal(cost.portionReview, undefined);
});

test("measured volume and count rates use only eligible SKU, unit, store and date combinations", () => {
  const recipe = { ...root, components: [line("mayo", "8", "oz")] };
  const purchase = (
    id: string,
    store: string,
    price: string,
    pack: string,
    month = "2025-01",
  ) => ({
    ...buy("mayo", store, price, "1", pack, month),
    product_id: id,
    product_name: id,
  });
  const source = [
    purchase("gallon", "A", "64", "1 x 1 GAL"),
    purchase("gallon", "A", "128", "1 x 1 GAL", "2025-03"),
    purchase("count", "B", "96", "2 x 8 EACH"),
    purchase("unmeasured", "C", "1000", "1 x 64 FO"),
    purchase("invalid", "C", "0", "1 x 64 FO"),
    purchase("bad pack", "C", "10", "1 x BUCKET"),
    purchase("future", "A", "1000", "1 x 1 GAL", "2025-07"),
  ];
  const measurement = (
    productId: string,
    purchaseUnit: "fl_oz" | "each",
    weightOz: number,
    effectiveDate: string,
  ): IngredientMeasurement => ({
    ingredientId: "mayo",
    productId,
    purchaseUnit,
    weightOz,
    effectiveDate,
  });
  const measurements = [
    measurement("gallon", "fl_oz", 4, "2025-06-01"),
    measurement("gallon", "fl_oz", 2, "2025-04-10"),
    measurement("gallon", "fl_oz", 1, "2025-02-10"),
    measurement("count", "fl_oz", 9, "2025-01-01"),
    measurement("count", "each", 2, "2025-03-10"),
    {
      ...measurement("unmeasured", "fl_oz", 1, "2025-01-01"),
      ingredientId: "other-ingredient",
    },
  ];
  const result = calculateRecipeCostHistory(recipe.id, [recipe], source, true, {
    sourceStart: "2025-01-01",
    sourceEnd: "2025-05-31",
    measurements,
    includeMeasurementOptions: true,
  });
  const [all, storeA, storeB, storeC] = result.histories;
  assert.deepEqual(
    storeA.months.map((period) => period.total),
    [null, 4, 8, 4, 4],
  );
  assert.deepEqual(
    storeB.months.map((period) => period.total),
    [null, null, 24, 24, 24],
  );
  assert.ok(storeC.months.every((period) => period.total === null));
  assert.equal(all.summary.total, (8 * (128 + 96)) / (128 * 2 + 16 * 2));
  assert.equal(all.summary.priceEnd, "2025-03-01");
  assert.equal(all.summary.carriedForward, true);
  assert.deepEqual(
    all.summary.componentCosts[0].measurementOptions?.map((m) => [
      m.productId,
      m.purchaseUnit,
      m.weightOz,
    ]),
    [
      ["count", "each", 2],
      ["gallon", "fl_oz", 2],
      ["unmeasured", "fl_oz", null],
    ],
  );
  assert.equal(storeA.summary.opsConfirmations.length, 1);
  assert.match(
    storeA.summary.opsConfirmations[0],
    /1 US fl oz weighs 2 oz .*2025-04-10/,
  );
  assert.deepEqual(storeA.summary.assumptions, []);
  assert.deepEqual(storeB.months[1].componentCosts[0].measurementOptions, [
    {
      ingredientId: "mayo",
      productId: "count",
      productName: "count",
      purchaseUnit: "each",
      weightOz: null,
    },
  ]);
});

test("priced weight packs supersede measured alternatives within the selected store scope", () => {
  const recipe = {
    ...root,
    components: [line("sauce", "8", "oz"), line("packets", "8", "oz")],
  };
  const rows = [
    { ...buy("sauce", "A", "16", "1", "1 x 1 LB"), product_id: "weight" },
    { ...buy("sauce", "B", "1", "1", "1 x 16 FO"), product_id: "volume" },
    {
      ...buy("packets", "A", "16", "1", "8 x 2 OZ"),
      costing_pack: "8 x 1 EA",
      product_id: "packets",
    },
  ];
  const result = calculateRecipeCostHistory(recipe.id, [recipe], rows, true, {
    includeMeasurementOptions: true,
    measurements: [
      {
        ingredientId: "sauce",
        productId: "volume",
        purchaseUnit: "fl_oz",
        weightOz: 1,
        effectiveDate: "2025-01-01",
      },
    ],
  });
  assert.equal(result.histories[0].summary.total, 16);
  assert.deepEqual(result.histories[0].summary.opsConfirmations, []);
  assert.ok(
    result.histories[0].summary.componentCosts.every(
      (c) => !c.measurementOptions?.length,
    ),
  );
  assert.equal(result.histories[2].summary.componentCosts[0].cost, 0.5);
  assert.equal(
    result.histories[2].summary.componentCosts[0].measurementOptions?.[0]
      .productId,
    "volume",
  );
});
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
test("the MOOYAH patty cases price counted patties and existing weight portions", async () => {
  const { artifact } = await inspectProductLinksFile(
    path.resolve(
      __dirname,
      "../../../../data/recipeCatalog/product-links/mooyah-ben-e-keith-patties.json",
    ),
  );
  const pattiesPerCase = new Map([
    ["197489", 72],
    ["205265", 108],
  ]);
  assert.deepEqual(
    artifact.links.map((product) => product.sku),
    [...pattiesPerCase.keys()],
  );
  for (const product of artifact.links) {
    assert.equal(product.supplier, "Ben E. Keith");
    assert.equal(product.ingredientSourceId, product.sku);
    assert.ok(typeof product.costingPack === "string");
    assert.ok(typeof product.conversionReason === "string");
    assert.ok(product.pack);
    const recipe = {
      ...root,
      brandKey: "mooyah",
      components: [
        { ...line("patty", "2", "ea"), id: "count" },
        { ...line("patty", "3.8", "oz"), id: "weight" },
      ],
    };
    const purchases = [
      {
        ...buy(
          "patty",
          "A",
          String(pattiesPerCase.get(product.sku)),
          "1",
          product.pack,
        ),
        costing_pack: product.costingPack,
        conversion_reason: product.conversionReason,
      },
    ];
    const result = calculateRecipeCostHistory(
      root.id,
      [recipe],
      purchases,
      true,
    );
    assert.deepEqual(
      result.histories[0].summary.componentCosts.map((c) => c.cost),
      [2, 1],
    );
  }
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

test("a nested missing yield identifies the prep and the unit used inside its parent", () => {
  const nested = {
    ...line("sauce-portion", "2", "fl oz"),
    ingredientId: null,
    childId: "bottled-sauce",
  };
  const sauce: HistoryRecipe = {
    id: "bottled-sauce",
    sourceId: "sauce",
    name: "Bottled sauce",
    kind: "prep",
    components: [line("base", "64", "fl oz")],
  };
  const spread: HistoryRecipe = {
    id: "spread",
    sourceId: "spread",
    name: "Spread",
    kind: "prep",
    batchYieldOz: 4,
    components: [nested],
  };
  const menu = {
    ...root,
    brandKey: "mooyah",
    components: [
      { ...line("topping", "1", "oz"), ingredientId: null, childId: spread.id },
    ],
  };
  const preview = (prep: HistoryRecipe) =>
    calculateRecipeCostHistory(
      menu.id,
      [menu, spread, prep],
      [buy("base", "A", "64", "1", "1 x 64 FO")],
      true,
    ).histories[0].summary.componentCosts[0];

  assert.deepEqual(preview(sauce).portionReview, {
    recipeId: spread.id,
    componentId: nested.id,
    flagId: `prep_yield:${sauce.id}`,
    yieldUnit: "fl oz",
  });
  const resolved = preview({ ...sauce, batchYieldFlOz: 64 });
  assert.equal(resolved.portionReview, undefined);
  assert.equal(resolved.cost, 0.5);
  const topping = {
    ...line("second-portion", "1", "oz"),
    ingredientId: null,
    childId: "seasoning",
  };
  const both = calculateRecipeCostHistory(
    menu.id,
    [
      menu,
      { ...spread, components: [nested, topping] },
      sauce,
      { ...sauce, id: "seasoning", sourceId: "seasoning", name: "Seasoning" },
    ],
    [],
    true,
  ).histories[0].summary.componentCosts[0];
  assert.deepEqual(both.portionReviews, [
    preview(sauce).portionReview,
    {
      recipeId: spread.id,
      componentId: topping.id,
      flagId: "prep_yield:seasoning",
      yieldUnit: "oz",
    },
  ]);
});

test("an explicit volume output uses the reviewed serving size independently of an earlier batch fraction", () => {
  const child: HistoryRecipe = {
    id: "prep",
    sourceId: "2045",
    name: "Ranch",
    kind: "prep",
    batchYieldFlOz: 64,
    components: [],
  };
  const portion = {
    ...line("ranch", "2", "BATCH"),
    ingredientId: null,
    childId: child.id,
  };
  const accepted = {
    prepId: "2045",
    sourceRecipeUnit: "BATCH",
    acceptedBy: "User",
    flOzPerRecipeUnit: "1",
    nominalBatchVolumeFlOz: "128",
  };
  const reviewed = prepFraction(
    root,
    {
      ...portion,
      evidence: { allocationFraction: 2 / 128, acceptedAllocation: accepted },
    },
    child,
  );
  assert.equal(reviewed?.fraction, 2 / 64);
  assert.match(reviewed?.assumption ?? "", /reviewed serving estimate/);
  assert.equal(
    prepFraction(
      root,
      { ...portion, unit: "ea", evidence: { allocationFraction: 0.2 } },
      child,
    ),
    null,
  );
  assert.equal(prepFraction(root, { ...portion, unit: "oz" }, child), null);
  assert.deepEqual(prepFraction(root, { ...portion, unit: "fl oz" }, child), {
    fraction: 2 / 64,
    assumption: null,
  });
});

test("a measured unsweet tea yield cannot turn 128 workbook BATCH into 128 full batches", () => {
  const tea = {
    id: "prep",
    brandKey: "mooyah",
    sourceId: "2034",
    name: "UNSWEET TEA",
    kind: "prep",
    components: [],
    batchYieldFlOz: 384,
  };
  const gallon = {
    ...line("tea", "128", "BATCH"),
    ingredientId: null,
    childId: tea.id,
    sourceQuantity: "128",
    sourceUnit: "BATCH",
  };
  assert.equal(prepFraction(root, gallon, tea), null);
  assert.equal(
    prepFraction(root, gallon, { ...tea, sourceId: "2033", name: "SWEET TEA" }),
    null,
  );
  assert.equal(
    prepFraction(
      root,
      { ...gallon, unit: "fl oz", portionConfirmed: true },
      tea,
    )?.fraction,
    1 / 3,
  );
  assert.equal(
    prepFraction(
      root,
      {
        ...gallon,
        evidence: {
          opsConfirmedAllocation: {
            displayQuantity: 128,
            displayUnit: "fl oz",
          },
        },
      },
      tea,
    )?.fraction,
    1 / 3,
  );
  assert.equal(
    prepFraction(
      root,
      {
        ...gallon,
        quantity: "2",
        portionConfirmed: true,
        prepBatchMeasurement: {
          prepId: tea.id,
          unit: "batch",
          quantity: 1,
          effectiveDate: "2026-01-01",
        },
      },
      tea,
    )?.fraction,
    2,
  );
  assert.equal(
    prepFraction(root, gallon, { ...tea, brandKey: "dunn_brothers" })?.fraction,
    128,
  );
});

test("a direct purchase-unit portion replaces a workbook weight and keeps the two stores' actual pack sizes", () => {
  const definition: HistoryRecipe = {
    ...root,
    components: [
      {
        ...line("onion", "12", "oz"),
        purchasePortion: { ingredientId: "onion", unit: "ea", quantity: 2 },
      },
    ],
  };
  const history = calculateRecipeCostHistory(
    definition.id,
    [definition],
    [
      {
        ...buy("onion", "A", "12", "1", "1 x 6 CT"),
        costing_pack: "1 x 12 LB",
        conversion_reason: "Assumption - piece weight",
      },
      {
        ...buy("onion", "B", "30", "2", "1 x 5 CT"),
        costing_pack: "1 x 10 LB",
        conversion_reason: "Assumption - piece weight",
      },
    ],
    true,
  );
  assert.deepEqual(
    history.histories.map((h) => h.summary.total),
    [(2 * 42) / 16, 4, 6],
  );
  const component = history.histories[0].summary.componentCosts[0];
  assert.equal(component.recipeQuantity, "2");
  assert.equal(component.recipeUnit, "ea");
  assert.deepEqual(component.assumptions, []);
  assert.match(component.opsConfirmations[0], /2 ea of onion/);
});

test("a measured volume uses the supplier's verified physical volume for an ambiguous OZ pack", () => {
  const recipe: HistoryRecipe = {
    ...root,
    components: [
      {
        ...line("syrup", "4", "oz"),
        purchasePortion: { ingredientId: "syrup", quantity: 2, unit: "fl oz" },
      },
    ],
  };
  const invoice = {
    ...buy("syrup", "A", "96", "1", "12 x 32 OZ"),
    costing_pack: "12 x 32 FL OZ",
    conversion_reason:
      "Manufacturer/GTIN-verified fluid volume: cartons are 32 US fl oz.",
  };
  const result = calculateRecipeCostHistory(
    recipe.id,
    [recipe],
    [invoice],
    true,
  );
  assert.equal(result.histories[0].summary.total, 0.5);
});

test("a store buys a whole ranch prep only when its house recipe lacks a price", () => {
  const ranch: HistoryRecipe = {
    id: "ranch",
    sourceId: "2045",
    name: "Ranch",
    kind: "prep",
    brandKey: "mooyah",
    alternativeIngredientId: "purchased-dressing",
    alternativeIngredientName: "Purchased dressing",
    batchYieldFlOz: 128,
    components: [line("milk", "64", "fl oz"), line("mayo", "64", "fl oz")],
  };
  const sandwich: HistoryRecipe = {
    ...root,
    components: [
      { ...line("dip", "2", "fl oz"), childId: ranch.id, ingredientId: null },
      {
        ...line("spread", "1", "fl oz"),
        childId: ranch.id,
        ingredientId: null,
      },
      line("bun", "1", "ea"),
    ],
  };
  const rows = [
    ...["A", "B", "C"].flatMap((store) => [
      buy("bun", store, "10", "1", "1 x 10 CT"),
      buy("mayo", store, "32", "1", "1 x 1 GAL"),
    ]),
    buy("milk", "A", "32", "1", "1 x 1 GAL"),
    ...["A", "B"].map((store) => ({
      ...buy("purchased-dressing", store, "64", "1", "4 x 1 GAL", "2025-02"),
      product_id: "Sysco 3714912",
    })),
  ];
  function cost(
    recipe: HistoryRecipe,
    storeId: string,
    throughDate = "2025-02-28",
    prep = ranch,
  ) {
    return calculateRecipeCostHistory(recipe.id, [prep, sandwich], rows, true, {
      summaryOnly: true,
      storeId,
      throughDate,
    }).histories[0].summary;
  }
  const house = cost(ranch, "A");
  assert.equal(house.prepCostSource, "House-made");
  assert.equal(house.total, 32);
  const purchased = cost(ranch, "B");
  assert.equal(purchased.total, 16);
  assert.equal(purchased.prepCostSource, "Purchased");
  assert.equal(purchased.requiredInputs, 1);
  assert.equal(purchased.lines[0].purchasedForRecipeId, ranch.id);
  assert.deepEqual(
    purchased.lines.map((line) => line.ingredientId),
    ["purchased-dressing"],
  );
  const nested = cost(sandwich, "B");
  assert.equal(nested.total, 1.375);
  assert.deepEqual(
    nested.componentCosts.map((c) => c.cost),
    [0.25, 0.125, 1],
  );
  assert.equal(cost(sandwich, "A").total, 1.75);
  assert.equal(cost(sandwich, "C").total, null);
  assert.equal(cost(ranch, "C").prepCostSource, "Incomplete");
  assert.equal(cost(ranch, "B", "2025-01-31").total, null);
  assert.equal(
    cost(ranch, "B", undefined, { ...ranch, alternativeIngredientId: null })
      .total,
    null,
  );
});

test("nested alternatives use the child's purchased ingredient before replacing the entire parent batch", () => {
  const child: HistoryRecipe = {
    id: "filling",
    sourceId: "f",
    name: "Filling",
    kind: "prep",
    batchYieldOz: 16,
    alternativeIngredientId: "prepared-filling",
    alternativeIngredientName: "Prepared filling",
    components: [line("unpriced", "1", "lb")],
  };
  const parent: HistoryRecipe = {
    id: "pasta",
    sourceId: "p",
    name: "Pasta",
    kind: "prep",
    batchYieldOz: 32,
    alternativeIngredientId: "prepared-pasta",
    alternativeIngredientName: "Prepared pasta",
    components: [
      { ...line("filled", "8", "oz"), ingredientId: null, childId: child.id },
      line("dough", "1", "lb"),
    ],
  };
  const purchased = [
    buy("prepared-filling", "A", "6", "1", "1 x 1 LB"),
    buy("dough", "A", "2", "1", "1 x 1 LB"),
    ...["A", "B"].map((store) =>
      buy("prepared-pasta", store, "12", "1", "1 x 2 LB"),
    ),
    buy("prepared-pasta", "C", "12", "1", "1 x 1 GAL"),
  ];
  const scope = (storeId: string) =>
    calculateRecipeCostHistory(parent.id, [parent, child], purchased, true, {
      summaryOnly: true,
      storeId,
    }).histories[0].summary;
  const house = scope("A");
  assert.equal(house.total, 5);
  assert.equal(house.prepCostSource, "House-made");
  assert.deepEqual(
    house.lines.map((i) => i.ingredientId),
    ["prepared-filling", "dough"],
  );
  const ready = scope("B");
  assert.equal(ready.total, 12);
  assert.deepEqual(
    ready.lines.map((i) => [i.name, i.quantity, i.unit]),
    [["Prepared pasta", 2, "lb"]],
  );
  assert.equal(scope("C").total, null);
});

test("generic fountain drinks reweight only this store's priced flavors at the cutoff", () => {
  const mix: HistoryRecipe = {
    ...root,
    id: "mix",
    name: "Fountain drink",
    kind: "prep",
    brandKey: "mooyah",
    sourceId: "2030",
    components: [line("Sprite", "1", "fl oz"), line("Cola", "3", "fl oz")].map(
      (c) => ({
        ...c,
        evidence: {
          estimatedServingAllocation: {
            ruleId: "composite-fountain-2030-refill-restored-v3",
          },
        },
      }),
    ),
  };
  const syrup = [
    buy("Sprite", "A", "16", "1", "1 x 16 FL OZ"),
    buy("Cola", "B", "32", "1", "1 x 16 FL OZ"),
    buy("Cola", "A", "32", "1", "1 x 16 FL OZ", "2025-03"),
  ];
  const at = (storeId: string, throughDate: string, recipe = mix) =>
    calculateRecipeCostHistory(recipe.id, [recipe], syrup, true, {
      storeId,
      summaryOnly: true,
      throughDate,
    }).histories[0].summary;
  const one = at("A", "2025-01-31");
  assert.equal(one.total, 4);
  assert.deepEqual(one.fountainEstimates?.[0].flavors, [
    { name: "Sprite", share: 1 },
    { name: "Cola", share: 0 },
  ]);
  assert.equal(one.lines.length, 1);
  assert.equal(one.lines[0].quantity, 4);
  assert.equal(at("A", "2025-03-31").total, 7);
  assert.equal(at("B", "2025-01-31").total, 8);
  const empty = at("C", "2025-01-31");
  assert.equal(empty.total, null);
  assert.equal(empty.knownSubtotal, null);
  assert.ok(empty.fountainEstimates?.[0].flavors.every((f) => f.share === 0));
  assert.equal(
    at("A", "2025-01-31", { ...mix, components: [line("Cola", "4", "fl oz")] })
      .total,
    null,
  );
});

test("an unmeasured flavor prep is excluded without hiding a combo's missing cup", () => {
  const marker = { ruleId: "composite-fountain-2030-refill-restored-v3" };
  const flavorPrep: HistoryRecipe = {
    ...root,
    kind: "prep",
    id: "lemonade",
    name: "Lemonade",
    components: [line("concentrate", "1", "unknown unit")],
  };
  const mix: HistoryRecipe = {
    ...root,
    id: "mix",
    batchYieldFlOz: 24,
    kind: "prep",
    sourceId: "2030",
    brandKey: "mooyah",
    components: [
      {
        ...line("Sprite", "1", "fl oz"),
        evidence: { estimatedServingAllocation: marker },
      },
      {
        ...line("Lemonade", "1", "batch"),
        childId: flavorPrep.id,
        ingredientId: null,
        calculatedForCosting: true,
        evidence: {
          allocationFraction: "1",
          estimatedServingAllocation: {
            ...marker,
            weightedConcentrateFlOz: "2",
          },
        },
      },
    ],
  };
  const combo: HistoryRecipe = {
    ...root,
    brandKey: "mooyah",
    components: [
      {
        ...line("drink", "24", "fl oz"),
        ingredientId: null,
        childId: mix.id,
        portionConfirmed: true,
        evidence: { allocationFraction: "1" },
      },
      line("cup", "1", "ea"),
    ],
  };
  const hist = calculateRecipeCostHistory(
    combo.id,
    [combo, mix, flavorPrep],
    [buy("Sprite", "A", "16", "1", "1 x 16 FL OZ")],
    true,
  );
  assert.ok(
    hist.stores.includes("A"),
    JSON.stringify(hist.histories[0].summary.missing),
  );
  const store = hist.histories.find((h) => h.storeId === "A")!.summary;
  assert.equal(store.total, null);
  assert.equal(store.knownSubtotal, 3);
  assert.deepEqual(store.fountainEstimates?.[0].flavors, [
    { name: "Sprite", share: 1 },
    { name: "Lemonade", share: 0 },
  ]);
  assert.equal(store.missing.length, 1);
  assert.match(store.missing[0], /cup/);
  assert.ok(
    hist.histories[0].summary.missing.some((reason) =>
      reason.includes("concentrate"),
    ),
  );
});
