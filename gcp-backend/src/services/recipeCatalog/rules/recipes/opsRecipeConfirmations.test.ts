import assert from "node:assert/strict";
import test from "node:test";
import confirmed from "./opsRecipeConfirmations.v1.json";
import { attachAcceptedRecipeAssumptions } from "./acceptedRecipeAssumptions";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

const fixture = (index: number) => {
  const rule = confirmed.portionRules[index];
  const child: HistoryRecipe = {
    id: "prep",
    sourceId: rule.prepId,
    name: rule.prepId,
    kind: "prep",
    components: rule.expectedPrepInputs.map((input) => ({
      id: `prep-${input.ingredientSourceId}`,
      name: input.ingredientSourceId,
      ingredientId: input.ingredientSourceId,
      ingredientSourceId: input.ingredientSourceId,
      quantity: input.quantity,
      unit: input.unit,
      childId: null,
    })),
  };
  const parent: HistoryRecipe = {
    id: "parent",
    sourceId: rule.parentId,
    name: rule.parentId,
    kind: "menu",
    components: [
      {
        id: "portion",
        name: rule.prepId,
        quantity: rule.sourceRecipeQuantity,
        unit: rule.sourceRecipeUnit,
        ingredientId: null,
        childId: child.id,
      },
    ],
  };
  return { rule, parent, child };
};
const purchasesFor = (
  recipe: HistoryRecipe,
  store = "A",
  price = "1",
): MonthlyPurchase[] =>
  recipe.components.map((input) => ({
    ingredient_id: input.ingredientId!,
    store_id: store,
    date: "2025-01-15",
    month: "2025-01",
    pack: `1 x 1 ${input.unit}`,
    spend: price,
    cases: "1",
  }));

test("Ops portions apply only to the exact parent source row and full reviewed prep definition", () => {
  for (let index = 0; index < confirmed.portionRules.length; index++) {
    const { rule, parent, child } = fixture(index);
    const [p, c] = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
    const fraction = prepFraction(p, p.components[0], c)!;
    assert.equal(
      fraction.fraction,
      Number(rule.allocationNumerator) / Number(rule.allocationDenominator),
    );
    assert.equal(fraction.assumption, null);
    assert.equal(fraction.opsConfirmation, rule.confirmation);
    assert.equal(
      parent.components[0].evidence,
      undefined,
      "source graph is preserved",
    );
    assert.equal(
      p.components[0].quantity,
      rule.sourceRecipeQuantity,
      "allocation does not rewrite the exported quantity",
    );
    assert.equal(
      attachAcceptedRecipeAssumptions("dunn", [parent, child])[0],
      parent,
    );
    for (const change of [
      "parent",
      "parentKind",
      "parentQuantity",
      "parentUnit",
      "duplicatePortion",
      "child",
      "childKind",
      "input",
      "inputQuantity",
      "inputUnit",
      "extraInput",
      "missingInput",
    ] as const) {
      const changedParent = structuredClone(parent),
        changedChild = structuredClone(child);
      if (change === "parent") changedParent.sourceId = "unreviewed";
      if (change === "parentKind") changedParent.kind = "prep";
      if (change === "parentQuantity")
        changedParent.components[0].quantity = "20";
      if (change === "parentUnit")
        changedParent.components[0].unit = "OTHER PAN";
      if (change === "duplicatePortion")
        changedParent.components.push({
          ...changedParent.components[0],
          id: "duplicate",
        });
      if (change === "child") changedChild.sourceId = "unreviewed";
      if (change === "childKind") changedChild.kind = "menu";
      if (change === "input")
        changedChild.components[0].ingredientSourceId = "unreviewed";
      if (change === "inputQuantity")
        changedChild.components[0].quantity = "999";
      if (change === "inputUnit")
        changedChild.components[0].unit =
          "fl oz" === changedChild.components[0].unit ? "oz" : "fl oz";
      if (change === "extraInput")
        changedChild.components.push({
          ...changedChild.components[0],
          id: "extra",
        });
      if (change === "missingInput") changedChild.components.pop();
      const [rejected] = attachAcceptedRecipeAssumptions("mooyah", [
        changedParent,
        changedChild,
      ]);
      assert.equal(
        rejected.components[0].evidence?.opsConfirmedAllocation,
        undefined,
        `${rule.id}: reject ${change}`,
      );
    }
  }
});

