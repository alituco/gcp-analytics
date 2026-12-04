import assert from "node:assert/strict";
import test from "node:test";
import estimate from "./tractorServingEstimate.v1.json";
import superseded from "../../archive/tractorServingEstimate.superseded.v3.json";
import oneCup from "../../archive/tractorServingEstimate.superseded.v4-one-cup.json";
import { attachAcceptedRecipeAssumptions } from "../recipes/acceptedRecipeAssumptions";
import { collectRecipeFlags } from "../../costing/recipeFlags";
import {
  attachTractorServingEstimate,
  hasMatchingFountainDefinition,
} from "./tractorServingEstimate";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

function fixture(prepId = "2030") {
  const batches: HistoryRecipe[] = estimate.batches.map((batch) => ({
    id: batch.prepId,
    sourceId: batch.prepId,
    name: batch.prepId,
    kind: "prep",
    components: batch.expectedPrepInputs.map((input) => ({
      id: `${batch.prepId}-${input.ingredientSourceId}`,
      ingredientId: input.ingredientSourceId,
      ingredientSourceId: input.ingredientSourceId,
      childId: null,
      name: input.ingredientSourceId,
      quantity: input.quantity,
      sourceQuantity: input.quantity,
      unit: "effectiveUnit" in input ? input.effectiveUnit : input.unit,
      sourceUnit: input.unit,
    })),
  }));
  const definition = estimate.fountainDefinitions.find(
    (item) => item.prepId === prepId,
  )!;
  const fountain: HistoryRecipe = {
    id: prepId,
    sourceId: prepId,
    name: prepId,
    kind: "prep",
    components: definition.expectedInputs.map((input, index) => ({
      id: `${prepId}-${index}`,
      ingredientId: input.targetKind === "ingredient" ? input.sourceId : null,
      ingredientSourceId:
        input.targetKind === "ingredient" ? input.sourceId : null,
      childId: input.targetKind === "recipe" ? input.sourceId : null,
      name: input.sourceId,
      quantity: input.quantity,
      sourceQuantity: input.quantity,
      unit: input.unit,
      sourceUnit: input.unit,
    })),
  };
  const parent: HistoryRecipe = {
    id: "parent",
    sourceId: "936",
    name: "Fountain contents",
    kind: "menu",
    components: [
      {
        id: "one-drink",
        childId: prepId,
        ingredientId: null,
        name: prepId,
        quantity: "1",
        unit: definition.parentUnit,
        sourceQuantity: "1",
        sourceUnit: definition.parentUnit,
      },
    ],
  };
  return {
    definition,
    fountain,
    batches,
    parent,
    recipes: [parent, fountain, ...batches],
  };
}
function purchases(recipes: HistoryRecipe[]): MonthlyPurchase[] {
  return [
    ...new Set(
      recipes
        .flatMap((recipe) => recipe.components.map((line) => line.ingredientId))
        .filter(Boolean),
    ),
  ].flatMap((id) =>
    [
      { date: "2025-01-10", month: "2025-01", store_id: "A", spend: "32" },
      { date: "2025-02-10", month: "2025-02", store_id: "B", spend: "64" },
      { date: "2026-01-10", month: "2026-01", store_id: "A", spend: "96" },
    ].map((data) => ({
      ...data,
      ingredient_id: id!,
      product_id: id!,
      pack: "1 x 32 FL OZ",
      cases: "1",
    })),
  );
}

function measurementFlags(recipes: HistoryRecipe[]) {
  return collectRecipeFlags(
    "mooyah",
    "2026-12-02",
    recipes.map((recipe) => ({ ...recipe, latestRevision: recipe.id })),
    attachAcceptedRecipeAssumptions("mooyah", recipes),
    { ingredients: [], preps: [] },
    purchases(recipes),
    [],
    { start: "2025-01-01", end: "2026-12-02" },
  );
}

test("all matched fountain flavors, nested prep shares and whole cups use workbook costing without an Ops portion question", () => {
  for (const def of estimate.fountainDefinitions) {
    const { recipes, fountain, parent } = fixture(def.prepId);
    const flags = measurementFlags(recipes);
    for (const recipe of [parent, fountain]) {
      for (const line of recipe.components) {
        assert.equal(
          flags.some(
            (flag) =>
              flag.recipeId === recipe.id && flag.componentId === line.id,
          ),
          false,
          line.id,
        );
      }
    }
  }
});

