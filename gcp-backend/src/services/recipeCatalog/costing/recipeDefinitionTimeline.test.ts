import assert from "node:assert/strict";
import test from "node:test";
import {
  costGraphAt,
  datedCostHistory,
  type CostRecipeRow,
  type CostVersion,
} from "./recipeDefinitionTimeline";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryComponent,
  type MonthlyPurchase,
} from "./recipeCostHistory";
import type { PrepBatchMeasurement } from "../prepBatchMeasurements";

function line(
  id: string,
  quantity: string,
  unit: string,
  childId: string | null = null,
): HistoryComponent {
  return {
    id,
    name: id,
    quantity,
    unit,
    sourceQuantity: quantity,
    sourceUnit: unit,
    ingredientId: childId ? null : "beef",
    childId,
  };
}
function version(date: string, amount: string, yieldOz = 16): CostVersion {
  return {
    effectiveDate: date,
    baseline: false,
    name: "Prep",
    kind: "prep",
    batchYieldOz: yieldOz,
    components: [line("beef-line", amount, "oz")],
  };
}
function purchase(date: string, price: string): MonthlyPurchase {
  return {
    ingredient_id: "beef",
    date,
    month: date.slice(0, 7),
    store_id: "A",
    product_id: "p",
    pack: "1 x 1 LB",
    cases: "1",
    spend: price,
  };
}

test("one prep Batch scales every matching serving, with no inferred yield or changes to line overrides", () => {
  const source = (id: string, count: string) =>
    line(id, count, "Batch", "sauce");
  const exception = {
    ...line("override", "4", "fl oz", "sauce"),
    portionConfirmed: true,
    sourceQuantity: "2",
    sourceUnit: "Batch",
  };
  const parent: CostRecipeRow = {
    id: "orders",
    sourceId: "orders",
    name: "Orders",
    kind: "menu",
    components: [
      source("standalone", "2"),
      source("burger", "1"),
      exception,
      { ...source("other-prep", "1"), childId: "different" },
      {
        ...source("allocated", "2"),
        evidence: {
          allocationFraction: 0.25,
          opsConfirmedAllocation: { confirmation: "Measured portion" },
        },
      },
      { ...source("edited", "2"), sharedSourceIneligible: true },
      source("no-portion", "0"),
      {
        ...source("estimated", "2"),
        quantity: "10",
        unit: "fl oz",
        evidence: {
          allocationFraction: 0.9,
          opsConfirmedAllocation: { confirmation: "Finished yield verified" },
          estimatedServingAllocation: {
            displayQuantity: "10",
            displayUnit: "fl oz",
            assumption: "Serving estimate",
          },
        },
      },
    ],
  };
  const prep: CostRecipeRow = {
    id: "sauce",
    name: "Sauce",
    sourceId: "sauce",
    kind: "prep",
    components: [line("mayo", "12", "fl oz")],
  };
  const mapping: PrepBatchMeasurement = {
    prepId: "sauce",
    effectiveDate: "2026-02-01",
    quantity: 1.5,
    unit: "fl oz",
  };
  function allocations(date: string, child: CostRecipeRow, entry = mapping) {
    const [recipe, batch] = costGraphAt(
      "mooyah",
      [parent, child],
      date,
      [],
      [entry],
    );
    return recipe.components.map((component) => [
      component.prepBatchMeasurement != null,
      component.childId === batch.id
        ? (prepFraction(recipe, component, batch)?.fraction ?? null)
        : null,
    ]);
  }
  assert.deepEqual(allocations("2026-01-31", prep).slice(0, 2), [
    [false, null],
    [false, null],
  ]);
  // The workbook ingredient volumes are not evidence of finished output.
  assert.deepEqual(allocations("2026-02-01", prep).slice(0, 2), [
    [true, null],
    [true, null],
  ]);
  const mapped = allocations("2026-02-01", { ...prep, batchYieldFlOz: 12 });
  assert.deepEqual(mapped.slice(0, 3), [
    [true, 3 / 12],
    [true, 1.5 / 12],
    [false, 4 / 12],
  ]);
  assert.ok(mapped.slice(3, 7).every(([applied]) => !applied));
  // A serving allocation remains a recipe-specific decision, including for
  // historical conversions that predate the stored list of reviewed rows.
  assert.deepEqual(mapped[7], [false, 10 / 12]);
  assert.deepEqual(
    allocations("2026-02-01", { ...prep, batchYieldOz: 12 }).slice(0, 2),
    [
      [true, null],
      [true, null],
    ],
  );
  assert.deepEqual(
    allocations(
      "2026-02-01",
      { ...prep, batchYieldOz: 12 },
      { ...mapping, unit: "oz" },
    ).slice(0, 2),
    [
      [true, 3 / 12],
      [true, 1.5 / 12],
    ],
  );
  assert.deepEqual(
    allocations("2026-02-01", prep, {
      ...mapping,
      unit: "batch",
      quantity: 1,
    }).slice(0, 2),
    [
      [true, 2],
      [true, 1],
    ],
  );
  assert.deepEqual(
    parent.components
      .slice(0, 2)
      .map((c) => [c.sourceQuantity, c.sourceUnit, c.quantity, c.unit]),
    [
      ["2", "Batch", "2", "Batch"],
      ["1", "Batch", "1", "Batch"],
    ],
  );
});

