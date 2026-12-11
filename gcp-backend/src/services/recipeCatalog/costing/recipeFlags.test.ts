import assert from "node:assert/strict";
import test from "node:test";
import type { CostRecipeRow } from "./recipeDefinitionTimeline";
import { costGraphAt } from "./recipeDefinitionTimeline";
import {
  calculateRecipeCostHistory,
  type HistoryComponent,
  type MonthlyPurchase,
} from "./recipeCostHistory";
import { collectRecipeFlags } from "./recipeFlags";
import { recipeServingGroups } from "./recipeServingGroups";
import type { IngredientMeasurement } from "../ingredientMeasurements";
import { applyRecipeUnitConversions } from "../recipeUnitConversions";
import { approvedPurchaseConversion } from "../rules/purchases/approvedPurchaseConversions";

const today = "2026-11-24";
const choices = { ingredients: [], preps: [] };
function ingredient(
  id: string,
  quantity: string,
  unit: string,
): HistoryComponent {
  return {
    id,
    name: id,
    ingredientId: id,
    childId: null,
    ingredientSourceId: id,
    quantity,
    unit,
    sourceQuantity: quantity,
    sourceUnit: unit,
  };
}
function prepLine(
  id: string,
  childId: string,
  quantity: string,
  unit: string,
): HistoryComponent {
  return {
    id,
    name: childId,
    ingredientId: null,
    childId,
    quantity,
    unit,
    sourceQuantity: quantity,
    sourceUnit: unit,
  };
}
function recipe(
  name: string,
  sourceId: string,
  components: HistoryComponent[],
  kind = "menu",
): CostRecipeRow {
  return {
    id: name,
    name,
    sourceId,
    kind,
    components,
    latestRevision: name + "-last",
  };
}
function flags(
  rows: CostRecipeRow[],
  date = today,
  purchases: MonthlyPurchase[] = [],
  measurements: IngredientMeasurement[] = [],
) {
  return collectRecipeFlags(
    "mooyah",
    date,
    rows,
    costGraphAt("mooyah", rows, date),
    choices,
    purchases,
    measurements,
    purchases.length ? { start: "2026-01-01", end: "2026-11-10" } : null,
  );
}
test("one chocolate milk costs one container and needs no weight flag across the reviewed Sysco packs", () => {
  const milk = recipe("Chocolate Milk", "123", [ingredient("1075", "1", "ea")]);
  const packs = [
    { sku: "2390942", pack: "24 x 8OZ", count: 24 },
    { sku: "6355857", pack: "18 x 8OZ", count: 18 },
    { sku: "7192819", pack: "24 x 8 OZ", count: 24 },
    { sku: "7351162", pack: "24 x 8 OZ", count: 24 },
  ];
  const purchases = packs.map(({ sku, pack, count }) => {
    const conversion = approvedPurchaseConversion({
      brandKey: "mooyah",
      ingredientSourceId: "1075",
      supplier: "Sysco",
      mappingStatus: "accepted",
      sku,
      pack,
    });
    assert.ok(conversion, sku);
    assert.equal(conversion.costingPack, `${count} x 1 EA`, sku);
    return {
      ingredient_id: "1075",
      product_id: sku,
      store_id: sku,
      month: "2026-11",
      date: "2026-11-01",
      spend: "36",
      cases: "1",
      pack,
      costing_pack: conversion.costingPack,
    };
  });
  assert.deepEqual(flags([milk], today, purchases), []);
  const { histories } = calculateRecipeCostHistory(
    milk.id,
    [milk],
    purchases,
    true,
  );
  for (const { sku, count } of packs) {
    const store = histories.find((history) => history.storeId === sku);
    assert.equal(store?.summary.total, 36 / count, sku);
  }
});

test("the reviewed Sweet Tea workbook count costs one bag and only clears the portion flag for a count-compatible case", () => {
  const bag = ingredient("1132", "2.75", "ea");
  const tea = recipe(
    "SWEET TEA",
    "2033",
    [ingredient("1113", "35.270000000000003", "oz"), bag],
    "prep",
  );
  const purchase: MonthlyPurchase = {
    ingredient_id: "1132",
    product_id: "tea",
    store_id: "1",
    month: "2026-11",
    date: "2026-11-05",
    pack: "32 x 2.75 OZ",
    costing_pack: "32 x 1 EA",
    cases: "1",
    spend: "64",
  };
  const [effective] = costGraphAt("mooyah", [tea], today);
  const costs = calculateRecipeCostHistory(
    tea.id,
    [effective],
    [purchase],
    true,
  ).histories[0].summary.componentCosts;
  assert.equal(costs[1].recipeQuantity, "1");
  assert.equal(effective.components[1].sourceQuantity, "2.75");
  assert.equal(costs[1].cost, 2);
  assert.ok(
    !flags([tea], today, [purchase]).some((f) => f.componentId === bag.id),
  );
  assert.ok(
    flags([tea], today, [{ ...purchase, costing_pack: null }]).some(
      (f) => f.componentId === bag.id,
    ),
  );
  const [other] = costGraphAt("mooyah", [{ ...tea, sourceId: "other" }], today);
  assert.equal(other.components[1].quantity, "2.75");
  const unsweet = recipe("UNSWEET TEA", "2034", [bag], "prep");
  const [review] = flags([unsweet], today, [purchase]);
  assert.equal(
    review.question,
    "How many tea bags go into one brew of UNSWEET TEA?",
  );
  assert.deepEqual(review.allowedUnits, ["ea"]);
  for (const quantity of ["1", "2.75"]) {
    const reviewed = {
      ...unsweet,
      versions: [
        {
          baseline: false,
          effectiveDate: today,
          name: unsweet.name,
          kind: "prep",
          batchYieldOz: null,
          components: [{ ...bag, quantity, portionConfirmed: true }],
        },
      ],
    };
    assert.equal(flags([reviewed], today, [purchase]).length, 0);
    assert.equal(flags([reviewed], "2026-11-23", [purchase]).length, 1);
    const cost = calculateRecipeCostHistory(
      unsweet.id,
      costGraphAt("mooyah", [reviewed], today),
      [purchase],
      true,
    ).histories[0].summary.componentCosts[0];
    assert.equal(cost.cost, Number(quantity) * 2);
  }
});

test("ingredient portions in a prep ask for the amount in one batch", () => {
  const prep = recipe(
    "House Sauce",
    "unmapped-prep",
    [ingredient("Mustard", "1", "scoop")],
    "prep",
  );
  const portion = flags([prep]).find((flag) => flag.kind === "portion");
  assert.equal(
    portion?.question,
    "How much Mustard goes into one batch of House Sauce?",
  );
});

