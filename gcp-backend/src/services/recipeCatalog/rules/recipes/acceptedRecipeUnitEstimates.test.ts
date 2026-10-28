import assert from "node:assert/strict";
import test from "node:test";
import estimates from "./acceptedRecipeUnitEstimates.v1.json";
import { attachAcceptedRecipeAssumptions } from "./acceptedRecipeAssumptions";
import {
  calculateRecipeCostHistory,
  type HistoryRecipe,
} from "../../costing/recipeCostHistory";

function fixture(index: number): HistoryRecipe {
  const rule = estimates.rules[index];
  return {
    id: rule.recipeId,
    sourceId: rule.recipeId,
    kind: rule.kind,
    name: rule.recipeId,
    components: [
      {
        id: "lemonade",
        name: "Lemonade concentrate",
        quantity: rule.quantity,
        unit: rule.sourceUnit,
        sourceQuantity: rule.quantity,
        sourceUnit: rule.sourceUnit,
        ingredientId: rule.ingredientId,
        ingredientSourceId: rule.ingredientId,
        childId: null,
      },
    ],
  };
}

test("approved lemonade interpretations use fluid ounces and preserve the source export", () => {
  for (let index = 0; index < estimates.rules.length; index++) {
    const source = fixture(index),
      rule = estimates.rules[index];
    const [recipe] = attachAcceptedRecipeAssumptions("mooyah", [source]);
    assert.equal(recipe.components[0].quantity, rule.quantity);
    assert.equal(recipe.components[0].unit, "fl oz");
    assert.equal(recipe.components[0].sourceUnit, "oz");
    assert.equal(source.components[0].unit, "oz");
    const history = calculateRecipeCostHistory(
      recipe.id,
      [recipe],
      [
        {
          ingredient_id: "1042",
          month: "2026-10",
          date: "2026-10-22",
          store_id: "A",
          pack: "12 x 32 FL OZ",
          spend: "384",
          cases: "1",
        },
      ],
      true,
    );
    assert.equal(history.histories[0].summary.total, Number(rule.quantity));
    assert.equal(
      history.histories[0].summary.componentCosts[0].recipeUnit,
      "fl oz",
    );
    assert.equal(history.histories[0].summary.lines[0].unit, "fl oz");
    assert.match(
      history.histories[0].summary.assumptions[0],
      /Assumption.*Ops pending/,
    );
    assert.deepEqual(history.histories[0].summary.opsConfirmations, []);
  }
});

test("lemonade unit interpretation does not invent other recipes, densities, or batch portions", () => {
  const changes: ((recipe: HistoryRecipe) => void)[] = [
    (r) => {
      r.sourceId = "different";
    },
    (r) => {
      r.kind = "different";
    },
    (r) => {
      r.components[0].ingredientSourceId = "different";
    },
    (r) => {
      r.components[0].sourceUnit = "lb";
    },
    (r) => {
      r.components[0].sourceQuantity = "64";
    },
    (r) => {
      r.components[0].quantity = "64";
    },
    (r) => {
      r.components[0].unit = "lb";
    },
    (r) => {
      r.components.push({ ...r.components[0], id: "duplicate" });
    },
    (r) => {
      r.components[0].childId = "other-prep";
    },
  ];
  for (let index = 0; index < estimates.rules.length; index++) {
    for (const change of changes) {
      const source = fixture(index);
      change(source);
      assert.equal(
        attachAcceptedRecipeAssumptions("mooyah", [source])[0].components[0]
          .evidence?.acceptedQuantity,
        undefined,
      );
    }
    const source = fixture(index);
    assert.equal(attachAcceptedRecipeAssumptions("dunn", [source])[0], source);
  }
});