test("scoped Batch reviews price only their listed lines, unaltered workbook quantities and rule interpretations", () => {
  const prep: CostRecipeRow = {
    id: "sauce",
    sourceId: "sauce",
    name: "Sauce",
    kind: "prep",
    batchYieldFlOz: 12,
    components: [line("base", "12", "fl oz")],
  };
  const parent: CostRecipeRow = {
    id: "burger",
    sourceId: "burg",
    name: "Burger",
    kind: "menu",
    components: [
      line("sale", "1", "Batch", prep.id),
      line("side", "2", "Batch", prep.id),
      line("new", "3", "Batch", prep.id),
      line("edited", "4", "Batch", prep.id),
      {
        ...line("different-rule", "1", "Batch", prep.id),
        evidence: {
          acceptedAllocation: {
            id: "new-rule",
            prepId: "sauce",
            sourceRecipeUnit: "Batch",
            flOzPerRecipeUnit: "1.5",
          },
        },
      },
    ],
  };
  const measurements: PrepBatchMeasurement[] = [
    {
      prepId: prep.id,
      unit: "fl oz",
      quantity: 2,
      effectiveDate: "2026-02-01",
      reviewedMembers: {
        "portion:burger:sale": { sourceQuantity: 1, basis: "workbook" },
        "portion:burger:edited": { sourceQuantity: 2, basis: "workbook" },
        "portion:burger:different-rule": {
          sourceQuantity: 1,
          basis: "workbook",
        },
      },
    },
    {
      prepId: prep.id,
      unit: "fl oz",
      quantity: 3,
      effectiveDate: "2026-02-01",
      reviewedMembers: {
        "portion:burger:side": { sourceQuantity: 2, basis: "workbook" },
      },
    },
  ];
  const [resolved] = costGraphAt(
    "mooyah",
    [parent, prep],
    "2026-02-02",
    [],
    measurements,
  );
  assert.deepEqual(
    resolved.components.map((l) => [l.id, l.unit, l.quantity]),
    [
      ["sale", "fl oz", "2"],
      ["side", "fl oz", "6"],
      ["new", "Batch", "3"],
      ["edited", "Batch", "4"],
      ["different-rule", "Batch", "1"],
    ],
  );
});