test("source portion, current legacy weight, reviewed estimate and shared finished yield are independent on their effective dates", () => {
  const onion = recipe(
    "GRILLED ONION",
    "2043",
    [ingredient("1080", "32", "oz"), ingredient("1104", "0.25", "oz")],
    "prep",
  );
  const imported = prepLine("a1-onion", onion.id, "2", "1/6 PAN");
  const burger = recipe("A1 Cheeseburger", "173", [imported]);
  const weight = prepLine(imported.id, onion.id, "2", "oz");
  const otherMenu = recipe("Burger Two", "222", [
    prepLine("other-onion", onion.id, "3", "oz"),
  ]);
  burger.versions = [
    {
      effectiveDate: "2026-11-25",
      name: burger.name,
      kind: "menu",
      baseline: false,
      batchYieldOz: null,
      components: [{ ...weight, portionConfirmed: true }],
    },
    {
      effectiveDate: today,
      name: burger.name,
      kind: "menu",
      baseline: false,
      batchYieldOz: null,
      components: [weight],
    },
  ];
  const rows = [burger, onion, otherMenu];
  const original = flags(rows, "2026-11-23").find(
    (f) => f.recipeId === burger.id,
  )!;
  assert.equal(original.status, "missing");
  assert.equal(
    original.question,
    "How much of the GRILLED ONION prep goes into one A1 Cheeseburger?",
  );
  assert.equal(original.estimate, null);
  const live = flags(rows);
  const flag = live.find((f) => f.recipeId === burger.id)!;
  assert.equal(flag.status, "missing");
  assert.equal(flag.currentAmount, "2 oz");
  assert.equal(flag.workbookAmount, "2 1/6 PAN");
  assert.equal(flag.estimate, null);
  assert.equal(flag.position, 1);
  assert.equal(flag.expectedRevision, burger.latestRevision);
  assert.deepEqual(flag.allowedUnits, ["oz", "lb", "fl oz"]);
  assert.deepEqual(
    live
      .filter((f) => f.kind === "prep_yield")
      .map((f) => [f.recipeId, f.relatedRecipes.map((r) => r.name)]),
    [[onion.id, [burger.name, otherMenu.name]]],
  );
  assert.deepEqual(
    flags(rows, "2026-11-25").map((f) => f.kind),
    ["prep_yield"],
  );
  onion.versions = [
    {
      effectiveDate: "2026-11-26",
      baseline: false,
      name: onion.name,
      kind: "prep",
      batchYieldOz: 30,
      components: onion.components,
    },
  ];
  assert.deepEqual(flags(rows, "2026-11-26"), []);
});
test("unweighed grilled onion has one shared workbook-unit question and one finished-weight question", () => {
  const prep = recipe(
    "GRILLED ONION",
    "2043",
    [ingredient("1080", "32", "oz"), ingredient("1104", "0.25", "oz")],
    "prep",
  );
  const menus = ["153", "173"].map((id, index) =>
    recipe("Burger " + id, id, [
      prepLine("onion-" + id, prep.id, String(index + 1), "1/6 PAN"),
    ]),
  );
  const rows = [prep, ...menus];
  const pending = flags(rows);
  const groups = recipeServingGroups(pending, today);
  assert.equal(pending.length, 3);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].memberIds.length, 2);
  assert.equal(groups[0].perWorkbookUnit, "1/6 PAN");
  assert.deepEqual(groups[0].needsYieldFor, ["oz"]);
  assert.ok(
    pending.every(
      (flag) => flag.status === "missing" && flag.estimate === null,
    ),
  );
  const batch = pending.find((flag) => flag.kind === "prep_yield")!;
  assert.equal(batch.id, "prep_yield:" + prep.id);
  assert.equal(batch.relatedRecipes.length, 2);
  for (const menu of menus) {
    const original = menu.components[0];
    menu.versions = [
      {
        effectiveDate: today,
        baseline: false,
        name: menu.name,
        kind: "menu",
        batchYieldOz: null,
        components: [
          {
            ...original,
            quantity: String(Number(original.quantity) * 1.25),
            unit: "oz",
            portionConfirmed: true,
          },
        ],
      },
    ];
  }
  assert.deepEqual(
    flags(rows).map((flag) => flag.id),
    [batch.id],
  );
  prep.versions = [
    {
      effectiveDate: today,
      baseline: false,
      name: prep.name,
      kind: "prep",
      batchYieldOz: 27,
      components: prep.components,
    },
  ];
  assert.deepEqual(flags(rows), []);
});

test("a repeated ingredient with a known purchase dimension requests a shared conversion unless a measurement is already available", () => {
  const line = ingredient("tomato", "1", "oz"),
    a = recipe("A", "11", [line]),
    b = recipe("B", "12", [{ ...line, id: "B-tomato" }]);
  const observer: MonthlyPurchase = {
    ingredient_id: "tomato",
    month: "2026-10",
    date: "2026-10-04",
    product_id: "tin",
    product_name: "Tomatoes",
    store_id: "141",
    pack: "1 x 12 EA",
    spend: "12",
    cases: "1",
  };
  assert.deepEqual(flags([a, b]), []);
  const issues = flags([a, b], today, [observer]);
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].allowedUnits, ["ea"]);
  assert.equal(issues[0].portionGroup?.sourceUnit, "oz");
  assert.deepEqual(
    issues[0].portionGroup?.members.map((m) => [
      m.recipeName,
      m.sourceQuantity,
    ]),
    [
      ["A", 1],
      ["B", 1],
    ],
  );
  // Two different dimensions cannot establish a single unit for the operator.
  const mixed = flags([a, b], today, [
    observer,
    { ...observer, product_id: "jug", pack: "1 x 1 GAL" },
  ]);
  assert.deepEqual(
    mixed.map((f) => [f.kind, f.purchaseUnit, f.relatedRecipes.length]).sort(),
    [
      ["product_measurement", "each", 2],
      ["product_measurement", "fl_oz", 2],
    ],
  );
  assert.deepEqual(
    flags(
      [a, b],
      today,
      [observer],
      [
        {
          ingredientId: "tomato",
          productId: "tin",
          purchaseUnit: "each",
          effectiveDate: today,
          weightOz: 2,
        },
      ],
    ),
    [],
  );
  assert.deepEqual(flags([a, b], "2026-09-01", [observer]), []);
});
test("drained weight is requested once for the unconfirmed supplier, across weighted recipes", () => {
  const a = recipe("Burger", "A", [ingredient("1090", "0.35", "oz")]);
  const b = recipe("Extra pickles", "B", [ingredient("1090", "2", "oz")]);
  const volume = recipe("Liquid", "C", [ingredient("1090", "1", "fl oz")]);
  const buys = [
    { supplier: "Ben E. Keith", sku: "680078" },
    { supplier: "Sysco", sku: "1537711" },
  ].map((product) => {
    const conversion = approvedPurchaseConversion({
      ...product,
      mappingStatus: "accepted",
      brandKey: "mooyah",
      ingredientSourceId: "1090",
      pack: "1 x 5 GAL",
    })!;
    return {
      ingredient_id: "1090",
      product_id: product.sku,
      product_name: product.supplier + " " + product.sku,
      month: "2026-09",
      store_id: "1",
      pack: "1 x 5 GAL",
      spend: "50",
      cases: "1",
      costing_pack: conversion.costingPack,
      conversion_reason: conversion.conversionReason,
      drained_pack_gallons: conversion.drainedPackGallons,
    };
  });
  const recipes = [a, b, volume];
  const measurement: IngredientMeasurement = {
    ingredientId: "1090",
    productId: "680078",
    purchaseUnit: "fl_oz",
    weightOz: 0.4,
    effectiveDate: today,
  };
  const pending = flags(recipes, "2026-11-23", buys, [measurement]);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, "product_measurement:1090:680078:fl_oz");
  assert.match(pending[0].question, /5-gallon container.*Ben E. Keith 680078/);
  assert.equal(pending[0].productPack?.quantityFlOz, 640);
  assert.deepEqual(
    pending[0].relatedRecipes.map((r) => r.id).sort(),
    [a.id, b.id].sort(),
  );
  assert.deepEqual(flags(recipes, today, buys, [measurement]), []);
  assert.equal(
    flags(recipes, today, buys, [{ ...measurement, productId: "1537711" }])
      .length,
    1,
  );
});

