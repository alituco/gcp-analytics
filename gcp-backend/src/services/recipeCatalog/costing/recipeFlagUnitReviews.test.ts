import assert from "node:assert/strict";
import test from "node:test";
import type { RecipeUnitConversion } from "../recipeUnitConversions";
import {
  calculateRecipeCostHistory,
  type HistoryComponent,
  type MonthlyPurchase,
} from "./recipeCostHistory";
import { costGraphAt, type CostRecipeRow } from "./recipeDefinitionTimeline";
import { collectRecipeFlags } from "./recipeFlags";

const date = "2026-12-01";
const choices = { ingredients: [], preps: [] };

function row(
  recipeId: string,
  kind: string,
  name: string,
  qty: string,
): CostRecipeRow {
  return {
    id: recipeId,
    sourceId: recipeId,
    latestRevision: recipeId + "-initial",
    name,
    kind,
    components: [
      {
        id: "line-" + recipeId,
        name: "Drink Lemonade Conc",
        ingredientId: "concentrate",
        ingredientSourceId: "1042",
        childId: null,
        quantity: qty,
        unit: "oz",
        sourceQuantity: qty,
        sourceUnit: "oz",
      },
    ],
  };
}

const purchase: MonthlyPurchase = {
  ingredient_id: "concentrate",
  date: "2026-11-23",
  month: "2026-11",
  store_id: "A",
  product_id: "carton",
  pack: "1 x 32 FL OZ",
  cases: "1",
  spend: "32",
};

test("one workbook-unit confirmation clears both lemonade questions and preserves the menu refill costing", () => {
  const rows = [
    row("734", "menu", "Fountain Lemonade", "1.88"),
    row("2058", "prep", "TRACTOR - LEMONADE", "32"),
  ];
  const flagsFor = (graph: CostRecipeRow[]) =>
    collectRecipeFlags("mooyah", date, rows, graph, choices, [purchase], [], {
      start: "2026-11-01",
      end: date,
    });
  const before = costGraphAt("mooyah", rows, date);
  const group = flagsFor(before).find(
    (f) => f.portionGroup?.mode === "workbook_unit",
  )!;
  assert.deepEqual(
    group
      .portionGroup!.members.map((m) => m.sourceQuantity)
      .sort((a, b) => a - b),
    [1.88, 32],
  );
  const confirmation: RecipeUnitConversion = {
    reviewKind: "workbook_unit",
    ingredientId: "concentrate",
    sourceUnit: "oz",
    purchaseUnit: "fl oz",
    quantity: 1,
    effectiveDate: date,
    reviewedMembers: Object.fromEntries(
      group.portionGroup!.members.map((m) => [
        m.flagId,
        { sourceQuantity: m.sourceQuantity, rule: m.unitRule },
      ]),
    ),
  };
  const after = costGraphAt("mooyah", rows, date, [confirmation]);
  const remaining = flagsFor(after);
  assert.deepEqual(remaining, []);
  assert.ok(Number(after[0].components[0].quantity) > 1.88);
  assert.equal(
    after[0].components[0].quantity,
    before[0].components[0].quantity,
  );
  assert.deepEqual(
    after.map((r) => r.components[0].sourceUnit),
    ["oz", "oz"],
  );
  for (const recipe of rows) {
    const cost = (graph: CostRecipeRow[]) =>
      calculateRecipeCostHistory(recipe.id, graph, [purchase], true)
        .histories[0].summary;
    if (recipe.kind === "menu") {
      // The menu drink has its own refill policy, independent of the prep's workbook unit.
      assert.equal(cost(after).total, cost(before).total);
    } else {
      assert.equal(cost(before).total, null);
      assert.equal(cost(after).total, 32);
      const earlier = costGraphAt("mooyah", rows, "2026-11-30", [confirmation]);
      assert.equal(cost(earlier).total, 32);
    }
    assert.equal(cost(after).opsConfirmations.length, 1);
    assert.equal(cost(after).assumptions.length > 0, recipe.kind === "menu");
  }
  assert.deepEqual(
    flagsFor(costGraphAt("mooyah", rows, "2026-11-30", [confirmation])),
    [],
  );
  const wrongRule = {
    ...confirmation,
    reviewedMembers: {
      "portion:734:line-734": { sourceQuantity: 1.88, rule: "previous" },
    },
  };
  assert.ok(
    costGraphAt("mooyah", rows, date, [wrongRule]).every(
      (r) => !r.components[0].workbookUnitConfirmed,
    ),
  );
});