test("nested prep and purchasing dates resolve separately; a scheduled change never prices an earlier month", () => {
  const rows: CostRecipeRow[] = [
    {
      id: "burger",
      sourceId: "burger",
      name: "Burger",
      kind: "menu",
      components: [line("sauce", "8", "oz", "prep")],
    },
    {
      id: "prep",
      sourceId: "prep",
      name: "Prep",
      kind: "prep",
      components: [line("beef-line", "8", "oz")],
      versions: [
        version("2026-04-01", "3"),
        version("2026-02-01", "16"),
        version("2026-01-01", "8"),
      ],
    },
  ];
  const history = datedCostHistory(
    "mooyah",
    "burger",
    rows,
    costGraphAt("mooyah", rows, "2026-03-31"),
    [purchase("2026-01-05", "8"), purchase("2026-03-10", "16")],
    true,
    "2026-03-31",
    { sourceStart: "2026-01-01", sourceEnd: "2026-03-31" },
  );
  assert.deepEqual(
    history.histories[0].months.map((m) => m.total),
    [2, 4, 8],
  );
  assert.equal(history.histories[0].summary.total, 8);
  assert.equal(history.histories[0].summary.lines[0].priceEnd, "2026-03-10");
});

test("a recipe created after the last invoice has no prior history and uses the last known price", () => {
  const recipe: CostRecipeRow = {
    id: "new",
    sourceId: "new",
    name: "New",
    kind: "menu",
    components: [],
    editorCreated: true,
    versions: [
      { ...version("2026-02-15", "4"), kind: "menu", batchYieldOz: null },
    ],
  };
  const rows = [recipe];
  assert.equal(costGraphAt("mooyah", rows, "2026-02-01").length, 0);
  const result = datedCostHistory(
    "mooyah",
    "new",
    rows,
    costGraphAt("mooyah", rows, "2026-02-20"),
    [purchase("2026-01-10", "8")],
    true,
    "2026-02-20",
    { sourceStart: "2026-01-01", sourceEnd: "2026-01-31" },
  );
  assert.deepEqual(
    result.histories[0].months.map((m) => [m.month, m.total, m.priceEnd]),
    [["2026-02", 2, "2026-01-10"]],
  );
  assert.equal(result.histories[0].summary.total, 2);
});

test("Iceburger portion confirmation prices earlier matching recipes using purchases available then", () => {
  const rows: CostRecipeRow[] = [
    {
      id: "burger",
      sourceId: "436",
      name: "Burger",
      kind: "menu",
      components: [line("portion", "1", "1/3 PAN", "lettuce-prep")],
    },
    {
      id: "lettuce-prep",
      sourceId: "2007",
      name: "LETTUCE - ICEBURGER CUPS",
      kind: "prep",
      components: [
        {
          ...line("heads", "3", "ea"),
          ingredientSourceId: "1062",
          ingredientId: "lettuce",
        },
      ],
    },
  ];
  const purchases = [
    {
      ...purchase("2026-11-03", "27"),
      ingredient_id: "lettuce",
      pack: "1 x 9 CT",
    },
  ];
  function monthly(date: string, sourceEnd: string) {
    return datedCostHistory(
      "mooyah",
      "burger",
      rows,
      costGraphAt("mooyah", rows, date),
      purchases,
      true,
      date,
      { sourceStart: "2026-11-01", sourceEnd },
    ).histories[0].months.map((m) => ({
      month: m.month,
      total: m.total,
      priceEnd: m.priceEnd,
      confirmed: m.opsConfirmations.length > 0,
      estimated: m.assumptions.length > 0,
    }));
  }
  const november = {
    month: "2026-11",
    total: 1,
    priceEnd: "2026-11-03",
    confirmed: true,
    estimated: false,
  };
  const december = { ...november, month: "2026-12" };
  assert.deepEqual(monthly("2026-12-01", "2026-12-01"), [november, december]);
  assert.deepEqual(monthly("2026-12-02", "2026-12-02"), [november, december]);
  assert.deepEqual(monthly("2026-12-02", "2026-11-30"), [november]);
});

