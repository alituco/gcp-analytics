import assert from "node:assert/strict";
import test from "node:test";
import { attachAcceptedRecipeAssumptions } from "./acceptedRecipeAssumptions";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";
import { attachSourceWholePrepAllocations } from "./sourceWholePrepAllocations";

function fixture(): HistoryRecipe[] {
  return [
    {
      id: "diablo-menu",
      sourceId: "1173",
      name: "Diablo Sauce",
      kind: "menu",
      components: [
        {
          id: "diablo-bottle-line",
          name: "Diablo Sauce Bottle - LINE",
          ingredientId: null,
          childId: "diablo-prep",
          quantity: "1",
          unit: "BOTTLE",
        },
      ],
    },
    {
      id: "diablo-prep",
      sourceId: "2059",
      name: "Diablo Sauce Bottle - LINE",
      kind: "prep",
      components: [
        ["1074", "Mayonnaise Real"],
        ["1099", "Cholula Bulk Btl"],
      ].map(([id, name]) => ({
        id: `diablo-input-${id}`,
        name,
        ingredientId: id,
        ingredientSourceId: id,
        childId: null,
        quantity: "8",
        unit: "fl oz",
      })),
    },
  ];
}

function fraction(graph: HistoryRecipe[]) {
  return prepFraction(graph[0], graph[0].components[0], graph[1]);
}

function buy(
  ingredient: string,
  store: string,
  date: string,
  spend: string,
): MonthlyPurchase {
  return {
    ingredient_id: ingredient,
    product_id: `product-${ingredient}`,
    store_id: store,
    month: date.slice(0, 7),
    date,
    pack: "1 x 8 FL OZ",
    spend,
    cases: "1",
  };
}

test("the literal Diablo bottle costs all listed prep inputs at each date and store", () => {
  const source = fixture();
  const untouched = structuredClone(source);
  const graph = attachAcceptedRecipeAssumptions("mooyah", source);
  assert.deepEqual(
    source,
    untouched,
    "source quantities and units are untouched",
  );
  assert.deepEqual(fraction(graph), { fraction: 1, assumption: null });
  const line = graph[0].components[0];
  assert.equal(line.quantity, "1");
  assert.equal(line.unit, "BOTTLE");
  assert.equal(line.evidence!.assumptionBased, undefined);
  assert.equal(line.evidence!.assumptionLabel, undefined);
  assert.equal(line.evidence!.opsConfirmedAllocation, undefined);
  const provenance = line.evidence!.sourceWholePrepAllocation!;
  assert.equal(provenance.ruleId, "diablo-1173-whole-listed-bottle-prep-v1");
  assert.equal(provenance.operationsApproval, "Not an Operations confirmation");
  assert.match(provenance.interpretation!, /customer serving size/);
  assert.match(provenance.interpretation!, /physical bottle capacity/);
  assert.equal(provenance.sourceRefs!.length, 3);
  const purchases = [
    buy("1074", "A", "2026-06-18", "8"),
    buy("1099", "A", "2026-06-18", "16"),
    buy("1074", "B", "2026-06-18", "4"),
    buy("1099", "B", "2026-06-18", "8"),
    buy("1074", "A", "2026-07-18", "16"),
  ];
  const options = { sourceStart: "2026-06-01", sourceEnd: "2026-07-31" };
  const menu = calculateRecipeCostHistory(
    "diablo-menu",
    graph,
    purchases,
    true,
    options,
  );
  const whole = calculateRecipeCostHistory(
    "diablo-prep",
    graph,
    purchases,
    true,
    options,
  );
  assert.equal(menu.histories[0].months[0].total, 18);
  assert.equal(menu.histories[0].summary.total, 22);
  assert.equal(
    menu.histories.find((h) => h.storeId === "A")!.summary.total,
    32,
  );
  assert.equal(
    menu.histories.find((h) => h.storeId === "B")!.summary.total,
    12,
  );
  for (let index = 0; index < menu.histories.length; index++) {
    const parent = menu.histories[index];
    const prep = whole.histories[index];
    for (const [parentPeriod, prepPeriod] of [
      [parent.summary, prep.summary],
      ...parent.months.map((period, i) => [period, prep.months[i]]),
    ]) {
      assert.equal(parentPeriod.total, prepPeriod.total);
      assert.deepEqual(parentPeriod.opsConfirmations, []);
      assert.deepEqual(parentPeriod.assumptions, []);
      assert.equal(parentPeriod.componentCosts[0].cost, prepPeriod.total);
      assert.equal(parentPeriod.componentCosts[0].recipeQuantity, "1");
      assert.equal(parentPeriod.componentCosts[0].recipeUnit, "BOTTLE");
      assert.deepEqual(
        parentPeriod.lines.map((input) => input.quantity),
        [8, 8],
      );
    }
  }
});

test("missing input prices remain missing for the whole bottle", () => {
  const graph = attachAcceptedRecipeAssumptions("mooyah", fixture());
  const result = calculateRecipeCostHistory(
    "diablo-menu",
    graph,
    [buy("1074", "A", "2026-10-22", "8")],
    true,
  ).histories[0].summary;
  assert.equal(result.complete, false);
  assert.equal(result.total, null);
  assert.equal(result.knownSubtotal, 8);
  assert.equal(result.componentCosts[0].cost, null);
  assert.match(result.missing.join(" "), /Cholula.*No linked purchase price/);
});