test("measured workbook weight costs the actual prep portion and keeps the independent refill allowance", () => {
  const rows = [
    row("734", "menu", "Fountain Lemonade", "1.88"),
    row("2058", "prep", "TRACTOR - LEMONADE", "32"),
  ];
  const graph = costGraphAt("mooyah", rows, date);
  const flags = (recipes: CostRecipeRow[]) =>
    collectRecipeFlags("mooyah", date, rows, recipes, choices, [purchase], [], {
      start: "2026-11-01",
      end: date,
    });
  const group = flags(graph).find(
    (f) => f.portionGroup?.mode === "workbook_unit",
  )!;
  const members = Object.fromEntries(
    group.portionGroup!.members.map((m) => [
      m.flagId,
      { sourceQuantity: m.sourceQuantity, rule: m.unitRule },
    ]),
  );
  const measured: RecipeUnitConversion = {
    ingredientId: "concentrate",
    sourceUnit: "oz",
    purchaseUnit: "fl oz",
    effectiveDate: date,
    quantity: 0.75,
    reviewKind: "measurement",
    reviewedMembers: members,
  };
  const after = costGraphAt("mooyah", rows, date, [measured]);
  assert.deepEqual(flags(after), []);
  assert.ok(after.every((r) => !r.components[0].workbookUnitConfirmed));
  assert.deepEqual(
    after.map((r) => r.components[0].sourceUnit),
    ["oz", "oz"],
  );
  const refill = Number(graph[0].components[0].quantity);
  assert.deepEqual(
    after.map((r) => r.components[0].purchasePortion?.quantity),
    [refill, 24],
  );
  const costs = after.map(
    (recipe) =>
      calculateRecipeCostHistory(recipe.id, after, [purchase], true)
        .histories[0].summary,
  );
  assert.ok(Math.abs(costs[0].total! - refill) < 0.01);
  assert.equal(costs[1].total, 24);
  assert.ok(costs[0].assumptions.some((note) => /refill/i.test(note)));
  assert.equal(costs[1].assumptions.length, 0);
  assert.ok(
    costs.every((cost) =>
      cost.opsConfirmations.some((note) => /1 oz = 0.75 fl oz/.test(note)),
    ),
  );
  const before = costGraphAt("mooyah", rows, "2026-11-30", [measured]);
  assert.deepEqual(flags(before), []);
  for (const wrong of [
    {
      ...measured,
      reviewedMembers: Object.fromEntries(
        Object.entries(members).map(([k, m]) => [
          k,
          { ...m, rule: "superseded" },
        ]),
      ),
    },
    {
      ...measured,
      reviewedMembers: Object.fromEntries(
        Object.entries(members).map(([k, m]) => [
          k,
          { ...m, sourceQuantity: 10 },
        ]),
      ),
    },
  ]) {
    assert.ok(
      costGraphAt("mooyah", rows, date, [wrong]).every(
        (r) => !r.components[0].purchasePortion,
      ),
    );
  }
  const oneToOne = costGraphAt("mooyah", rows, date, [
    { ...measured, quantity: 1 },
  ]);
  assert.equal(
    oneToOne[1].components[0].sharedConversion?.reviewKind,
    "measurement",
  );
  assert.equal(oneToOne[1].components[0].workbookUnitConfirmed, undefined);
});