test("mixed supplier packs retain the jalapeño container question until its measurement takes effect", () => {
  const ingredientId = "1089";
  const recipes = ["Burger", "Loaded fries"].map((name) =>
    recipe(name, name, [ingredient(ingredientId, "0.8", "oz")]),
  );
  const jar: MonthlyPurchase = {
    ingredient_id: ingredientId,
    product_id: "489220",
    product_name: "Jalapeño peppers (Gordon Food Service 489220)",
    month: "2026-10",
    store_id: "1",
    pack: "4 x 1 GA",
    costing_pack: "1 x 250 OZ",
    drained_pack_gallons: 1,
    spend: "40",
    cases: "1",
  };
  const measurement: IngredientMeasurement = {
    ingredientId,
    productId: "489220",
    purchaseUnit: "fl_oz",
    weightOz: 60 / 128,
    effectiveDate: today,
  };
  for (const otherPack of ["6 x #10 CAN", "1 x 12 EA", "1 x 5 LB"]) {
    const purchases = [
      jar,
      { ...jar, store_id: "2" },
      {
        ...jar,
        product_id: "other",
        pack: otherPack,
        costing_pack: null,
        drained_pack_gallons: undefined,
      },
    ];
    const pending = flags(recipes, "2026-11-23", purchases, [measurement]);
    const productFlags = pending.filter((flag) => flag.productId === "489220");
    assert.equal(productFlags.length, 1, otherPack);
    const [flag] = productFlags;
    assert.equal(flag.id, "product_measurement:1089:489220:fl_oz");
    assert.match(flag.question, /drained product.*1-gallon container.*489220/);
    assert.deepEqual(flag.productPack, {
      label: "1-gallon container",
      quantityFlOz: 128,
    });
    assert.deepEqual(flag.relatedRecipes.map((r) => r.id).sort(), [
      "Burger",
      "Loaded fries",
    ]);
    assert.ok(
      !flags(recipes, today, purchases, [measurement]).some(
        (f) => f.id === flag.id,
      ),
      otherPack,
    );
  }
});

test("source-backed volumes with no price do not create weight requests, and confirmed Ops portions do not reappear", () => {
  const sauce = ingredient("1101", "16", "fl oz");
  const bottle = recipe("A1 bottle", "2055", [sauce], "prep");
  const burger = recipe("Burger", "9200", [
    prepLine("sauce portion", bottle.id, "1", "fl oz"),
  ]);
  const [f] = flags([burger, bottle]);
  assert.equal(f.kind, "prep_yield");
  assert.equal(f.estimate, null);
  assert.equal(f.status, "missing");
  assert.deepEqual(f.allowedUnits, ["fl oz", "oz", "lb"]);
  bottle.versions = [
    {
      effectiveDate: today,
      baseline: false,
      name: bottle.name,
      kind: "prep",
      batchYieldOz: null,
      batchYieldFlOz: 16,
      components: [sauce],
    },
  ];
  assert.deepEqual(flags([burger, bottle]), []);
  const line = prepLine("single", "unknown", "2", "ea");
  const child = recipe("unknown", "22", [], "prep");
  assert.equal(flags([recipe("B", "34", [line]), child])[0].kind, "portion");
});

test("an unreviewed purchase mapping is not a portion estimate, and ingredient quantities describe concentrate, not the prepared serving", () => {
  const crumb = {
    ...ingredient("cookie", "3", "oz"),
    evidence: {
      assumptionBased: true,
      assumptionLabel: "Ops pending",
      purchaseEvidence: {},
    },
  };
  const concentrate = {
    ...ingredient("concentrate", "2.5263", "fl oz"),
    sourceQuantity: "1.88",
    sourceUnit: "oz",
    evidence: {
      assumptionBased: true,
      acceptedQuantity: {},
      estimatedServingAllocation: {
        displayQuantity: "24",
        displayUnit: "fl oz prepared",
      },
    },
  };
  const result = flags([recipe("Drink", "22", [crumb, concentrate])]);
  assert.equal(result[0].allowedUnits[0], "fl oz");
  assert.deepEqual(
    result.map((f) => [f.targetName, f.workbookAmount, f.estimate]),
    [["concentrate", "1.88 oz", null]],
  );
});

test("a measured weight appears again if a later batch definition requires volume", () => {
  const child = recipe("Prep", "21", [], "prep");
  child.versions = [
    {
      effectiveDate: today,
      baseline: false,
      name: child.name,
      kind: "prep",
      batchYieldOz: null,
      batchYieldFlOz: 150,
      components: [],
    },
  ];
  const portion = {
    ...prepLine("p", child.id, "2", "oz"),
    portionConfirmed: true,
  };
  const parent = recipe("Menu", "12", [portion]);
  const [issue] = flags([parent, child]);
  assert.equal(issue.kind, "portion");
  assert.equal(issue.targetName, "Prep");
  assert.deepEqual(issue.allowedUnits, ["fl oz"]);
  assert.equal(issue.status, "missing");
});