test("all three fountain definitions apply their own serving allowance once", () => {
  for (const def of estimate.fountainDefinitions) {
    const { recipes, fountain, parent, batches } = fixture(def.prepId);
    // This test isolates the approved cup allowances from the separate concentrate unit review.
    for (const batch of batches)
      for (const ingredient of batch.components)
        if (ingredient.ingredientSourceId === "1042")
          ingredient.workbookUnitConfirmed = true;
    const original = structuredClone(recipes);
    const attached = attachAcceptedRecipeAssumptions("mooyah", recipes);
    const p = attached[0],
      f = attached[1];
    assert.deepEqual(
      recipes,
      original,
      "runtime estimate never mutates caller/source graph",
    );
    assert.equal(f.evidence?.servingEstimate!.quantity, def.servingFlOz);
    assert.equal(p.components[0].evidence?.allocationFraction, "1");
    assert.equal(
      p.components[0].evidence?.estimatedServingAllocation!.displayQuantity,
      def.servingFlOz,
    );
    assert.equal(
      hasMatchingFountainDefinition(
        new Map(attached.map((recipe) => [recipe.id, recipe])),
        def.prepId,
      ),
      true,
    );
    for (let index = 0; index < f.components.length; index++) {
      const line = f.components[index],
        input = def.expectedInputs[index],
        raw = fountain.components[index];
      assert.equal(line.sourceQuantity, raw.quantity);
      assert.equal(line.sourceUnit, raw.unit);
      assert.match(line.evidence!.assumptionLabel!, /Assumption — Ops pending/);
      if (line.childId) {
        const expectedFraction =
          (Number(input.quantity) * Number(def.allowanceFactor)) / 32;
        const child = attached.find((recipe) => recipe.id === line.childId)!;
        assert.equal(prepFraction(f, line, child)?.fraction, expectedFraction);
        assert.equal(
          line.quantity,
          raw.quantity,
          "BATCH export remains untouched",
        );
        assert.ok(
          Math.abs(
            Number(line.evidence?.estimatedServingAllocation!.displayQuantity) -
              expectedFraction * 304,
          ) < 1e-10,
        );
        assert.equal(
          line.evidence?.estimatedServingAllocation!.displayUnit,
          "fl oz prepared",
        );
      } else {
        assert.ok(
          Math.abs(
            Number(line.quantity) -
              Number(raw.quantity) * Number(def.allowanceFactor),
          ) < 1e-11,
        );
        assert.equal(
          line.evidence?.estimatedServingAllocation!.displayUnit,
          "fl oz syrup",
        );
      }
    }
    for (const batch of attached.slice(2)) {
      assert.equal(batch.evidence?.preparedBatchYield!.quantity, "304");
      if (batch.sourceId === "2035")
        assert.match(
          batch.evidence!.preparedBatchYield!.confirmation!,
          /Ops confirmed/,
        );
      else {
        assert.equal(
          batch.evidence?.preparedBatchYield.confirmation,
          undefined,
        );
        assert.match(
          batch.evidence!.preparedBatchYield!.operationsApproval!,
          /Estimate/,
        );
      }
    }
    const cost = calculateRecipeCostHistory(
      fountain.id,
      attached,
      purchases(attached),
      true,
      { year: 2025 },
    );
    const parentCost = calculateRecipeCostHistory(
      parent.id,
      attached,
      purchases(attached),
      true,
      { year: 2025 },
    );
    const expected = def.expectedInputs.reduce(
      (sum, input) =>
        sum + Number(input.quantity) * Number(def.allowanceFactor),
      0,
    );
    for (const [storeId, multiplier] of [
      ["A", 1],
      ["B", 2],
      [null, 1.5],
    ] as const) {
      const history = cost.histories.find((item) => item.storeId === storeId)!;
      const parentHistory = parentCost.histories.find(
        (item) => item.storeId === storeId,
      )!;
      assert.equal(
        history.summary.complete,
        true,
        JSON.stringify(history.summary.missing),
      );
      assert.ok(
        Math.abs(history.summary.total! - expected * multiplier) < 1e-10,
      );
      assert.equal(
        parentHistory.summary.total,
        history.summary.total,
        "parent consumes the child cup once",
      );
      assert.equal(
        parentHistory.summary.componentCosts[0].recipeQuantity,
        def.servingFlOz,
      );
      assert.match(history.summary.priceEnd!, /^2025-/);
    }
    const twice = attachAcceptedRecipeAssumptions("mooyah", attached);
    assert.deepEqual(twice, attached, "reapplying shared policy is idempotent");
    assert.equal(batches[0].evidence, undefined);
  }
});