test("Kids Fries uses two raw potato ounces and chips include proportionate seasoning", () => {
  for (const index of [0, 1]) {
    const { parent, child, rule } = fixture(index);
    const graph = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
    const buys = purchasesFor(child).map((buy) => ({
      ...buy,
      spend: buy.ingredient_id === "1104" ? "2" : "0.10",
    }));
    const result = calculateRecipeCostHistory(parent.id, graph, buys, true, {
      year: 2025,
    });
    const summary = result.histories[0].summary;
    const expected = index === 0 ? 0.2 : ((164 * 0.1 + 0.5 * 2) * 7) / 164;
    assert.ok(Math.abs(summary.total! - expected) < 1e-12);
    assert.equal(
      summary.componentCosts[0].recipeQuantity,
      rule.displayQuantity,
    );
    assert.equal(summary.componentCosts[0].recipeUnit, rule.displayUnit);
    assert.deepEqual(summary.assumptions, []);
    assert.deepEqual(summary.opsConfirmations, [rule.confirmation]);
    assert.deepEqual(summary.componentCosts[0].opsConfirmations, [
      rule.confirmation,
    ]);
    assert.deepEqual(summary.lines[0].opsConfirmations, [rule.confirmation]);
    assert.deepEqual(result.opsConfirmations, [rule.confirmation]);
  }
});

test("one onion-string topping is 1/19 of the complete prep and isolates stores and 2025 prices", () => {
  for (const index of [2, 3]) {
    const { parent, child, rule } = fixture(index);
    const graph = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
    const buys = [
      ...purchasesFor(child),
      ...purchasesFor(child, "B", "2"),
      ...purchasesFor(child, "A", "1000").map((buy) => ({
        ...buy,
        month: "2026-01",
        date: "2026-01-01",
      })),
    ];
    const result = calculateRecipeCostHistory(parent.id, graph, buys, true, {
      year: 2025,
    });
    const a = result.histories.find((history) => history.storeId === "A")!;
    const b = result.histories.find((history) => history.storeId === "B")!;
    assert.ok(Math.abs(a.summary.total! - 67.5 / 19) < 1e-12);
    assert.ok(Math.abs(b.summary.total! - 135 / 19) < 1e-12);
    assert.equal(a.months[0].total, a.summary.total);
    assert.equal(a.summary.priceEnd, "2025-01-15");
    assert.equal(a.summary.componentCosts[0].recipeQuantity, "1");
    assert.equal(a.summary.componentCosts[0].recipeUnit, "oz");
    assert.equal(
      a.summary.lines.length,
      4,
      "whole prep inputs are allocated, not just onion weight",
    );
    assert.deepEqual(a.summary.opsConfirmations, [rule.confirmation]);
    assert.deepEqual(result.assumptions, []);
    assert.equal(a.months[11].carriedForward, true);
  }
});

test("Low Cal uses one-third head and Ops confirmation leaves product assumptions and missing prices separate", () => {
  const { parent, child, rule } = fixture(4);
  const graph = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
  const buy = {
    ...purchasesFor(child)[0],
    spend: "3",
    mapping_note: "Ingredient equivalents used; Operations review pending",
  };
  const result = calculateRecipeCostHistory(parent.id, graph, [buy], true);
  const summary = result.histories[0].summary;
  assert.ok(Math.abs(summary.total! - 1) < 1e-12);
  assert.equal(summary.componentCosts[0].recipeQuantity, "1/3");
  assert.equal(summary.componentCosts[0].recipeUnit, "head");
  assert.deepEqual(summary.opsConfirmations, [rule.confirmation]);
  assert.deepEqual(summary.assumptions, [buy.mapping_note]);
  const unpriced = calculateRecipeCostHistory(parent.id, graph, [], true, {
    year: 2025,
  }).histories[0].summary;
  assert.equal(unpriced.complete, false);
  assert.equal(unpriced.total, null);
  assert.deepEqual(unpriced.opsConfirmations, [rule.confirmation]);
  assert.match(unpriced.missing[0], /No linked 2025 purchase price/);
});

test("all eight supplied answers retain provenance, with punch serving estimated and matched pickle yield applied", () => {
  assert.equal(confirmed.answers.length, 8);
  assert.equal(confirmed.provenance.receivedAt, "2026-10-23");
  assert.equal(confirmed.provenance.reportedBy, "user");
  assert.equal(
    confirmed.answers.find(
      (answer) => answer.id === "farmers-punch-2035-batch-volume",
    )?.confirmedBatchFlOz,
    "304",
  );
  assert.equal(
    confirmed.answers.find(
      (answer) => answer.id === "farmers-punch-2035-batch-volume",
    )?.status,
    "applied_with_serving_estimate",
  );
  assert.equal(
    confirmed.answers.find(
      (answer) => answer.id === "paleo-59-pickle-drained-weight",
    )?.confirmedUsableWeightOz,
    "352",
  );
  const pickle = confirmed.answers.find(
    (answer) => answer.id === "paleo-59-pickle-drained-weight",
  )!;
  assert.equal(pickle.status, "applied");
  assert.match(
    pickle.applicationNote!,
    /exact Sysco SKU 1537711 five-gallon pail/,
  );
  assert.match(
    pickle.applicationNote!,
    /Ben E\. Keith.*separately marked assumption/,
  );
  assert.equal(
    confirmed.portionRules.some((rule) => rule.id === pickle.id),
    false,
    "the ingredient pack conversion does not invent a prep portion",
  );
});