test("sauce portions use the matched rule's unit, with dated prep yields taking precedence", () => {
  const ranch = recipe(
    "Ranch",
    "2045",
    [
      ingredient("1041", "1", "ea"),
      ingredient("1074", "64", "fl oz"),
      ingredient("1011", "64", "fl oz"),
    ],
    "prep",
  );
  const spicy = recipe(
    "Spicy Ranch",
    "2044",
    [
      ingredient("1099", "8", "fl oz"),
      prepLine("ranch", ranch.id, "8", "BATCH"),
    ],
    "prep",
  );
  const mustard = recipe(
    "Creamy Mustard",
    "2048",
    [
      ingredient("1074", "8", "fl oz"),
      ingredient("1078", "11", "oz"),
      ingredient("1104", "0.25", "oz"),
    ],
    "prep",
  );
  const menu = recipe("Burger", "156", [
    prepLine("spicy", spicy.id, "1", "BOTTLE"),
    prepLine("mustard", mustard.id, "1", "BOTTLE"),
  ]);
  const flagFor = (rows: CostRecipeRow[], id: string) =>
    flags(rows).find((f) => f.id === `portion:${menu.id}:${id}`);
  const rows = [menu, spicy, ranch, mustard];
  assert.deepEqual(flagFor(rows, "spicy")?.allowedUnits, ["fl oz"]);
  assert.deepEqual(flagFor(rows, "mustard")?.allowedUnits, ["oz"]);
  assert.deepEqual(
    flagFor([menu, spicy, ranch, { ...mustard, batchYieldFlOz: 32 }], "mustard")
      ?.allowedUnits,
    ["fl oz"],
  );
  assert.deepEqual(
    flagFor([menu, { ...spicy, batchYieldOz: 16 }, ranch, mustard], "spicy")
      ?.allowedUnits,
    ["oz", "lb"],
  );
  // An unmatched recipe with the same name provides no evidence of the dimension.
  const changed = { ...spicy, components: [ingredient("1099", "9", "fl oz")] };
  assert.ok(
    flagFor([menu, changed, ranch, mustard], "spicy")?.allowedUnits.includes(
      "oz",
    ),
  );
});

test("Big Moo Shake distinguishes menu serving, prep and the mix listed as an input in the original workbook", () => {
  const columns = [
    "Master ID",
    "Master Item Type",
    "Master Item Name",
    "Child ID",
    "Child Item Name",
    "Quantity",
    "Recipe Unit",
    "Item Type",
  ];
  const menuCells = [
    "147",
    "MENUITEM",
    "Big Moo Shake",
    "2040",
    "BIG MOO SHAKE",
    "1",
    "20 OZ SHAKE",
    "PREP",
  ];
  const prepCells = [
    "2040",
    "PREP",
    "BIG MOO SHAKE",
    "1052",
    "Ice Cream Mix Sftsr Van 10%",
    "10",
    "oz",
    "INGR",
  ];
  const importRow = (values: string[], row: string) => ({
    ...Object.fromEntries(
      columns.map((column, index) => [column, values[index]]),
    ),
    _source_row: row,
    _source_sheet: "in",
    _source_file: "MOOYAH.xlsx",
    otherMetadata: "never an exported column",
  });
  const cells = (values: string[]) =>
    columns.map((column, index) => ({ column, value: values[index] }));
  const mix = {
    ...ingredient("1052", "10", "oz"),
    name: "Vanilla soft-serve mix",
    workbookRecord: importRow(prepCells, "89"),
  };
  const prep = {
    ...recipe("BIG MOO SHAKE", "2040", [mix], "prep"),
    workbookFile: "MOOYAH.xlsx",
    workbookSheet: "in",
  };
  const menu = {
    ...recipe("Big Moo Shake", "147", [
      {
        ...prepLine("menu-line", prep.id, "1", "20 OZ SHAKE"),
        workbookRecord: importRow(menuCells, "466"),
      },
    ]),
    workbookFile: "MOOYAH.xlsx",
    workbookSheet: "in",
  };
  const [flag] = flags([menu, prep]);
  assert.equal(flag.recipeSource.kind, "menu");
  assert.equal(flag.recipeSource.sourceId, "147");
  assert.equal(flag.targetSource.kind, "prep");
  assert.equal(flag.targetSource.sourceId, "2040");
  assert.deepEqual(flag.workbookLine, {
    cells: cells(menuCells),
    quantity: "1",
    unit: "20 OZ SHAKE",
    row: "466",
    file: "MOOYAH.xlsx",
    sheet: "in",
  });
  assert.deepEqual(flag.prepInputs, [
    {
      id: mix.ingredientId,
      kind: "ingredient",
      sourceId: "1052",
      name: "Ice Cream Mix Sftsr Van 10%",
      cells: cells(prepCells),
      quantity: "10",
      unit: "oz",
      row: "89",
      file: "MOOYAH.xlsx",
      sheet: "in",
    },
  ]);
  assert.equal(flag.workbookYield, null);
  assert.equal(flag.estimate, null);
  assert.equal(flag.estimateBasis, null);
  assert.equal(
    flag.question,
    "How much of the BIG MOO SHAKE prep goes into one Big Moo Shake?",
  );
  const purchase: MonthlyPurchase = {
    ingredient_id: "1052",
    product_id: "liquid-mix",
    month: "2026-10",
    date: "2026-10-04",
    product_name: "Mix",
    store_id: "141",
    pack: "2 x 2.5 GAL",
    costing_pack: "1 x 734 OZ",
    cases: "1",
    spend: "24",
    conversion_reason: "Assumption — Ops pending",
  };
  const native = flags([menu, prep], today, [purchase]);
  assert.equal(native.length, 1);
  const [conversion] = native;
  assert.equal(conversion.id, "portion_group:1052:oz:fl oz");
  assert.equal(conversion.recipeId, prep.id);
  assert.equal(conversion.ingredientId, mix.ingredientId);
  assert.deepEqual(conversion.purchasePortion, {
    ingredientId: "1052",
    ingredientName: mix.name,
    unit: "fl oz",
    workbookAmount: "10 oz",
  });
  assert.deepEqual(
    conversion.portionGroup?.members.find((m) => m.recipeId === menu.id),
    {
      flagId: flag.id,
      recipeId: menu.id,
      recipeName: menu.name,
      sourceQuantity: 10,
      workbookAmount: "1 20 OZ SHAKE",
      viaPrep: { id: prep.id, name: prep.name, workbookAmount: "10 oz" },
    },
  );
  assert.equal(
    native[0].expectedRevision,
    flags([prep, menu], today, [purchase])[0].expectedRevision,
  );
  assert.notEqual(
    native[0].expectedRevision,
    flags([prep, { ...menu, latestRevision: "changed" }], today, [purchase])[0]
      .expectedRevision,
  );
  const foreignSource = flags(
    [prep, { ...menu, sourceSystem: "other" }],
    today,
    [purchase],
  );
  assert.ok(!foreignSource.some((f) => f.portionGroup));
  // A later supplier can sell the same mix in weight. The inherited conversion
  // then prices both dimensions, without reopening the menu ingredient question.
  const resolved = costGraphAt("mooyah", [prep, menu], today, [
    {
      ingredientId: "1052",
      sourceUnit: "oz",
      purchaseUnit: "fl oz",
      quantity: 0.75,
      effectiveDate: today,
      reviewedMembers: {
        [`portion:${prep.id}:${mix.id}`]: { sourceQuantity: 10 },
      },
    },
  ]);
  const weightSupplier = { ...purchase, pack: "1 x 1 LB", costing_pack: null };
  const afterSupplierChange = collectRecipeFlags(
    "mooyah",
    today,
    [prep, menu],
    resolved,
    choices,
    [weightSupplier],
    [],
    { start: "2026-10-01", end: today },
  );
  assert.ok(!afterSupplierChange.some((f) => f.purchasePortion));
  assert.equal(
    afterSupplierChange.find((f) => f.recipeId === menu.id)?.estimate,
    null,
  );
  const renamed = {
    ...menu,
    name: "Renamed menu",
    components: menu.components,
  };
  const copy = {
    ...recipe("Copied menu", "copy-id", []),
    id: "standalone-copy",
    originRecipeId: menu.id,
    editorCreated: true,
    versions: [
      {
        effectiveDate: today,
        baseline: false,
        name: "Copied menu",
        kind: "menu",
        batchYieldOz: null,
        components: menu.components,
      },
    ],
  };
  const [copyFlag] = collectRecipeFlags(
    "mooyah",
    today,
    [menu, prep, copy],
    [{ ...renamed, id: copy.id }, prep],
    choices,
    [],
    [],
    null,
  );
  assert.deepEqual(copyFlag.recipeSource, {
    id: copy.id,
    name: "Renamed menu",
    sourceId: null,
    workbookId: menu.id,
    workbookSourceId: "147",
    workbookName: "Big Moo Shake",
    kind: "menu",
  });
  assert.deepEqual(copyFlag.workbookLine, flag.workbookLine);
});