test("a change to a workbook BATCH amount invalidates the fountain formula and still requires a measurement", () => {
  const { recipes, fountain } = fixture();
  const unknown = fountain.components.find((line) => line.childId)!;
  unknown.quantity = unknown.sourceQuantity = "7.125";
  const flag = measurementFlags(recipes).find(
    (item) => item.recipeId === fountain.id && item.componentId === unknown.id,
  );
  assert.ok(flag);
  assert.equal(flag.workbookLine?.quantity, "7.125");
  assert.equal(flag.workbookLine?.unit, "BATCH");
});

test("named regular Tractor flavors all use the same restored 24 prepared ounces and retain their original concentrate pour", () => {
  for (const rule of estimate.namedFlavorMenus) {
    const { batches } = fixture();
    const parent: HistoryRecipe = {
      id: rule.recipeId,
      sourceId: rule.recipeId,
      name: rule.recipeId,
      kind: "menu",
      components: [
        {
          id: "flavor",
          ingredientId: rule.ingredientSourceId,
          ingredientSourceId: rule.ingredientSourceId,
          childId: null,
          name: rule.ingredientSourceId,
          quantity: rule.sourceQuantity,
          sourceQuantity: rule.sourceQuantity,
          sourceUnit: rule.sourceUnit,
          unit: rule.effectiveUnit,
        },
      ],
    };
    const flags = measurementFlags([parent, ...batches]);
    assert.ok(
      flags.every(
        (flag) =>
          flag.recipeId !== parent.id ||
          flag.portionGroup?.mode === "workbook_unit",
      ),
    );
    const recipes = attachAcceptedRecipeAssumptions("mooyah", [
      parent,
      ...batches,
    ]);
    const line = recipes[0].components[0];
    assert.equal(line.sourceQuantity, "1.88");
    assert.equal(line.sourceUnit, rule.sourceUnit);
    assert.ok(Math.abs(Number(line.quantity) - (24 * 32) / 304) < 1e-11);
    assert.equal(
      line.evidence?.estimatedServingAllocation!.displayQuantity,
      "24",
    );
    assert.equal(
      line.evidence?.estimatedServingAllocation.displayUnit,
      "fl oz prepared",
    );
    const result = calculateRecipeCostHistory(
      parent.id,
      recipes,
      purchases(recipes),
      true,
    );
    const storeA = result.histories.find((item) => item.storeId === "A")!;
    assert.ok(
      Math.abs(storeA.summary.total! - (3 * 24) / 9.5) < 1e-10,
      "latest2026storeAprice is used",
    );
    assert.equal(storeA.summary.componentCosts[0].recipeQuantity, "24");
    assert.equal(storeA.summary.componentCosts[0].recipeUnit, "fl oz prepared");
    assert.deepEqual(
      attachAcceptedRecipeAssumptions("mooyah", recipes),
      recipes,
    );
  }
});

