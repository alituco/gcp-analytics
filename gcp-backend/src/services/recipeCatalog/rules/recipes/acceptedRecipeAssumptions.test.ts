import assert from "node:assert/strict";
import test from "node:test";
import accepted from "./acceptedRecipeAssumptions.v1.json";
import { attachAcceptedRecipeAssumptions } from "./acceptedRecipeAssumptions";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryRecipe,
} from "../../costing/recipeCostHistory";

function prep(
  id: string,
  inputs: { ingredientSourceId: string; quantity: string; unit: string }[],
): HistoryRecipe {
  return {
    id,
    sourceId: id,
    name: id,
    kind: "prep",
    components: inputs.map((input) => ({
      id: `${id}-${input.ingredientSourceId}`,
      name: input.ingredientSourceId,
      ingredientId: input.ingredientSourceId,
      ingredientSourceId: input.ingredientSourceId,
      quantity: input.quantity,
      unit: input.unit,
      childId: null,
    })),
  };
}

test("saved allocations work without a location141 cost snapshot, preserving parent portion ratios", () => {
  const fractions = [
    40 / (32 * 28.349523125),
    52.5 / (1.5 * 32 * 28.349523125),
    1 / 40,
    28.349523125 / (224 + 11.25 * 28.349523125),
    39 / (24 * 28.349523125),
    1 / 128,
  ];
  accepted.portionRules.forEach((rule, index) => {
    const child = prep(rule.prepId, rule.expectedPrepInputs);
    const parent: HistoryRecipe = {
      id: "parent",
      sourceId: "parent",
      name: "parent",
      kind: "menu",
      components: [
        {
          id: "line",
          name: "prep",
          quantity: "2",
          unit: rule.sourceRecipeUnit,
          ingredientId: null,
          childId: child.id,
        },
      ],
    };
    const [attached, nested] = attachAcceptedRecipeAssumptions("mooyah", [
      parent,
      child,
    ]);
    const result = prepFraction(attached, attached.components[0], nested)!;
    assert.ok(
      Math.abs(result.fraction - 2 * fractions[index]) < 1e-12,
      rule.id,
    );
    assert.match(result.assumption!, /Ops pending/);
    assert.equal(
      parent.components[0].evidence,
      undefined,
      "source graph is not mutated",
    );
  });
});

test("accepted rules do not guess other brands, changed prep definitions, units, or unknown yields", () => {
  const rule = accepted.portionRules.find((r) => r.prepId === "2045")!;
  const child = prep(rule.prepId, rule.expectedPrepInputs);
  const parent: HistoryRecipe = {
    id: "parent",
    sourceId: "1249",
    name: "Ranch",
    kind: "menu",
    components: [
      {
        id: "line",
        name: "ranch",
        quantity: "2",
        unit: "BATCH",
        ingredientId: null,
        childId: child.id,
      },
    ],
  };
  assert.equal(
    attachAcceptedRecipeAssumptions("dunn", [parent, child])[0],
    parent,
  );
  for (const change of [
    "quantity",
    "ingredient",
    "unit",
    "extraInput",
    "kind",
  ] as const) {
    const changed = structuredClone(child);
    if (change === "quantity") changed.components[1].quantity = "32";
    if (change === "ingredient")
      changed.components[1].ingredientSourceId = "different";
    if (change === "unit") changed.components[1].unit = "oz";
    if (change === "extraInput")
      changed.components.push({ ...changed.components[0], id: "extra" });
    if (change === "kind") changed.kind = "menu";
    const [p, c] = attachAcceptedRecipeAssumptions("mooyah", [parent, changed]);
    assert.equal(prepFraction(p, p.components[0], c), null, change);
  }
  const wrongUnit = structuredClone(parent);
  wrongUnit.components[0].unit = "BOTTLE";
  const [p, c] = attachAcceptedRecipeAssumptions("mooyah", [wrongUnit, child]);
  assert.equal(prepFraction(p, p.components[0], c), null);
});

test("sweet tea replays the accepted one-bag quantity using only2025 prices and never supplies a brew yield", () => {
  const rule = accepted.quantityRules[0];
  const source = prep(rule.prepId, rule.expectedPrepInputs);
  const [recipe] = attachAcceptedRecipeAssumptions("mooyah", [source]);
  const bag = recipe.components.find((c) => c.ingredientSourceId === "1132")!;
  assert.equal(bag.quantity, "1");
  assert.equal(source.components[1].quantity, "2.75");
  assert.match(bag.evidence!.assumptionLabel!, /one 2.75-oz tea bag/);
  const h = calculateRecipeCostHistory(
    recipe.id,
    [recipe],
    [
      {
        ingredient_id: "1132",
        month: "2025-01",
        store_id: "A",
        pack: "32 x 1 EA",
        spend: "32",
        cases: "1",
      },
      {
        ingredient_id: "1113",
        month: "2025-01",
        store_id: "A",
        pack: "1 x 100 OZ",
        spend: "10",
        cases: "1",
      },
      {
        ingredient_id: "1132",
        month: "2026-01",
        store_id: "A",
        pack: "32 x 1 EA",
        spend: "3200",
        cases: "1",
      },
    ],
    true,
    { year: 2025 },
  );
  assert.ok(Math.abs(h.histories[0].summary.total! - 4.527) < 1e-12);
  assert.equal(h.histories[0].summary.componentCosts[1].recipeQuantity, "1");
  assert.equal(h.histories[0].summary.componentCosts[1].recipeUnit, "ea");
  const parent: HistoryRecipe = {
    id: "drink",
    sourceId: "903",
    name: "Tea",
    kind: "menu",
    components: [
      {
        id: "portion",
        name: "tea",
        quantity: "16",
        unit: "BATCH",
        ingredientId: null,
        childId: source.id,
      },
    ],
  };
  const [p, c] = attachAcceptedRecipeAssumptions("mooyah", [parent, source]);
  assert.equal(
    prepFraction(p, p.components[0], c),
    null,
    "brew volume remains unresolved",
  );
  const changed = structuredClone(source);
  changed.components[1].quantity = "3";
  assert.equal(
    attachAcceptedRecipeAssumptions("mooyah", [changed])[0].components[1]
      .quantity,
    "3",
  );
});