test("original cells distinguish a recorded blank, a missing column and an unmatched current line", () => {
  const base = {
    ...ingredient("ingredient", "1", "scoop"),
    name: "New name",
    workbookRecord: {
      "Master ID": "007",
      "Item Type": "INGR",
      "Child Item Name": "",
      Quantity: "1.000",
      "Recipe Unit": "SCOOP ",
      _source_row: "32",
      _source_sheet: "Recipe sheet",
      _source_file: "Portions.xlsx",
      internalField: "ignored",
    },
  };
  const saved = recipe("Menu", "007", [base]);
  const [flag] = flags([saved]);
  assert.equal(flag.workbookLine?.cells?.length, 8);
  assert.equal(flag.workbookLine?.file, "Portions.xlsx");
  assert.equal(flag.workbookLine?.sheet, "Recipe sheet");
  assert.equal(flag.workbookLine?.unit, "SCOOP ");
  assert.equal(flag.workbookLine?.quantity, "1.000");
  const original = Object.fromEntries(
    flag.workbookLine!.cells!.map((cell) => [cell.column, cell.value]),
  );
  assert.equal(original["Master ID"], "007");
  assert.equal(original["Child Item Name"], "");
  assert.equal(original["Master Item Name"], null);
  assert.equal(original.internalField, undefined);
  const noSource = flags([
    recipe("Menu", "other", [{ ...base, workbookRecord: null }]),
  ]);
  assert.equal(noSource[0].workbookLine?.cells, null);
  const swapped = {
    ...saved,
    components: [
      { ...base, ingredientId: "replacement", name: "Different ingredient" },
    ],
  };
  const [afterSwap] = collectRecipeFlags(
    "mooyah",
    today,
    [saved],
    [swapped],
    choices,
    [],
    [],
    null,
  );
  assert.equal(afterSwap.workbookLine, null);
});

test("verified numeric General quantities keep their original XML alongside Excel's display", () => {
  const workbookFile = "Mooayh_recipe - EXPORT 9.29.26.xlsx";
  const workbookSha256 =
    "e64ca6958f616d71992b3a208843f501dbfaca2f81e55043b26893244c58d44d";
  const source = {
    ...ingredient("ingredient", "1", "scoop"),
    workbookRecord: {
      "Master ID": "007",
      Quantity: "4.1200000000000001E-2",
      _source_file: workbookFile,
      _source_sheet: "in",
      _source_row: "22",
    },
  };
  const r = {
    ...recipe("Menu", "007", [source]),
    workbookFile,
    workbookSha256,
  };
  const cells = flags([r])[0].workbookLine!.cells!;
  assert.deepEqual(
    cells.find((c) => c.column === "Quantity"),
    {
      column: "Quantity",
      value: "4.1200000000000001E-2",
      displayValue: "0.0412",
    },
  );
  assert.deepEqual(
    cells.find((c) => c.column === "Master ID"),
    { column: "Master ID", value: "007" },
  );
  const other = flags([{ ...r, workbookSha256: null }])[0].workbookLine!.cells!;
  assert.deepEqual(
    other.find((c) => c.column === "Quantity"),
    {
      column: "Quantity",
      value: "4.1200000000000001E-2",
    },
  );
});