test("restored regular allowance scales the source syrup amount once and charges its parent once", () => {
  const { recipes } = fixture();
  const attached = attachAcceptedRecipeAssumptions("mooyah", recipes);
  const regular = attached[1],
    parent = attached[0];
  const cherry = regular.components.find(
    (line) => line.ingredientSourceId === "1118",
  )!;
  assert.equal(Number(cherry.sourceQuantity), 0.1041);
  assert.equal(Number(cherry.quantity), 0.12492);
  assert.equal(regular.evidence?.servingEstimate!.quantity, "24");
  assert.equal(regular.evidence?.servingEstimate.includesRefills, true);
  assert.equal(parent.components[0].evidence?.allocationFraction, "1");
  assert.equal(
    parent.components[0].evidence?.estimatedServingAllocation!.displayQuantity,
    "24",
  );
  assert.equal(estimate.rule.servingFlOz, "24");
  assert.equal(estimate.rule.includesRefills, true);
  assert.equal(
    estimate.fountainDefinitions.find((def) => def.prepId === "2032")
      ?.servingFlOz,
    "12",
  );
  assert.equal(
    estimate.fountainDefinitions.find((def) => def.prepId === "2031")
      ?.servingFlOz,
    "32",
  );
  assert.equal(
    superseded.rule.servingFlOz,
    "24",
    "the original refill policy remains recorded",
  );
});

test("tagged v3 and v4 allocations replay to the restored allowance without overriding unrelated decisions", () => {
  for (const previous of [superseded, oneCup]) {
    const { recipes } = fixture();
    const old = attachAcceptedRecipeAssumptions("mooyah", recipes);
    const regular = old[1],
      parent = old[0];
    const previousDefinition = previous.fountainDefinitions.find(
      (d) => d.prepId === "2030",
    )!;
    const oldCompositeId =
      "ruleId" in previousDefinition
        ? previousDefinition.ruleId
        : "composite-fountain-2030-shared-serving-v1";
    assert.ok(typeof oldCompositeId === "string");
    for (const line of regular.components) {
      const record = line.evidence!.estimatedServingAllocation!;
      record.ruleId = oldCompositeId;
      record.version = previous.version;
      record.allowanceFactor = previousDefinition.allowanceFactor;
      const concentrate =
        Number(line.sourceQuantity) *
        Number(previousDefinition.allowanceFactor);
      if (line.ingredientId) {
        line.quantity = String(concentrate);
        record.displayQuantity = line.quantity;
      } else {
        line.evidence!.allocationFraction = String(concentrate / 32);
        record.weightedConcentrateFlOz = String(concentrate);
        record.displayQuantity = String((concentrate / 32) * 304);
        const confirmation = line.evidence!.opsConfirmedAllocation;
        if (confirmation) {
          confirmation.ruleId = oldCompositeId;
          confirmation.version = previous.version;
        }
      }
    }
    const serving = parent.components[0].evidence!.estimatedServingAllocation!;
    const oldParentRuleId =
      "parentRuleId" in previousDefinition
        ? previousDefinition.parentRuleId
        : "fountain-parent-2030-one-serving-v1";
    assert.ok(typeof oldParentRuleId === "string");
    serving.ruleId = oldParentRuleId;
    serving.version = previous.version;
    serving.displayQuantity = previousDefinition.servingFlOz;
    const revised = attachAcceptedRecipeAssumptions("mooyah", old);
    assert.equal(
      Number(
        revised[1].components.find((l) => l.ingredientSourceId === "1118")!
          .quantity,
      ),
      0.12492,
    );
    assert.equal(
      revised[0].components[0].evidence!.estimatedServingAllocation!
        .displayQuantity,
      "24",
    );
    assert.equal(revised[0].components[0].evidence!.allocationFraction, "1");
    assert.deepEqual(
      attachAcceptedRecipeAssumptions("mooyah", revised),
      revised,
    );
    for (const kind of ["accepted", "confirmed"] as const) {
      const protectedGraph = structuredClone(old);
      const line = protectedGraph[1].components[0];
      if (kind === "accepted")
        line.evidence!.acceptedAllocation = {
          ruleId: "separate-accepted-decision",
        };
      else
        line.evidence!.opsConfirmedAllocation = {
          ruleId: "foreign-confirmation",
          version: previous.version,
        };
      const protectedBefore = structuredClone(protectedGraph[1].components);
      // A protected or unmatched definition does not carry a verified formula marker.
      for (const component of protectedBefore)
        delete component.calculatedForCosting;
      const protectedAfter = attachAcceptedRecipeAssumptions(
        "mooyah",
        protectedGraph,
      );
      assert.deepEqual(
        protectedAfter[1].components,
        protectedBefore,
        `${previous.version}: ${kind}`,
      );
    }
  }
});