test("an explicit portion wins over same-number imported estimates and still needs its own prep yield", () => {
  const raw = line("onion", "1", "oz", "prep");
  const saved = { ...raw, portionConfirmed: true, portionRecordedHere: true };
  const burger: CostRecipeRow = {
    id: "burger",
    name: "Burger",
    sourceId: "burger",
    kind: "menu",
    components: [
      { ...raw, evidence: { allocationFraction: 0.75, assumptionBased: true } },
    ],
    versions: [
      {
        effectiveDate: "2026-06-01",
        baseline: false,
        name: "Burger",
        kind: "menu",
        batchYieldOz: null,
        components: [saved],
      },
    ],
  };
  const prep: CostRecipeRow = {
    id: "prep",
    sourceId: "prep",
    kind: "prep",
    name: "Prep",
    components: [line("beef", "8", "oz")],
  };
  const graph = costGraphAt("mooyah", [burger, prep], "2026-06-02");
  assert.equal(graph[0].components[0].portionConfirmed, true);
  assert.equal(prepFraction(graph[0], graph[0].components[0], graph[1]), null);
  assert.equal(
    prepFraction(graph[0], graph[0].components[0], {
      ...graph[1],
      batchYieldOz: 8,
    })?.fraction,
    0.125,
  );
  assert.equal(
    costGraphAt("mooyah", [burger, prep], "2026-05-31")[0].components[0]
      .portionConfirmed,
    true,
  );
});

test("a workbook measurement carries back across an unrelated edit while recipe additions retain their dates", () => {
  const source = line("topping", "1", "1/6 PAN", "onions");
  const measured = {
    ...source,
    quantity: "0.5",
    unit: "oz",
    portionConfirmed: true,
    portionRecordedHere: true,
  };
  const extra = line("extra", "2", "oz");
  const menu: CostRecipeRow = {
    id: "menu",
    sourceId: "menu",
    kind: "menu",
    name: "Burger",
    components: [source],
    versions: [
      {
        ...version("2026-03-01", "0"),
        kind: "menu",
        batchYieldOz: null,
        components: [measured, extra],
      },
      {
        ...version("2026-02-01", "0"),
        kind: "menu",
        batchYieldOz: null,
        components: [source, extra],
      },
    ],
  };
  function portions(date: string) {
    return costGraphAt("mooyah", [menu], date)[0].components.map((l) => [
      l.id,
      l.quantity,
      l.unit,
    ]);
  }
  assert.deepEqual(portions("2026-01-31"), [["topping", "0.5", "oz"]]);
  assert.deepEqual(portions("2026-02-01"), [
    ["topping", "0.5", "oz"],
    ["extra", "2", "oz"],
  ]);
});

test("the latest portion correction applies throughout the matching formula, including backdated corrections", () => {
  const source = line("topping", "1", "1/6 PAN", "onions");
  const extra = line("extra", "2", "oz");
  const first = {
    ...source,
    quantity: "1",
    unit: "oz",
    portionConfirmed: true,
    portionRecordedHere: true,
  };
  const corrected = { ...first, quantity: "2" };
  const carried = { ...corrected, portionRecordedHere: false };
  const revision = (sequence: number, components: HistoryComponent[]) => ({
    ...version("2026-03-01", "0"),
    sequence,
    kind: "menu",
    batchYieldOz: null,
    components,
  });
  const menu: CostRecipeRow = {
    id: "menu",
    sourceId: "menu",
    kind: "menu",
    name: "Burger",
    components: [source],
    versions: [
      revision(3, [carried, extra]),
      revision(2, [corrected]),
      revision(1, [first]),
    ],
  };
  function amounts(row: CostRecipeRow, date: string) {
    return costGraphAt("mooyah", [row], date)[0].components.map((component) => [
      component.quantity,
      component.unit,
    ]);
  }
  assert.deepEqual(amounts(menu, "2026-02-28"), [["2", "oz"]]);
  assert.deepEqual(amounts(menu, "2026-03-01"), [
    ["2", "oz"],
    ["2", "oz"],
  ]);

  const april = {
    ...revision(4, [{ ...first, quantity: "2.5" }, extra]),
    effectiveDate: "2026-04-01",
  };
  const later = { ...menu, versions: [april, ...menu.versions!] };
  const backdated = {
    ...revision(5, [{ ...first, quantity: "0.75" }, extra]),
    effectiveDate: "2026-03-15",
  };
  const latest = { ...menu, versions: [april, backdated, ...menu.versions!] };
  for (const date of ["2026-02-28", "2026-03-15", "2026-04-01"]) {
    assert.deepEqual(amounts(later, date)[0], ["2.5", "oz"]);
    assert.deepEqual(amounts(latest, date)[0], ["0.75", "oz"]);
  }

  const actualEdit = revision(4, [{ ...source, quantity: "3" }, extra]);
  const revised = { ...menu, versions: [actualEdit, ...menu.versions!] };
  assert.deepEqual(amounts(revised, "2026-02-28"), [["1", "1/6 PAN"]]);
  assert.deepEqual(amounts(revised, "2026-03-01"), [
    ["3", "1/6 PAN"],
    ["2", "oz"],
  ]);
});