test("direct purchase portions use compatible dimensions and date-effective confirmations", () => {
  const pack = (label: string): MonthlyPurchase => ({
    ingredient_id: "input",
    product_id: "product",
    month: "2026-10",
    store_id: "141",
    pack: label,
    spend: "8",
    cases: "1",
  });
  const menu = (unit: string) =>
    recipe("Item", "unmapped", [ingredient("input", "2", unit)]);
  for (const [portion, buying] of [
    ["oz", "1 x 5 LB"],
    ["grams", "1 x 8 ounces"],
    ["ml", "2 x 1 GAL"],
    ["quarts", "2 x 32 FL OZ"],
    ["ea", "2 x 4 CT"],
  ]) {
    assert.deepEqual(flags([menu(portion)], today, [pack(buying)]), []);
  }
  assert.deepEqual(
    flags([menu("ea")], today, [
      { ...pack("240 x 2.4 OZ"), costing_pack: "240 x 1 EA" },
    ]),
    [],
  );
  assert.equal(
    flags([menu("ea")], today, [
      { ...pack("1 x 23 LB"), costing_pack: "60 x 1 EA" },
    ])[0].purchasePortion?.unit,
    "oz",
  );
  const verified = {
    ...pack("12 x 32OZ"),
    costing_pack: "12 x 32 FL OZ",
    conversion_reason:
      "Manufacturer/GTIN-verified fluid volume: example verified carton.",
  };
  assert.deepEqual(flags([menu("fl oz")], today, [verified]), []);
  assert.equal(
    flags([menu("oz")], today, [verified])[0].purchasePortion?.unit,
    "fl oz",
  );
  const ounces = {
    ...pack("2 x 1 GL"),
    costing_pack: "1 x 20 OZ",
    conversion_confirmation: "Ops confirmed",
  };
  assert.deepEqual(flags([menu("oz")], today, [ounces]), []);
  assert.equal(
    flags([menu("fl oz")], today, [pack("1 x 5 LB")])[0]?.purchasePortion?.unit,
    "oz",
  );
  assert.equal(
    flags([menu("ladle")], today, [pack("1 x 5 LB")])[0]?.purchasePortion?.unit,
    "oz",
  );
  const dated = menu("oz");
  dated.versions = [
    {
      effectiveDate: today,
      baseline: false,
      name: dated.name,
      kind: "menu",
      batchYieldOz: null,
      components: [
        {
          ...dated.components[0],
          purchasePortion: {
            ingredientId: "input",
            unit: "fl oz",
            quantity: 2,
          },
        },
      ],
    },
  ];
  assert.equal(flags([dated], "2026-11-23", [pack("1 x 1 GAL")]).length, 1);
  assert.deepEqual(flags([dated], today, [pack("1 x 1 GAL")]), []);
  assert.equal(
    flags([dated], today, [pack("1 x 1 LB")])[0].purchasePortion?.unit,
    "oz",
  );
  const compatibleEdit = menu("oz");
  compatibleEdit.versions = [
    {
      effectiveDate: today,
      baseline: false,
      name: compatibleEdit.name,
      kind: "menu",
      batchYieldOz: null,
      components: [ingredient("input", "2", "fl oz")],
    },
  ];
  assert.deepEqual(flags([compatibleEdit], today, [pack("1 x 1 GAL")]), []);
});

test("a partial or unknown prep allocation or a multi-input prep cannot become an ingredient-per-serving question", () => {
  const input = ingredient("input", "2", "oz");
  const purchase: MonthlyPurchase = {
    ingredient_id: input.id,
    month: "2026-10",
    store_id: "141",
    pack: "1 x 1 GAL",
    spend: "12",
    cases: "1",
  };
  for (const [fraction, inputs] of [
    ["0.5", [input]],
    [null, [input]],
    ["1", [input, ingredient("other", "1", "oz")]],
  ] as const) {
    const prep = recipe("Prep", "unmapped-prep", [...inputs], "prep");
    const line = prepLine("edge", prep.id, "1", "scoop");
    if (fraction) line.evidence = { allocationFraction: fraction };
    const menu = recipe("Menu", "unmapped-menu", [line]);
    const issues = flags([menu, prep], today, [purchase]);
    assert.equal(
      issues.find((f) => f.recipeId === menu.id)?.purchasePortion,
      undefined,
    );
    assert.equal(
      issues.find((f) => f.recipeId === prep.id)?.purchasePortion?.unit,
      "fl oz",
    );
  }
});

test("a nested serving remains individual beside a group of comparable direct ingredient amounts", () => {
  const input = ingredient("mix", "5", "oz");
  const prep = recipe("Base", "prep", [input], "prep");
  const menu = recipe("Drink", "menu", [
    {
      ...prepLine("base-line", prep.id, "1", "portion"),
      evidence: { allocationFraction: 1 },
    },
    { ...input, id: "extra" },
  ]);
  const purchase: MonthlyPurchase = {
    ingredient_id: "mix",
    month: "2026-10",
    store_id: "141",
    pack: "1 x 1 GAL",
    cases: "1",
    spend: "12",
  };
  const issues = flags([prep, menu], today, [purchase]);
  const nested = issues.find((f) => f.id === "portion:Drink:base-line");
  assert.equal(
    nested?.question,
    "For line 1, how many fl oz of mix go into one Drink?",
  );
  const group = issues.find((f) => f.portionGroup);
  assert.deepEqual(
    group?.portionGroup?.members.map((m) => m.flagId),
    ["portion:Base:mix", "portion:Drink:extra"],
  );
  assert.equal(issues.length, 2);
});