test("the whole-prep interpretation is scoped to the exact source row and prep definition", () => {
  const changes: ((graph: HistoryRecipe[]) => void)[] = [
    (g) => {
      g[0].sourceId = "another-menu";
    },
    (g) => {
      g[0].kind = "prep";
    },
    (g) => {
      g[0].components[0].quantity = "2";
    },
    (g) => {
      g[0].components[0].sourceQuantity = "0.0625";
    },
    (g) => {
      g[0].components[0].unit = "fl oz";
    },
    (g) => {
      g[0].components[0].sourceUnit = "ea";
    },
    (g) => {
      g[0].components[0].ingredientId = "malformed-dual-target";
    },
    (g) => {
      g[0].components.push({ ...g[0].components[0], id: "duplicate" });
    },
    (g) => {
      g[1].sourceId = "2044";
    },
    (g) => {
      g[1].kind = "menu";
    },
    (g) => {
      g[1].components[0].quantity = "16";
    },
    (g) => {
      g[1].components[0].sourceQuantity = "16";
    },
    (g) => {
      g[1].components[0].unit = "oz";
    },
    (g) => {
      g[1].components[0].sourceUnit = "oz";
    },
    (g) => {
      g[1].components[0].ingredientSourceId = "another-ingredient";
    },
    (g) => {
      g[1].components[0].childId = "malformed-dual-target";
    },
    (g) => {
      g[1].components.push({ ...g[1].components[0], id: "extra-input" });
    },
    (g) => {
      g[1].components[1] = { ...g[1].components[0], id: "duplicate-input" };
    },
  ];
  for (const change of changes) {
    const graph = fixture();
    change(graph);
    attachSourceWholePrepAllocations("mooyah", graph);
    assert.equal(
      graph[0].components[0].evidence?.sourceWholePrepAllocation,
      undefined,
    );
  }
  const otherBrand = fixture();
  assert.equal(
    attachSourceWholePrepAllocations("dunn", otherBrand),
    otherBrand,
  );
  assert.equal(otherBrand[0].components[0].evidence, undefined);
});

test("existing serving and Ops decisions are preserved and attaching the source rule is idempotent", () => {
  for (const existing of [
    { allocationFraction: "0.0625" },
    { opsConfirmedAllocation: { confirmation: "Existing decision" } },
    { acceptedAllocation: { id: "Existing decision" } },
    { estimatedServingAllocation: { ruleId: "Existing decision" } },
    { acceptedQuantity: { quantity: "1" } },
    { assumptionBased: true },
    { assumptionLabel: "Existing decision" },
  ]) {
    const graph = fixture();
    graph[0].components[0].evidence = structuredClone(existing);
    attachSourceWholePrepAllocations("mooyah", graph);
    assert.deepEqual(graph[0].components[0].evidence, existing);
  }
  for (const key of ["portionInferences", "inferredPortion"]) {
    const graph = fixture();
    const saved = { prepId: "2059", acceptedBy: "Earlier user decision" };
    graph[0].evidence = {
      [key]: key === "portionInferences" ? [saved] : saved,
    };
    attachSourceWholePrepAllocations("mooyah", graph);
    assert.equal(graph[0].components[0].evidence, undefined);
  }
  const once = attachAcceptedRecipeAssumptions("mooyah", fixture());
  const twice = attachAcceptedRecipeAssumptions("mooyah", once);
  assert.deepEqual(twice, once);
});

test("stale or conflicting source evidence fails closed instead of using the generic allocation", () => {
  const changes: ((graph: HistoryRecipe[]) => void)[] = [
    (g) => {
      g[0].sourceId = "another-menu";
    },
    (g) => {
      g[0].components[0].unit = "fl oz";
    },
    (g) => {
      g[1].components[1].quantity = "16";
    },
    (g) => {
      g[0].components[0].evidence!.allocationFraction = "0.0625";
    },
    (g) => {
      g[0].components[0].evidence!.sourceWholePrepAllocation!.ruleId =
        "unknown-rule";
    },
    (g) => {
      g[0].components[0].evidence!.sourceWholePrepAllocation!.version = 99;
    },
    (g) => {
      g[0].components[0].evidence!.sourceWholePrepAllocation!.operationsApproval =
        "Ops confirmed";
    },
    (g) => {
      g[0].components[0].evidence!.sourceWholePrepAllocation!.displayQuantity =
        "16";
    },
    (g) => {
      g[0].components[0].evidence!.sourceWholePrepAllocation!.displayUnit =
        "fl oz";
    },
    (g) => {
      g[0].components[0].evidence!.acceptedAllocation = {
        id: "Different decision",
      };
    },
    (g) => {
      g[0].components[0].evidence!.assumptionLabel = "Different decision";
    },
    (g) => {
      g[0].evidence = {
        inferredPortion: { prepId: "2059", acceptedBy: "Different decision" },
      };
    },
  ];
  for (const change of changes) {
    const graph = attachAcceptedRecipeAssumptions("mooyah", fixture());
    change(graph);
    assert.equal(fraction(graph), null);
    const summary = calculateRecipeCostHistory(
      "diablo-menu",
      graph,
      [
        buy("1074", "A", "2026-10-22", "8"),
        buy("1099", "A", "2026-10-22", "8"),
      ],
      true,
    ).histories[0].summary;
    assert.equal(summary.total, null);
    assert.match(
      summary.missing.join(" "),
      /finished batch yield needed|serving\/yield conversion missing/,
    );
  }
});