test("independent dated measurements apply to exactly the selected workbook lines and use their own invoice rates", () => {
  const template = row("menu", "menu", "Lemonade", "1");
  const a = { ...template.components[0], id: "a" };
  const b = { ...a, id: "b", sourceQuantity: "2", quantity: "2" };
  const untouched = { ...a, id: "unseen" };
  template.components = [a, b, untouched];
  const conversion = (
    id: string,
    sourceQuantity: number,
    quantity: number,
    effectiveDate: string,
  ): RecipeUnitConversion => ({
    ingredientId: "concentrate",
    sourceUnit: "oz",
    purchaseUnit: "fl oz",
    quantity,
    effectiveDate,
    reviewKind: "measurement",
    reviewedMembers: { ["portion:menu:" + id]: { sourceQuantity } },
  });
  const conversions = [
    conversion("a", 1, 0.5, "2026-10-01"),
    conversion("b", 2, 0.75, date),
  ];
  function graph(lines: HistoryComponent[], day = date) {
    return costGraphAt(
      "mooyah",
      [{ ...template, components: lines }],
      day,
      conversions,
    );
  }
  assert.deepEqual(
    graph(template.components)[0].components.map(
      (l) => l.purchasePortion?.quantity,
    ),
    [0.5, 1.5, undefined],
  );
  assert.deepEqual(
    graph(template.components, "2026-11-30")[0].components.map(
      (l) => l.purchasePortion?.quantity,
    ),
    [0.5, 1.5, undefined],
  );
  assert.equal(
    graph([{ ...a, sourceQuantity: "3", quantity: "3" }])[0].components[0]
      .purchasePortion,
    undefined,
  );
  const weighed = { ...purchase, pack: "1 x 1 LB", spend: "16" };
  const cost = calculateRecipeCostHistory(
    template.id,
    graph([a, b]),
    [weighed],
    true,
  ).histories[0].summary;
  assert.equal(cost.total, 3);
});

test("a reviewed workbook line uses its latest measurement throughout its history, only within the same run of the line", () => {
  const menu = row("menu", "menu", "Item", "2");
  const snapshot = (effectiveDate: string, components: HistoryComponent[]) => ({
    effectiveDate,
    baseline: false,
    name: menu.name,
    kind: menu.kind,
    batchYieldOz: null,
    components,
  });
  menu.versions = [
    snapshot("2026-03-01", menu.components),
    snapshot("2026-02-01", []),
  ];
  const first: RecipeUnitConversion = {
    ingredientId: "concentrate",
    sourceUnit: "oz",
    purchaseUnit: "fl oz",
    quantity: 0.5,
    effectiveDate: "2026-04-01",
    reviewedMembers: { "portion:menu:line-menu": { sourceQuantity: 2 } },
  };
  const second = { ...first, effectiveDate: "2026-05-01", quantity: 0.75 };
  function portion(day: string, reviews = [second, first]) {
    return costGraphAt("mooyah", [menu], day, reviews)[0].components[0]
      ?.purchasePortion?.quantity;
  }
  assert.equal(portion("2026-01-15"), undefined);
  assert.equal(portion("2026-02-15"), undefined);
  assert.equal(portion("2026-03-15"), 1.5);
  assert.equal(portion("2026-04-15"), 1.5);
  assert.equal(portion("2026-05-15"), 1.5);
  const backdated = { ...first, quantity: 0.25, recordedAt: 3 };
  const reviews = [
    { ...second, recordedAt: 2 },
    backdated,
    { ...first, recordedAt: 1 },
  ];
  assert.equal(portion("2026-01-15", reviews), undefined);
  assert.equal(portion("2026-03-15", reviews), 0.5);
  assert.equal(portion("2026-05-15", reviews), 0.5);
  const earlierReview = {
    ...first,
    recordedAt: 4,
    effectiveDate: "2026-01-10",
  };
  assert.equal(portion("2026-04-15", [earlierReview, ...reviews]), 0.5);
  assert.equal(
    portion("2026-03-15", [{ ...first, reviewedMembers: null }]),
    undefined,
  );
});