test("a confirmed workbook portion cannot cross a dated change of ingredient, prep, quantity, unit or removal", () => {
  const prepLine = line("topping", "1", "1/6 PAN", "onions");
  const ingredientLine = line("sauce", "1", "oz");
  const boundaries: Array<[string, HistoryComponent, HistoryComponent[]]> = [
    ["quantity changed", prepLine, [{ ...prepLine, quantity: "2" }]],
    ["workbook unit changed", prepLine, [{ ...prepLine, unit: "1/3 PAN" }]],
    ["prep swapped", prepLine, [{ ...prepLine, childId: "new-prep" }]],
    [
      "ingredient swapped",
      ingredientLine,
      [{ ...ingredientLine, ingredientId: "new-ingredient" }],
    ],
    ["line removed", prepLine, []],
    ["different line ID", prepLine, [{ ...prepLine, id: "new-topping" }]],
  ];
  for (const [label, source, intermediate] of boundaries) {
    const measured = {
      ...source,
      quantity: "0.5",
      unit: "oz",
      portionConfirmed: true,
      portionRecordedHere: true,
    };
    const menu: CostRecipeRow = {
      id: "menu",
      sourceId: "menu",
      kind: "menu",
      name: "Burger",
      components: [source],
      versions: [
        {
          ...version("2026-03-01", "0"),
          kind: "menu",
          batchYieldOz: null,
          components: [measured],
        },
        {
          ...version("2026-02-01", "0"),
          kind: "menu",
          batchYieldOz: null,
          components: intermediate,
        },
      ],
    };
    const earlier = costGraphAt("mooyah", [menu], "2026-01-31")[0]
      .components[0];
    assert.deepEqual(
      [earlier.quantity, earlier.unit, !!earlier.portionConfirmed],
      [source.quantity, source.unit, false],
      label,
    );
    assert.equal(
      costGraphAt("mooyah", [menu], "2026-03-01")[0].components[0]
        .portionConfirmed,
      true,
      label,
    );
  }
});

test("a recipe count edit and an inherited confirmation both retain their original effective dates", () => {
  const source = line("bags", "1", "ea");
  for (const [quantity, unit, recordedHere] of [
    ["2", "ea", true],
    ["0.5", "oz", false],
  ] as const) {
    const entered = {
      ...source,
      quantity,
      unit,
      portionConfirmed: true,
      portionRecordedHere: recordedHere,
    };
    const menu: CostRecipeRow = {
      id: "menu",
      sourceId: "menu",
      kind: "menu",
      name: "Tea",
      components: [source],
      versions: [
        {
          ...version("2026-03-01", "0"),
          kind: "menu",
          batchYieldOz: null,
          components: [entered],
        },
      ],
    };
    const earlier = costGraphAt("mooyah", [menu], "2026-02-28")[0]
      .components[0];
    assert.deepEqual(
      [earlier.quantity, earlier.unit, !!earlier.portionConfirmed],
      ["1", "ea", false],
    );
    const current = costGraphAt("mooyah", [menu], "2026-03-01")[0]
      .components[0];
    assert.deepEqual([current.quantity, current.unit], [quantity, unit]);
  }
});