test("mixed Tractor and named flavors restore from both prior policies while mismatched ownership stays protected", () => {
  for (const previous of [superseded, oneCup]) {
    const { batches } = fixture();
    const mixed: HistoryRecipe = {
      id: "2037",
      sourceId: "2037",
      name: "Regular Tractor",
      kind: "prep",
      components: estimate.rule.flavors.map((flavor) => ({
        id: flavor.prepId,
        childId: flavor.prepId,
        ingredientId: null,
        name: flavor.prepId,
        quantity: flavor.sourceRecipeQuantity,
        sourceQuantity: flavor.sourceRecipeQuantity,
        unit: "BATCH",
        sourceUnit: "BATCH",
      })),
    };
    const oldMixed = attachAcceptedRecipeAssumptions("mooyah", [
      mixed,
      ...batches,
    ]);
    for (const [index, line] of oldMixed[0].components.entries()) {
      const priorFlavor = previous.rule.flavors[index];
      const record = line.evidence!.estimatedServingAllocation!;
      record.ruleId = previous.rule.id;
      record.version = previous.version;
      record.displayQuantity = priorFlavor.servingFlOz;
      record.servingFlOz = priorFlavor.servingFlOz;
      record.totalServingFlOz = previous.rule.servingFlOz;
      line.evidence!.allocationFraction = String(
        Number(priorFlavor.servingFlOz) / 304,
      );
      if (line.evidence!.opsConfirmedAllocation) {
        line.evidence!.opsConfirmedAllocation.ruleId = previous.rule.id;
        line.evidence!.opsConfirmedAllocation.version = previous.version;
      }
    }
    const restoredMixed = attachAcceptedRecipeAssumptions("mooyah", oldMixed);
    for (const [index, line] of restoredMixed[0].components.entries()) {
      assert.equal(
        line.quantity,
        estimate.rule.flavors[index].sourceRecipeQuantity,
      );
      assert.equal(
        line.evidence!.estimatedServingAllocation!.ruleId,
        estimate.rule.id,
      );
      assert.equal(
        line.evidence!.estimatedServingAllocation!.displayQuantity,
        estimate.rule.flavors[index].servingFlOz,
      );
      assert.equal(
        Number(line.evidence!.allocationFraction),
        Number(estimate.rule.flavors[index].servingFlOz) / 304,
      );
    }
    assert.deepEqual(
      attachAcceptedRecipeAssumptions("mooyah", restoredMixed),
      restoredMixed,
    );

    for (const rule of estimate.namedFlavorMenus) {
      const named: HistoryRecipe = {
        id: rule.recipeId,
        sourceId: rule.recipeId,
        name: rule.recipeId,
        kind: "menu",
        components: [
          {
            id: "flavor",
            ingredientId: rule.ingredientSourceId,
            ingredientSourceId: rule.ingredientSourceId,
            childId: null,
            name: rule.ingredientSourceId,
            quantity: rule.sourceQuantity,
            sourceQuantity: rule.sourceQuantity,
            sourceUnit: rule.sourceUnit,
            unit: rule.effectiveUnit,
          },
        ],
      };
      const old = attachAcceptedRecipeAssumptions("mooyah", [
        named,
        ...batches,
      ]);
      const line = old[0].components[0],
        record = line.evidence!.estimatedServingAllocation!;
      record.ruleId =
        previous.version === superseded.version
          ? `named-tractor-${rule.recipeId}-regular-24-fl-oz-v1`
          : `named-tractor-${rule.recipeId}-regular-20-fl-oz-one-cup-v1`;
      record.version = previous.version;
      line.quantity = String((Number(previous.rule.servingFlOz) * 32) / 304);
      record.displayQuantity = previous.rule.servingFlOz;
      record.concentrateFlOz = line.quantity;
      const restored = attachAcceptedRecipeAssumptions("mooyah", old);
      assert.ok(
        Math.abs(Number(restored[0].components[0].quantity) - (24 * 32) / 304) <
          1e-11,
      );
      assert.equal(restored[0].components[0].sourceQuantity, "1.88");
      assert.equal(
        restored[0].components[0].evidence!.estimatedServingAllocation!.ruleId,
        rule.ruleId,
      );
      assert.equal(
        restored[0].components[0].evidence!.estimatedServingAllocation!
          .displayQuantity,
        "24",
      );
      assert.deepEqual(
        attachAcceptedRecipeAssumptions("mooyah", restored),
        restored,
      );
      const unrelated = structuredClone(old);
      unrelated[0].components[0].evidence!.opsConfirmedAllocation = {
        ruleId: "foreign",
        version: previous.version,
      };
      const before = structuredClone(unrelated[0]);
      delete before.components[0].calculatedForCosting;
      assert.deepEqual(
        attachAcceptedRecipeAssumptions("mooyah", unrelated)[0],
        before,
      );
      const wrongPair = structuredClone(old);
      wrongPair[0].components[0].evidence!.estimatedServingAllocation!.version =
        previous.version === superseded.version
          ? oneCup.version
          : superseded.version;
      const beforeWrong = structuredClone(wrongPair[0]);
      delete beforeWrong.components[0].calculatedForCosting;
      assert.deepEqual(
        attachAcceptedRecipeAssumptions("mooyah", wrongPair)[0],
        beforeWrong,
        "prior version and rule ID must match the same frozen policy",
      );
    }
  }
});