test("brewed sweet and unsweet tea accept finished volume even when all workbook inputs are dry", () => {
  for (const [id, name] of [
    ["2033", "SWEET TEA"],
    ["2034", "UNSWEET TEA"],
  ]) {
    const prep = row(id, "prep", name, "2.75");
    const leaf = prep.components[0];
    Object.assign(leaf, {
      ingredientId: "bags",
      ingredientSourceId: "1132",
      name: "Tea bags",
      unit: "ea",
      sourceUnit: "ea",
    });
    if (id === "2033") {
      prep.components.push({
        ...leaf,
        id: "sugar",
        ingredientId: "sugar",
        ingredientSourceId: "1113",
        name: "Sugar",
        quantity: "35.27",
        sourceQuantity: "35.27",
        unit: "oz",
        sourceUnit: "oz",
      });
    }
    const parent = row("menu", "menu", "Tea", "20");
    Object.assign(parent.components[0], {
      childId: id,
      ingredientId: null,
      ingredientSourceId: null,
      name,
      unit: "BATCH",
      sourceUnit: "BATCH",
    });
    const rows = [parent, prep];
    const flags = collectRecipeFlags(
      "mooyah",
      date,
      rows,
      costGraphAt("mooyah", rows, date),
      choices,
      [],
      [],
      null,
    );
    const flag = flags.find(
      (f) =>
        f.id === "prep_batch:" + id ||
        f.componentId === parent.components[0].id,
    );
    assert.deepEqual(flag?.allowedUnits, ["fl oz"]);
  }
});

test("a store with a usable weight price cannot mask another store's workbook ounce question", () => {
  const recipes = ["A", "B"].map((id) => row(id, "prep", "Mix " + id, "8"));
  const weight = {
    ...purchase,
    store_id: "B",
    product_id: "bag",
    pack: "1 x 32 OZ",
  };
  const purchases = [purchase, weight];
  const getFlags = (graph: CostRecipeRow[], invoices = purchases) =>
    collectRecipeFlags("mooyah", date, recipes, graph, choices, invoices, [], {
      start: "2026-11-01",
      end: date,
    });
  const initial = costGraphAt("mooyah", recipes, date);
  assert.equal(
    getFlags(initial, [purchase, { ...weight, store_id: "A" }]).length,
    0,
  );
  const [flag] = getFlags(initial);
  assert.equal(flag.id, "workbook_oz:concentrate");
  assert.equal(flag.portionGroup?.members.length, 2);
  for (const unit of ["oz", "fl oz"] as const) {
    const entry: RecipeUnitConversion = {
      ingredientId: "concentrate",
      sourceUnit: "oz",
      purchaseUnit: unit,
      quantity: 1,
      effectiveDate: date,
      reviewKind: "workbook_unit",
      reviewedMembers: Object.fromEntries(
        flag.portionGroup!.members.map((m) => [
          m.flagId,
          { sourceQuantity: m.sourceQuantity, rule: m.unitRule },
        ]),
      ),
    };
    const reviewed = costGraphAt("mooyah", recipes, date, [entry]);
    const [followup] = getFlags(reviewed);
    assert.equal(followup.productId, unit === "oz" ? "carton" : "bag");
    assert.equal(followup.purchaseUnit, "fl_oz");
    const measurement = {
      ingredientId: "concentrate",
      productId: followup.productId!,
      purchaseUnit: "fl_oz" as const,
      weightOz: 2,
      effectiveDate: date,
    };
    const cost = (storeId: string) =>
      calculateRecipeCostHistory("A", reviewed, purchases, true, {
        throughDate: date,
        storeId,
        summaryOnly: true,
        measurements: [measurement],
      }).histories[0].summary.total;
    assert.equal(cost("A"), unit === "oz" ? 4 : 8);
    assert.equal(cost("B"), unit === "oz" ? 8 : 16);
    assert.deepEqual(
      collectRecipeFlags(
        "mooyah",
        date,
        recipes,
        reviewed,
        choices,
        purchases,
        [measurement],
        { start: "2026-11-01", end: date },
      ),
      [],
    );
    assert.equal(
      costGraphAt("mooyah", [row("A", "prep", "Mix A", "9")], date, [entry])[0]
        .components[0].workbookUnitConfirmed,
      undefined,
    );
  }
});