test("editing the weight invalidates the original portion evidence and replaces old batch allocations", () => {
  const src = line("beef-line", "16", "oz");
  src.quantity = "8";
  src.evidence = {
    assumptionBased: true,
    assumptionLabel: "Original portion estimate",
  };
  const source: CostRecipeRow = {
    id: "prep",
    sourceId: "prep",
    name: "Prep",
    kind: "prep",
    components: [src],
    versions: [version("2026-06-01", "4", 20)],
  };
  const parentLine = line("sauce", "5", "oz", "prep");
  parentLine.evidence = { allocationFraction: 0.5 };
  const burger: CostRecipeRow = {
    id: "burger",
    sourceId: "burger",
    name: "Burger",
    kind: "menu",
    components: [parentLine],
  };
  const graph = costGraphAt("mooyah", [source, burger], "2026-07-01");
  const result = calculateRecipeCostHistory(
    "burger",
    graph,
    [purchase("2026-06-01", "16")],
    true,
    { summaryOnly: true },
  );
  assert.equal(result.histories[0].summary.total, 1);
  assert.equal(result.histories[0].summary.assumptions.length, 0);
  assert.equal(
    prepFraction(burger, line("sauce", "1", "PAN", "prep"), graph[0]),
    null,
  );
});

test("pending ingredient weight preserves known subtotal and provenance", () => {
  const source: CostRecipeRow = {
    id: "new",
    sourceId: "new",
    name: "New",
    kind: "menu",
    components: [
      line("known", "4", "oz"),
      { ...line("pending", "1", "pump"), ingredientId: "sauce" },
    ],
  };
  const result = calculateRecipeCostHistory(
    "new",
    [source],
    [purchase("2026-11-12", "8")],
    true,
    { summaryOnly: true },
  );
  const summary = result.histories[0].summary;
  assert.equal(summary.total, null);
  assert.equal(summary.knownSubtotal, 2);
  assert.equal(summary.requiredInputs - summary.pricedInputs, 1);
  assert.equal(summary.componentCosts[0].priceEnd, "2026-11-12");
  assert.equal(summary.componentCosts[1].priceEnd, null);
});

test("the most recently measured A1 bottle yield prices earlier portions of the same formulation", () => {
  const sauce = {
    ...line("a1-line", "16", "fl oz"),
    ingredientId: "steak-sauce",
    ingredientSourceId: "1101",
  };
  const measured: CostVersion = {
    ...version("2026-02-10", "16"),
    batchYieldOz: null,
    batchYieldFlOz: 8,
    components: [sauce],
  };
  const bottle: CostRecipeRow = {
    id: "bottle",
    sourceId: "2055",
    name: "A1 BOTTLE - LINE",
    kind: "prep",
    components: [sauce],
    versions: [
      { ...measured, effectiveDate: "2026-04-01", batchYieldFlOz: 32 },
      {
        ...measured,
        effectiveDate: "2026-03-01",
        batchYieldFlOz: null,
        batchYieldOz: 16,
      },
      measured,
    ],
  };
  const menu: CostRecipeRow = {
    id: "menu",
    sourceId: "menu",
    name: "Burger",
    kind: "menu",
    components: [line("A1", "1", "fl oz", bottle.id)],
  };
  const rows = [menu, bottle];
  const prices = [
    {
      ...purchase("2026-01-04", "64"),
      ingredient_id: "steak-sauce",
      pack: "1 x 1 GAL",
    },
  ];
  const january = costGraphAt("mooyah", rows, "2026-01-31");
  const allocation = prepFraction(
    january[0],
    january[0].components[0],
    january[1],
  );
  assert.equal(allocation?.fraction, 1 / 32);
  assert.equal(allocation?.assumption, null);
  const unmeasured = costGraphAt(
    "mooyah",
    [menu, { ...bottle, versions: [] }],
    "2026-01-31",
  );
  const estimate = prepFraction(
    unmeasured[0],
    unmeasured[0].components[0],
    unmeasured[1],
  );
  assert.match(estimate?.assumption ?? "", /nominal 16 fl oz fill.*row 473/);
  const history = datedCostHistory(
    "mooyah",
    menu.id,
    rows,
    costGraphAt("mooyah", rows, "2026-03-30"),
    prices,
    true,
    "2026-03-30",
    { sourceStart: "2026-01-01", sourceEnd: "2026-03-30" },
  );
  assert.deepEqual(
    history.histories[0].months.map((m) => m.total),
    [0.25, 0.25, 0.25],
  );
  assert.equal(history.histories[0].summary.total, 0.25);
  const changed = costGraphAt(
    "mooyah",
    [
      menu,
      {
        ...bottle,
        versions: [
          {
            ...measured,
            batchYieldFlOz: null,
            components: [{ ...sauce, quantity: "12", sourceQuantity: "12" }],
          },
        ],
      },
    ],
    "2026-02-28",
  );
  assert.equal(
    prepFraction(changed[0], changed[0].components[0], changed[1]),
    null,
  );
});

