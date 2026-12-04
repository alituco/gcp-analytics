import assert from "node:assert/strict";
import test from "node:test";
import contents from "./fountainDrinkContentLinks.v1.json";
import tractor from "./tractorServingEstimate.v1.json";
import { attachTractorServingEstimate } from "./tractorServingEstimate";
import {
  attachFountainDrinkContentLinks,
  fountainDrinkContentComponentId,
  fountainDrinkDependencySourcePairs,
  runtimeFountainDrinkComponents,
} from "./fountainDrinkContentLinks";
import {
  calculateRecipeCostHistory,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

function fixture(sourceId = "112") {
  const rule = contents.rules.find((rule) => rule.parentSourceId === sourceId)!;
  const definition = tractor.fountainDefinitions.find(
    (entry) => entry.prepId === rule.childSourceId,
  )!;
  const parent: HistoryRecipe = {
    id: "drink-uuid",
    sourceId,
    name: "Drink",
    kind: "menu",
    components: [
      {
        id: "original-cup",
        name: "Cup",
        quantity: "1",
        unit: "ea",
        sourceQuantity: "1",
        sourceUnit: "ea",
        ingredientId: "cup",
        ingredientSourceId: rule.cupIngredientSourceId,
        childId: null,
      },
    ],
  };
  const child: HistoryRecipe = {
    id: "fountain-uuid",
    sourceId: definition.prepId,
    name: "Weighted fountain",
    kind: "prep",
    components: definition.expectedInputs.map((input, index) => ({
      id: `fountain-line-${index}`,
      name: input.sourceId,
      quantity: input.quantity,
      unit: input.unit,
      sourceQuantity: input.quantity,
      sourceUnit: input.unit,
      ingredientId: input.targetKind === "ingredient" ? input.sourceId : null,
      ingredientSourceId:
        input.targetKind === "ingredient" ? input.sourceId : null,
      childId: input.targetKind === "recipe" ? input.sourceId : null,
    })),
  };
  const batches: HistoryRecipe[] = tractor.batches.map((batch) => ({
    id: batch.prepId,
    sourceId: batch.prepId,
    name: batch.prepId,
    kind: "prep",
    components: batch.expectedPrepInputs.map((input) => ({
      id: `concentrate-${input.ingredientSourceId}`,
      name: input.ingredientSourceId,
      quantity: input.quantity,
      unit: "effectiveUnit" in input ? input.effectiveUnit : input.unit,
      sourceQuantity: input.quantity,
      sourceUnit: input.unit,
      ingredientId: input.ingredientSourceId,
      ingredientSourceId: input.ingredientSourceId,
      childId: null,
    })),
  }));
  return { parent, child, rows: [parent, child, ...batches], rule };
}

test("reviewed regular contents and analogous large estimate preserve cups and add one stable serving", () => {
  for (const sourceId of ["112", "115"]) {
    const { parent, child, rows, rule } = fixture(sourceId);
    const originalCup = structuredClone(parent.components[0]);
    attachTractorServingEstimate("mooyah", rows);
    attachFountainDrinkContentLinks("mooyah", rows);
    assert.equal(parent.components.length, 2);
    assert.deepEqual(parent.components[0], originalCup);
    const line = parent.components[1];
    assert.equal(line.childId, child.id);
    assert.equal(line.unit, rule.sourceUnit);
    assert.equal(line.quantity, "1");
    assert.equal(line.evidence?.allocationFraction, "1");
    assert.equal(
      line.evidence?.runtimeDrinkContentLink!.decision,
      rule.decision,
    );
    assert.match(
      line.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.equal(line.id, fountainDrinkContentComponentId(parent.id, rule.id));
    const replay = structuredClone(rows);
    attachFountainDrinkContentLinks("mooyah", rows);
    assert.deepEqual(rows, replay);
    assert.deepEqual(runtimeFountainDrinkComponents(parent, rows)[0].recipe, {
      recipeId: child.id,
      sourceId: child.sourceId,
      name: child.name,
      recipeType: "prep",
    });
  }
});

test("a drink includes the weighted beverage once plus its cup, for all stores and an individual store", () => {
  for (const sourceId of ["112", "115"]) {
    const { parent, child, rows } = fixture(sourceId);
    attachTractorServingEstimate("mooyah", rows);
    attachFountainDrinkContentLinks("mooyah", rows);
    const ingredients = [
      ...new Set(
        rows.flatMap((entry) =>
          entry.components.flatMap((line) =>
            line.ingredientId ? [line.ingredientId] : [],
          ),
        ),
      ),
    ];
    const purchases: MonthlyPurchase[] = ["A", "B"].flatMap((store_id) =>
      ingredients.map((ingredient_id) => ({
        ingredient_id,
        month: "2026-10",
        date: "2026-10-22",
        store_id,
        pack: ingredient_id === "cup" ? "1 x 1 EA" : "1 x 1 FO",
        spend: store_id === "A" ? "2" : "4",
        cases: "1",
      })),
    );
    const result = calculateRecipeCostHistory(parent.id, rows, purchases, true);
    const beverage = calculateRecipeCostHistory(
      child.id,
      rows,
      purchases,
      true,
    );
    for (const history of result.histories) {
      const drink = history.summary;
      const contents = beverage.histories.find(
        (entry) => entry.storeId === history.storeId,
      )!.summary;
      const cupCost =
        history.storeId === "A" ? 2 : history.storeId === "B" ? 4 : 3;
      assert.equal(drink.complete, true);
      assert.ok(Math.abs(drink.total! - contents.total! - cupCost) < 1e-10);
      assert.equal(drink.componentCosts.length, 2);
      assert.equal(
        drink.componentCosts[1].componentId,
        parent.components[1].id,
      );
      assert.ok(
        drink.assumptions.some((message) =>
          message.includes(
            sourceId === "112"
              ? "User-confirmed contents"
              : "Large Drink includes",
          ),
        ),
      );
    }
  }
});

test("changed cups, child definitions, duplicate inputs, existing links and other brands are not inferred", () => {
  for (const mutate of [
    (rows: HistoryRecipe[]) => {
      rows[0].kind = "prep";
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components[0].sourceQuantity = "2";
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components[0].sourceUnit = "BOTTLE";
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components[0].quantity = "2";
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components[0].unit = "oz";
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components[0].ingredientSourceId = "different";
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components.push({ ...rows[0].components[0], id: "extra" });
    },
    (rows: HistoryRecipe[]) => {
      rows[0].components.push({
        id: "existing-link",
        name: "existing",
        quantity: "1",
        unit: "20 OZ FOUNTAIN",
        ingredientId: null,
        childId: rows[1].id,
      });
    },
    (rows: HistoryRecipe[]) => {
      rows[1].components[0].sourceQuantity = "99";
    },
    (rows: HistoryRecipe[]) => {
      rows[1].components.push({ ...rows[1].components[0], id: "duplicate" });
    },
    (rows: HistoryRecipe[]) => {
      rows[2].components[0].sourceQuantity = "64";
    },
    (rows: HistoryRecipe[]) => {
      rows.push({ ...rows[1], id: "second-fountain-definition" });
    },
  ]) {
    const { rows } = fixture();
    mutate(rows);
    const before = structuredClone(rows);
    attachFountainDrinkContentLinks("mooyah", rows);
    assert.deepEqual(rows, before);
  }
  const { rows } = fixture();
  const before = structuredClone(rows);
  attachFountainDrinkContentLinks("dunn_brothers", rows);
  assert.deepEqual(rows, before);
  assert.deepEqual(fountainDrinkDependencySourcePairs("dunn_brothers"), []);
  assert.deepEqual(fountainDrinkDependencySourcePairs("mooyah"), [
    ["112", "2030"],
    ["115", "2031"],
  ]);
});