test("full definition, effective conversion, nested yield and explicit-allocation guards prevent unsupported guesses", () => {
  for (const changed of [
    "brand",
    "kind",
    "quantity",
    "effectiveQuantity",
    "unit",
    "input",
    "duplicate",
    "missing",
    "extra",
    "batchKind",
    "batchQuantity",
    "batchUnit",
    "batchIngredient",
    "missingBatch",
    "explicit",
    "accepted",
  ] as const) {
    const { recipes, fountain, batches } = fixture();
    if (changed === "kind") fountain.kind = "menu";
    if (changed === "quantity") fountain.components[0].sourceQuantity = "42";
    if (changed === "effectiveQuantity") fountain.components[0].quantity = "42";
    if (changed === "unit") fountain.components[0].unit = "oz";
    if (changed === "input")
      fountain.components[0].ingredientSourceId = "unreviewed";
    if (changed === "duplicate")
      fountain.components[1] = { ...fountain.components[0], id: "duplicate" };
    if (changed === "missing") fountain.components.pop();
    if (changed === "extra")
      fountain.components.push({ ...fountain.components[0], id: "extra" });
    if (changed === "batchKind") batches[0].kind = "menu";
    if (changed === "batchQuantity") batches[0].components[0].quantity = "64";
    if (changed === "batchUnit") batches[2].components[0].unit = "oz";
    if (changed === "batchIngredient")
      batches[0].components[0].ingredientSourceId = "1113";
    if (changed === "missingBatch") recipes.pop();
    if (changed === "explicit")
      fountain.components[0].evidence = { allocationFraction: "0.5" };
    if (changed === "accepted")
      fountain.components[0].evidence = {
        acceptedAllocation: { ruleId: "different" },
      };
    const before = structuredClone(recipes);
    attachTractorServingEstimate(
      changed === "brand" ? "dunn" : "mooyah",
      recipes,
    );
    assert.deepEqual(fountain.components, before[1].components, changed);
    assert.equal(fountain.evidence?.servingEstimate, undefined, changed);
    assert.equal(
      recipes[0].components[0].evidence?.allocationFraction,
      undefined,
      changed,
    );
  }
});

test("one custom fountain serving is allocated only for its exact matched serving unit and raw/effective quantity", () => {
  for (const changed of [
    "unit",
    "sourceQuantity",
    "effectiveQuantity",
    "explicit",
    "accepted",
  ] as const) {
    const { recipes, parent } = fixture();
    const line = parent.components[0];
    if (changed === "unit") line.unit = "12 OZ FOUNTAIN";
    if (changed === "sourceQuantity") line.sourceQuantity = "2";
    if (changed === "effectiveQuantity") line.quantity = "2";
    if (changed === "explicit") line.evidence = { allocationFraction: "0.25" };
    if (changed === "accepted")
      line.evidence = { acceptedAllocation: { ruleId: "different" } };
    const before = structuredClone(line);
    attachTractorServingEstimate("mooyah", recipes);
    assert.deepEqual(line, before, changed);
  }
});