test("a saved menu portion can suggest a conversion for its sole prep ingredient starting on its effective date", () => {
  const mix = ingredient("1052", "10", "oz");
  const prep = recipe("BIG MOO SHAKE", "2040", [mix], "prep");
  const line = prepLine("menu-line", prep.id, "1", "20 OZ SHAKE");
  const menu = recipe("Big Moo Shake", "147", [line]);
  const little = recipe("Other shake", "other", [
    ingredient("1052", "8", "oz"),
  ]);
  menu.versions = [
    {
      baseline: false,
      effectiveDate: today,
      name: menu.name,
      kind: menu.kind,
      batchYieldOz: null,
      components: [
        {
          ...line,
          purchasePortion: {
            ingredientId: "1052",
            quantity: 7.5,
            unit: "fl oz",
          },
        },
      ],
    },
  ];
  const purchase: MonthlyPurchase = {
    ingredient_id: "1052",
    month: "2026-10",
    store_id: "1",
    cases: "1",
    spend: "12",
    pack: "1 x 1 GAL",
  };
  const rows = [prep, menu, little];
  const group = (date: string, all = rows) =>
    flags(all, date, [purchase]).find(
      (flag) => flag.id === "portion_group:1052:oz:fl oz",
    )!;
  assert.equal(
    group("2026-11-23").portionGroup?.suggestedMeasurement,
    undefined,
  );
  const review = group(today);
  assert.deepEqual(review.portionGroup?.suggestedMeasurement, {
    recipeName: "Big Moo Shake",
    sourceQuantity: 10,
    purchaseQuantity: 7.5,
    quantityPerUnit: 0.75,
  });
  assert.equal(review.portionGroup?.members.length, 2);
  const afterReview = costGraphAt("mooyah", rows, today, [
    {
      ingredientId: "1052",
      sourceUnit: "oz",
      purchaseUnit: "fl oz",
      quantity: 0.75,
      effectiveDate: today,
      reviewedMembers: Object.fromEntries(
        review.portionGroup!.members.map((m) => [
          m.flagId,
          { sourceQuantity: m.sourceQuantity },
        ]),
      ),
    },
  ]);
  assert.deepEqual(
    collectRecipeFlags(
      "mooyah",
      today,
      rows,
      afterReview,
      choices,
      [purchase],
      [],
      { start: "2026-10-01", end: today },
    ),
    [],
  );
  assert.deepEqual(
    afterReview.map((r) => r.components[0].purchasePortion?.quantity),
    [7.5, 7.5, 6],
  );
  assert.equal(afterReview[1].components[0].sharedConversion, undefined);
  menu.versions[0].components[0].purchasePortion!.quantity = 10;
  assert.equal(
    group(today).portionGroup?.suggestedMeasurement?.quantityPerUnit,
    1,
  );
  assert.notEqual(group(today).expectedRevision, review.expectedRevision);
  const another = recipe("Second measurement", "different", [
    ingredient("1052", "4", "oz"),
  ]);
  another.versions = [
    {
      baseline: false,
      effectiveDate: today,
      name: another.name,
      kind: another.kind,
      batchYieldOz: null,
      components: [
        {
          ...another.components[0],
          purchasePortion: { ingredientId: "1052", quantity: 3, unit: "fl oz" },
        },
      ],
    },
  ];
  assert.equal(
    group(today, [...rows, another]).portionGroup?.suggestedMeasurement,
    undefined,
  );
  assert.equal(
    group(today, [prep, little, another]).portionGroup?.suggestedMeasurement
      ?.quantityPerUnit,
    0.75,
  );
  // A newly added second use or revised prep does not establish a shared density.
  menu.versions[0].components.push({ ...mix, id: "another-input" });
  assert.equal(group(today).portionGroup?.suggestedMeasurement, undefined);
  menu.versions[0].components.pop();
  prep.versions = [
    {
      baseline: false,
      effectiveDate: today,
      name: prep.name,
      kind: prep.kind,
      batchYieldOz: null,
      components: [mix],
    },
    {
      baseline: false,
      effectiveDate: "2026-10-09",
      name: prep.name,
      kind: prep.kind,
      batchYieldOz: null,
      components: [ingredient("1052", "15", "oz")],
    },
  ];
  assert.equal(group(today).portionGroup?.suggestedMeasurement, undefined);
});

test("avocado amounts share one per-each measurement and keep workbook quantities and exceptions", () => {
  const prices: MonthlyPurchase[] = [
    {
      ingredient_id: "avocado",
      month: "2026-01",
      store_id: "141",
      pack: "1 x 25 LB",
      cases: "1",
      spend: "20",
    },
  ];
  const a = recipe("Avocado Burger", "burger", [
    ingredient("avocado", "0.25", "ea"),
  ]);
  const b = recipe("Catering", "catering", [
    ingredient("avocado", "1.25", "each"),
  ]);
  const c = recipe(
    "AVOCADO - SLICED",
    "prep",
    [ingredient("avocado", "2", "ea")],
    "prep",
  );
  const custom = recipe("Custom", "custom", [
    { ...ingredient("avocado", "1", "ea"), portionConfirmed: true },
  ]);
  const unknown = recipe("Unknown", "unknown", [
    ingredient("avocado", "", "ea"),
  ]);
  const countUnit = recipe("Scoop", "scoop", [
    ingredient("avocado", "1", "scoop"),
  ]);
  const all = flags([a, b, c, custom, unknown, countUnit], today, prices);
  const group = all.find((f) => f.portionGroup)!;
  assert.equal(group.id, "portion_group:avocado:ea:oz");
  assert.equal(
    group.question,
    "How many oz does one avocado weigh as purchased?",
  );
  assert.deepEqual(
    group.portionGroup!.members.map((m) => [m.flagId, m.sourceQuantity]).sort(),
    [
      ["portion:AVOCADO - SLICED:avocado", 2],
      ["portion:Avocado Burger:avocado", 0.25],
      ["portion:Catering:avocado", 1.25],
    ],
  );
  assert.equal(all.filter((f) => !f.portionGroup).length, 3);
  assert.notEqual(
    group.expectedRevision,
    flags([a, b], today, prices)[0].expectedRevision,
  );
  assert.equal(
    group.expectedRevision,
    flags([b, c, a], today, prices)[0].expectedRevision,
  );
});

test("a shared measurement pools weight and count purchases across stores without replacing individual portions", () => {
  const taco = recipe("Avocado", "test", [ingredient("avocado", "0.25", "ea")]);
  const weight = {
    ingredient_id: "avocado",
    month: "2026-11",
    date: "2026-11-01",
    store_id: "1",
    pack: "1 x 16 LB",
    cases: "1",
    spend: "32",
  };
  const count = { ...weight, store_id: "2", pack: "1 x 8 EA", spend: "16" };
  const rule = {
    ingredientId: "avocado",
    sourceUnit: "ea",
    purchaseUnit: "oz",
    quantity: 8,
    effectiveDate: "2026-01-01",
  } as const;
  const graph = applyRecipeUnitConversions([taco], [rule], today);
  const costs = calculateRecipeCostHistory(
    taco.id,
    graph,
    [weight, count],
    true,
  );
  const totals = costs.histories.map((h) => [h.storeId, h.summary.total]);
  // Store 1: $2/lb x 2 oz. Store 2: $2/each x 1/4. Combined: $48 / (32+8) equivalent avocados x 1/4.
  assert.deepEqual(totals, [
    [null, 0.3],
    ["1", 0.25],
    ["2", 0.5],
  ]);
  const explicit = {
    ...taco,
    components: [
      {
        ...taco.components[0],
        purchasePortion: {
          ingredientId: "avocado",
          quantity: 4,
          unit: "oz" as const,
        },
      },
    ],
  };
  assert.equal(
    applyRecipeUnitConversions([explicit], [rule], today)[0],
    explicit,
  );
});