test("volume portions retain existing reviewed yield provenance for the matching Tractor formula only", () => {
  const menu: CostRecipeRow = {
    id: "menu",
    sourceId: "menu",
    kind: "menu",
    name: "Drink",
    components: [line("drink", "2", "fl oz", "batch")],
  };
  const input = {
    ...line("concentrate", "32", "fl oz"),
    ingredientSourceId: "1054",
  };
  const batch: CostRecipeRow = {
    id: "batch",
    sourceId: "2035",
    kind: "prep",
    name: "Farmers Punch",
    components: [input],
  };
  const fraction = (brand: string, child: CostRecipeRow) => {
    const [parent, prep] = costGraphAt(brand, [menu, child], "2026-02-01");
    return prepFraction(parent, parent.components[0], prep);
  };
  const farmers = fraction("mooyah", batch);
  assert.equal(farmers?.fraction, 2 / 304);
  assert.equal(farmers?.assumption, null);
  assert.match(farmers?.opsConfirmation ?? "", /304 fl oz/);
  const strawberry = fraction("mooyah", {
    ...batch,
    sourceId: "2036",
    components: [{ ...input, ingredientSourceId: "1055" }],
  });
  assert.equal(strawberry?.fraction, 2 / 304);
  assert.match(strawberry?.assumption ?? "", /Manufacturer/);
  assert.equal(strawberry?.opsConfirmation, undefined);
  assert.equal(
    fraction("mooyah", { ...batch, components: [input, input] }),
    null,
  );
  assert.equal(fraction("other", batch), null);
});

test("a parent purchase portion stops substituting a raw ingredient if its prep gains another input", () => {
  const portion = { ingredientId: "beef", unit: "ea" as const, quantity: 3 };
  const source = line("portion", "1", "batch", "prep");
  const parent: CostRecipeRow = {
    id: "parent",
    name: "Parent",
    kind: "menu",
    sourceId: "parent",
    components: [source],
    versions: [
      {
        ...version("2026-01-01", "1"),
        name: "Parent",
        kind: "menu",
        batchYieldOz: null,
        components: [{ ...source, purchasePortion: portion }],
      },
    ],
  };
  const january = version("2026-01-01", "16");
  const february = {
    ...january,
    effectiveDate: "2026-02-01",
    components: [
      ...january.components,
      { ...line("onion", "1", "oz"), ingredientId: "onion" },
    ],
  };
  const prep: CostRecipeRow = {
    id: "prep",
    sourceId: "prep",
    name: "Prep",
    kind: "prep",
    components: january.components,
    versions: [february, january],
  };
  const price = {
    ...purchase("2026-01-02", "16"),
    pack: "1 x 8 CT",
    costing_pack: "1 x 1 LB",
    conversion_reason: "Assumption — estimated portion weight",
  };
  const history = datedCostHistory(
    "mooyah",
    "parent",
    [parent, prep],
    costGraphAt("mooyah", [parent, prep], "2026-02-28"),
    [price],
    true,
    "2026-02-28",
    { sourceStart: "2026-01-01", sourceEnd: "2026-02-28" },
  );
  const [first, second] = history.histories[0].months;
  assert.equal(first.total, 6);
  assert.deepEqual(first.lines[0].assumptions, []);
  assert.match(first.lines[0].opsConfirmations[0], /3 ea/);
  assert.equal(second.total, null);
  assert.equal(second.knownSubtotal, null);
  assert.equal(second.requiredInputs, 2);
});