test("shared304-fl-oz policy does not reinterpret tea, soda or shake definitions", () => {
  for (const sourceId of ["2033", "2034", "2039", "2040", "112"]) {
    const { fountain, batches } = fixture();
    fountain.sourceId = sourceId;
    const before = structuredClone(fountain);
    attachTractorServingEstimate("mooyah", [fountain, ...batches]);
    assert.deepEqual(fountain, before);
  }
});

test("single-flavor allowance rejects altered source pours, effective units, kinds and prior serving decisions", () => {
  for (const rule of estimate.namedFlavorMenus) {
    for (const changed of [
      "kind",
      "ingredient",
      "sourceQuantity",
      "effectiveQuantity",
      "sourceUnit",
      "effectiveUnit",
      "extra",
      "explicit",
      "estimated",
      "confirmed",
    ] as const) {
      const { batches } = fixture();
      const parent: HistoryRecipe = {
        id: rule.recipeId,
        sourceId: rule.recipeId,
        name: rule.recipeId,
        kind: "menu",
        components: [
          {
            id: "flavor",
            ingredientId: rule.ingredientSourceId,
            ingredientSourceId: rule.ingredientSourceId,
            childId: null,
            name: rule.ingredientSourceId,
            quantity: rule.sourceQuantity,
            sourceQuantity: rule.sourceQuantity,
            sourceUnit: rule.sourceUnit,
            unit: rule.effectiveUnit,
          },
        ],
      };
      const line = parent.components[0];
      if (changed === "kind") parent.kind = "prep";
      if (changed === "ingredient") line.ingredientSourceId = "unreviewed";
      if (changed === "sourceQuantity") line.sourceQuantity = "2";
      if (changed === "effectiveQuantity") line.quantity = "2";
      if (changed === "sourceUnit") line.sourceUnit = "lb";
      if (changed === "effectiveUnit") line.unit = "lb";
      if (changed === "extra") parent.components.push({ ...line, id: "extra" });
      if (changed === "explicit") line.evidence = { allocationFraction: "0.2" };
      if (changed === "estimated")
        line.evidence = {
          estimatedServingAllocation: {
            ruleId: "different",
            displayQuantity: "20",
          },
        };
      if (changed === "confirmed")
        line.evidence = { opsConfirmedAllocation: { ruleId: "different" } };
      const before = structuredClone(parent);
      attachTractorServingEstimate("mooyah", [parent, ...batches]);
      assert.deepEqual(parent, before, `${rule.recipeId}: ${changed}`);
    }
  }
});

test("existing Tractor mixes also guard raw versus effective source shapes and preserve explicit decisions", () => {
  for (const changed of [
    "parentQuantity",
    "parentUnit",
    "childQuantity",
    "childUnit",
    "explicit",
    "accepted",
    "confirmed",
  ] as const) {
    const { batches } = fixture();
    const parent: HistoryRecipe = {
      id: "2037",
      sourceId: "2037",
      name: "Regular Tractor",
      kind: "prep",
      components: estimate.rule.flavors.map((flavor) => ({
        id: flavor.prepId,
        childId: flavor.prepId,
        ingredientId: null,
        name: flavor.prepId,
        quantity: flavor.sourceRecipeQuantity,
        sourceQuantity: flavor.sourceRecipeQuantity,
        unit: "BATCH",
        sourceUnit: "BATCH",
      })),
    };
    const line = parent.components[0];
    if (changed === "parentQuantity") line.quantity = "99";
    if (changed === "parentUnit") line.unit = "fl oz";
    if (changed === "childQuantity") batches[0].components[0].quantity = "64";
    if (changed === "childUnit") batches[0].components[0].unit = "oz";
    if (changed === "explicit") line.evidence = { allocationFraction: "0.5" };
    if (changed === "accepted")
      line.evidence = { acceptedAllocation: { ruleId: "different" } };
    if (changed === "confirmed")
      line.evidence = { opsConfirmedAllocation: { ruleId: "different" } };
    const before = structuredClone(parent);
    attachTractorServingEstimate("mooyah", [parent, ...batches]);
    assert.deepEqual(parent, before, changed);
  }
});