test("Batch review combines workbook multipliers for one prep and preserves unrelated units, identities and confirmed exceptions", () => {
  const source = recipe(
    "Campfire Prep",
    "2060",
    [ingredient("mayo", "8", "fl oz")],
    "prep",
  );
  const other = { ...source, id: "different-prep", sourceId: "unused-id" };
  const side = recipe("Campfire Sauce", "1222", [
    prepLine("2-batches", source.id, "2", "Batch"),
  ]);
  const burger = recipe("Burger", "1209", [
    prepLine("1-batch", source.id, "1", "BATCH"),
  ]);
  const confirmed = prepLine("kept", source.id, "4", "Batch");
  confirmed.evidence = {
    allocationFraction: 0.5,
    opsConfirmedAllocation: { confirmation: "Plated portion verified" },
  };
  const custom = recipe("Custom", "9", [
    confirmed,
    {
      ...prepLine("edited", source.id, "3", "Batch"),
      sharedSourceIneligible: true,
    },
    prepLine("other-unit", source.id, "1", "cup holder"),
    prepLine("different", other.id, "5", "Batch"),
  ]);
  const rows = [side, burger, source, other, custom];
  const related = flags(rows).find((f) => f.id === `prep_batch:${source.id}`)!;
  assert.deepEqual(
    related.portionGroup!.members.map((m) => [
      m.flagId,
      m.workbookAmount,
      m.sourceQuantity,
    ]),
    [
      ["portion:Burger:1-batch", "1 BATCH", 1],
      ["portion:Campfire Sauce:2-batches", "2 Batch", 2],
    ],
  );
  assert.deepEqual(related.allowedUnits, ["fl oz"]);
  assert.equal(
    related.question,
    "How many fl oz of Campfire Prep does 1 workbook Batch represent?",
  );
  assert.deepEqual(
    flags(rows)
      .filter((f) => f.id.startsWith("prep_batch:"))
      .map((f) => f.id)
      .sort(),
    [`prep_batch:${source.id}`, `prep_batch:${other.id}`].sort(),
  );
  assert.equal(
    related.expectedRevision,
    flags([...rows].reverse()).find((f) => f.id === related.id)!
      .expectedRevision,
  );
  assert.notEqual(
    related.expectedRevision,
    flags([
      ...rows.filter((r) => r !== source),
      { ...source, latestRevision: "changed-prep" },
    ]).find((f) => f.id === related.id)!.expectedRevision,
  );
});

test("scoped drink servings and unresolved prep links never enter a generic Batch confirmation", () => {
  const syrup = ingredient("syrup", "32", "fl oz");
  const punch = recipe("Tractor Punch", "2035", [syrup], "prep");
  const tea = recipe(
    "Unsweet Tea",
    "2034",
    [ingredient("tea-bags", "2.75", "ea")],
    "prep",
  );
  const lemonade = recipe("Catering Lemonade Gallon", "585", [
    prepLine("wrong-prep", tea.id, "128", "Batch"),
  ]);
  const iced = recipe("Fountain Iced Tea", "901", [
    prepLine("tea", tea.id, "30", "Batch"),
  ]);
  const fountain = recipe(
    "FOUNTAIN DRINK - REGULAR",
    "2030",
    [
      {
        ...prepLine("concentrate", punch.id, "0.123", "Batch"),
        evidence: {
          allocationFraction: "0.0046125",
          estimatedServingAllocation: {
            ruleId: "fountain",
            assumption: "weighted concentrate",
          },
        },
      },
    ],
    "prep",
  );
  const tractor = recipe("Tractor Refill", "1156", [
    prepLine("prepared-drink", punch.id, "5.55", "Batch"),
  ]);
  const result = flags([punch, tea, lemonade, iced, fountain, tractor]);
  assert.ok(!result.some((f) => f.recipeId === lemonade.id));
  assert.deepEqual(
    result.find((f) => f.id === `prep_batch:${tea.id}`)?.allowedUnits,
    ["fl oz"],
  );
  assert.ok(
    result.some((f) => f.id === "portion:Tractor Refill:prepared-drink"),
  );
  assert.ok(
    result.some((f) => f.id === "portion:FOUNTAIN DRINK - REGULAR:concentrate"),
  );
  assert.equal(
    result.some((f) => f.id === `prep_batch:${punch.id}`),
    false,
  );
  assert.deepEqual(
    result
      .find((f) => f.id === `prep_batch:${tea.id}`)!
      .portionGroup!.members.map((m) => m.recipeName),
    [iced.name],
  );
  const corrected = recipe(lemonade.name, "585", [
    prepLine("corrected", punch.id, "128", "Batch"),
  ]);
  assert.ok(flags([corrected, punch]).some((f) => f.recipeId === corrected.id));
});

test("the workbook Batch question names the physical units available for the prep", () => {
  const weight = recipe(
    "Onion",
    "weight",
    [ingredient("onion", "5", "oz")],
    "prep",
  );
  const mixed = recipe(
    "House mix",
    "mixed",
    [ingredient("onion", "1", "oz"), ingredient("oil", "2", "fl oz")],
    "prep",
  );
  const parent = recipe("Burger", "burger", [
    prepLine("onion-line", weight.id, "2", "Batch"),
    prepLine("mix-line", mixed.id, "1", "Batch"),
  ]);
  const review = flags([parent, weight, mixed]);
  for (const [prep, units] of [
    [weight, ["oz"]],
    [mixed, ["oz", "fl oz"]],
  ] as const) {
    const flag = review.find((f) => f.id === `prep_batch:${prep.id}`)!;
    assert.deepEqual(flag.allowedUnits, units);
    assert.equal(
      flag.question,
      `How many ${units.join(" or ")} of ${prep.name} does 1 workbook Batch represent?`,
    );
  }
});

test("a later incompatible batch yield requests one matching yield without reversing a reviewed Batch mapping", () => {
  const prep = recipe(
    "House prep",
    "house",
    [ingredient("syrup", "2", "fl oz")],
    "prep",
  );
  const menu = recipe("Menu", "test", [
    prepLine("edge", prep.id, "2", "Batch"),
  ]);
  prep.versions = [
    {
      effectiveDate: "2026-11-25",
      baseline: false,
      name: prep.name,
      kind: "prep",
      batchYieldOz: 4,
      components: prep.components,
    },
  ];
  const rows = [prep, menu];
  const measurement = {
    prepId: prep.id,
    unit: "fl oz" as const,
    quantity: 2,
    effectiveDate: "2026-11-24",
  };
  const issues = (date: string) =>
    collectRecipeFlags(
      "mooyah",
      date,
      rows,
      costGraphAt("mooyah", rows, date, [], [measurement]),
      choices,
      [],
      [],
      null,
    );
  assert.deepEqual(
    issues("2026-11-25").map((f) => [f.id, f.allowedUnits]),
    [[`prep_yield:${prep.id}`, ["fl oz", "oz", "lb"]]],
  );
  prep.versions.unshift({
    ...prep.versions[0],
    effectiveDate: "2026-11-26",
    batchYieldOz: null,
    batchYieldFlOz: 8,
  });
  assert.deepEqual(issues("2026-11-26"), []);
});
