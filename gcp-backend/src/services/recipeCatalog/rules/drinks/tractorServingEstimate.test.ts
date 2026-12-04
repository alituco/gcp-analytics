import assert from "node:assert/strict";
import test from "node:test";
import estimate from "./tractorServingEstimate.v1.json";
import { attachAcceptedRecipeAssumptions } from "../recipes/acceptedRecipeAssumptions";
import { collectRecipeFlags } from "../../costing/recipeFlags";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

function fixture(
  sourceId = "2037",
  kind = "prep",
  rule = estimate.rule as
    | typeof estimate.rule
    | (typeof estimate.additionalRules)[number],
) {
  const children: HistoryRecipe[] = estimate.batches.map((flavor) => ({
    id: flavor.prepId,
    sourceId: flavor.prepId,
    name: flavor.prepId,
    kind: "prep",
    components: flavor.expectedPrepInputs.map((input) => ({
      id: input.ingredientSourceId,
      ingredientId: input.ingredientSourceId,
      ingredientSourceId: input.ingredientSourceId,
      name: input.ingredientSourceId,
      quantity: input.quantity,
      unit: input.unit,
      childId: null,
    })),
  }));
  const parent: HistoryRecipe = {
    id: "regular",
    sourceId,
    name: "TRACTOR - REGULAR",
    kind,
    components: rule.flavors.map((flavor) => ({
      id: `portion-${flavor.prepId}`,
      ingredientId: null,
      childId: flavor.prepId,
      name: flavor.prepId,
      quantity: flavor.sourceRecipeQuantity,
      unit: "BATCH",
    })),
  };
  return { parent, children };
}

test("restored 24-fl-oz allowance is the whole regular Tractor drink, split 6.66/17.34 using the source flavor mix", () => {
  for (const target of estimate.rule.parents) {
    const { parent, children } = fixture(target.id, target.kind);
    const original = structuredClone([parent, ...children]);
    const [p, ...c] = attachAcceptedRecipeAssumptions("mooyah", [
      parent,
      ...children,
    ]);
    assert.deepEqual(p.evidence!.servingEstimate, {
      quantity: "24",
      unit: "fl oz",
      includesRefills: true,
      label: "Ops estimate",
      note: estimate.rule.note,
    });
    for (const [index, flavor] of estimate.rule.flavors.entries()) {
      const fraction = prepFraction(p, p.components[index], c[index])!;
      assert.equal(fraction.fraction, Number(flavor.servingFlOz) / 304);
      assert.equal(fraction.assumption, estimate.rule.assumption);
      assert.equal(
        fraction.opsConfirmation,
        estimate.batches[index].confirmation,
      );
      assert.equal(p.components[index].quantity, flavor.sourceRecipeQuantity);
      assert.equal(p.components[index].unit, "BATCH");
      assert.equal(
        p.components[index].evidence!.estimatedServingAllocation!
          .operationsApproval,
        "Estimate; Operations review pending",
      );
      assert.equal(
        p.components[index].evidence!.estimatedServingAllocation!
          .totalServingFlOz,
        "24",
      );
      assert.equal(
        p.components[index].evidence!.estimatedServingAllocation!
          .alternativeServingFlOz,
        undefined,
      );
    }
    assert.equal(
      estimate.rule.flavors.reduce(
        (sum, flavor) => sum + Number(flavor.servingFlOz),
        0,
      ),
      24,
    );
    assert.equal(
      prepFraction(p, p.components[0], c[0])!.fraction +
        prepFraction(p, p.components[1], c[1])!.fraction,
      24 / 304,
    );
    assert.deepEqual([parent, ...children], original);
  }
  assert.match(
    estimate.provenance.opsFollowUp,
    /24 oz with a refill, or 32 oz/,
  );
});

test("the complete definition and both flavor preps must match; incompatible source quantities are untouched", () => {
  const { parent, children } = fixture();
  assert.equal(
    attachAcceptedRecipeAssumptions("dunn", [parent, ...children])[0],
    parent,
  );
  for (const change of [
    "fountain",
    "large",
    "refill",
    "parentKind",
    "quantity",
    "unit",
    "child",
    "childKind",
    "ingredient",
    "inputQuantity",
    "inputUnit",
    "extraInput",
    "missingInput",
    "duplicate",
    "missingFlavor",
    "directIngredient",
  ] as const) {
    const p = structuredClone(parent),
      c = structuredClone(children);
    if (change === "fountain") p.sourceId = "2030";
    if (change === "large") p.sourceId = "2038";
    if (change === "refill") p.sourceId = "1156";
    if (change === "parentKind") p.kind = "menu";
    if (change === "quantity") p.components[0].quantity = "0.123";
    if (change === "unit") p.components[0].unit = "fl oz";
    if (change === "child") c[0].sourceId = "2058";
    if (change === "childKind") c[0].kind = "menu";
    if (change === "ingredient")
      c[0].components[0].ingredientSourceId = "unreviewed";
    if (change === "inputQuantity") c[0].components[0].quantity = "64";
    if (change === "inputUnit") c[0].components[0].unit = "oz";
    if (change === "extraInput")
      c[0].components.push({ ...c[0].components[0], id: "extra" });
    if (change === "missingInput") c[0].components = [];
    if (change === "duplicate")
      p.components.push({ ...p.components[0], id: "duplicate" });
    if (change === "missingFlavor") p.components.pop();
    if (change === "directIngredient") p.components[0].ingredientId = "1054";
    const [attached] = attachAcceptedRecipeAssumptions("mooyah", [p, ...c]);
    assert.equal(
      attached.components.some(
        (line) => line.evidence?.estimatedServingAllocation,
      ),
      false,
      change,
    );
    assert.equal(attached.evidence?.servingEstimate, undefined, change);
  }
});

test("history, summary and display share the restored 24-fl-oz allowance with store and 2025 isolation", () => {
  const { parent, children } = fixture();
  const recipes = attachAcceptedRecipeAssumptions("mooyah", [
    parent,
    ...children,
  ]);
  const purchases: MonthlyPurchase[] = children.flatMap((child) => [
    {
      ingredient_id: child.components[0].ingredientId!,
      month: "2025-01",
      date: "2025-01-20",
      store_id: "A",
      pack: "1 x 32 FL OZ",
      spend: "38",
      cases: "1",
    },
    {
      ingredient_id: child.components[0].ingredientId!,
      month: "2025-02",
      date: "2025-02-20",
      store_id: "B",
      pack: "1 x 32 FL OZ",
      spend: "76",
      cases: "1",
    },
    {
      ingredient_id: child.components[0].ingredientId!,
      month: "2026-01",
      date: "2026-01-20",
      store_id: "A",
      pack: "1 x 32 FL OZ",
      spend: "3800",
      cases: "1",
    },
  ]);
  const result = calculateRecipeCostHistory(
    parent.id,
    recipes,
    purchases,
    true,
    { year: 2025 },
  );
  assert.equal(result.servingEstimate!.quantity, "24");
  assert.equal(result.servingEstimate!.label, "Ops estimate");
  for (const [store, expected] of [
    ["A", 3],
    ["B", 6],
    [null, 4.5],
  ] as const) {
    const history = result.histories.find((h) => h.storeId === store)!;
    assert.ok(Math.abs(history.summary.total! - expected) < 1e-12);
    assert.equal(history.summary.componentCosts[0].recipeQuantity, "6.66");
    assert.equal(history.summary.componentCosts[1].recipeQuantity, "17.34");
    assert.equal(history.summary.componentCosts[0].recipeUnit, "fl oz");
    assert.deepEqual(history.summary.assumptions, [estimate.rule.assumption]);
    assert.deepEqual(history.summary.opsConfirmations, [
      estimate.batches[0].confirmation,
    ]);
    assert.deepEqual(history.summary.componentCosts[0].assumptions, [
      estimate.rule.assumption,
    ]);
    assert.deepEqual(history.summary.componentCosts[0].opsConfirmations, [
      estimate.batches[0].confirmation,
    ]);
    assert.deepEqual(
      history.summary.componentCosts[1].opsConfirmations,
      [],
      "manufacturer strawberry yield is not an Ops confirmation",
    );
    assert.ok(Math.abs(history.months[11].total! - expected) < 1e-12);
    assert.match(history.summary.priceEnd!, /^2025-/);
  }
});

test("large and refill definitions reuse batch yields and retain their distinct listed volumes", () => {
  for (const rule of estimate.additionalRules) {
    for (const target of rule.parents) {
      const { parent, children } = fixture(target.id, target.kind, rule);
      const original = structuredClone([parent, ...children]);
      const [attached, ...batches] = attachAcceptedRecipeAssumptions("mooyah", [
        parent,
        ...children,
      ]);
      assert.deepEqual(attached.evidence!.servingEstimate, {
        quantity: rule.servingFlOz,
        unit: "fl oz",
        includesRefills: false,
        label: "Portion estimate",
        note: rule.note,
      });
      assert.equal(
        rule.flavors.reduce(
          (sum, flavor) => sum + Number(flavor.servingFlOz),
          0,
        ),
        Number(rule.servingFlOz),
      );
      for (const [index, flavor] of rule.flavors.entries()) {
        const line = attached.components[index];
        const fraction = prepFraction(attached, line, batches[index])!;
        assert.equal(
          fraction.fraction,
          Number(flavor.sourceRecipeQuantity) /
            Number(estimate.preparedBatchFlOz),
        );
        assert.equal(fraction.assumption, rule.assumption);
        assert.equal(
          fraction.opsConfirmation,
          estimate.batches[index].confirmation,
        );
        assert.equal(
          line.quantity,
          flavor.sourceRecipeQuantity,
          "preserve source quantity",
        );
        assert.equal(line.unit, "BATCH", "preserve source unit");
        assert.equal(
          line.evidence!.estimatedServingAllocation!.displayQuantity,
          flavor.sourceRecipeQuantity,
        );
        assert.equal(
          line.evidence!.estimatedServingAllocation!.totalServingFlOz,
          rule.servingFlOz,
        );
        assert.equal(
          line.evidence!.estimatedServingAllocation!.alternativeServingFlOz,
          undefined,
        );
        assert.match(
          line.evidence!.estimatedServingAllocation!.acceptedBy!,
          /same batch calculations/,
        );
        if (index === 1)
          assert.match(
            line.evidence!.estimatedServingAllocation!.batchSource!,
            /Manufacturer/,
          );
      }
      assert.deepEqual([parent, ...children], original);
    }
  }
});

test("matching Tractor and refill recipes retain their own formula and never request the calculated flavor split", () => {
  function flagsFor(recipes: HistoryRecipe[]) {
    return collectRecipeFlags(
      "mooyah",
      "2026-12-02",
      recipes.map((recipe) => ({ ...recipe, latestRevision: recipe.id })),
      attachAcceptedRecipeAssumptions("mooyah", recipes),
      { ingredients: [], preps: [] },
      [],
      [],
      null,
    );
  }
  for (const rule of [estimate.rule, ...estimate.additionalRules]) {
    const { children } = fixture();
    const parents = rule.parents.map((target) => {
      const { parent } = fixture(target.id, target.kind, rule);
      parent.id = target.id;
      for (const line of parent.components) {
        line.id = target.id + "-" + line.childId;
        line.sourceQuantity = line.quantity;
        line.sourceUnit = line.unit;
      }
      return parent;
    });
    const changed = structuredClone(parents.find((r) => r.kind === "menu")!);
    changed.components[0].quantity = changed.components[0].sourceQuantity =
      "12";
    const graph = [...parents, ...children];
    const flags = flagsFor(graph);
    const costed = attachAcceptedRecipeAssumptions("mooyah", graph);
    for (const parent of parents) {
      const attached = costed.find((r) => r.id === parent.id)!;
      for (const [i, line] of attached.components.entries()) {
        assert.equal(
          flags.some((flag) => flag.componentId === line.id),
          false,
          `Unexpected flavor portion prompt for ${line.id}`,
        );
        assert.equal(line.unit, "BATCH");
        assert.equal(
          line.evidence!.estimatedServingAllocation!.operationsApproval,
          "Estimate; Operations review pending",
        );
        const fraction = prepFraction(attached, line, children[i])!;
        assert.equal(
          fraction.fraction,
          Number(rule.flavors[i].servingFlOz) /
            Number(estimate.preparedBatchFlOz),
        );
      }
    }
    const unresolved = flagsFor([changed, ...children]);
    assert.ok(
      unresolved.some((flag) => flag.componentId === changed.components[0].id),
      "an unmatched workbook BATCH quantity must still reach Ops",
    );
  }
});

test("new portions share consistent history totals, component display and store/year isolation", () => {
  for (const rule of estimate.additionalRules) {
    for (const target of rule.parents) {
      const { parent, children } = fixture(target.id, target.kind, rule);
      const recipes = attachAcceptedRecipeAssumptions("mooyah", [
        parent,
        ...children,
      ]);
      const purchases: MonthlyPurchase[] = children.flatMap((child) => [
        {
          ingredient_id: child.components[0].ingredientId!,
          month: "2025-01",
          date: "2025-01-20",
          store_id: "A",
          pack: "1 x 32 FL OZ",
          spend: "38",
          cases: "1",
        },
        {
          ingredient_id: child.components[0].ingredientId!,
          month: "2025-02",
          date: "2025-02-20",
          store_id: "B",
          pack: "1 x 32 FL OZ",
          spend: "76",
          cases: "1",
        },
        {
          ingredient_id: child.components[0].ingredientId!,
          month: "2026-01",
          date: "2026-01-20",
          store_id: "A",
          pack: "1 x 32 FL OZ",
          spend: "3800",
          cases: "1",
        },
      ]);
      const result = calculateRecipeCostHistory(
        parent.id,
        recipes,
        purchases,
        true,
        { year: 2025 },
      );
      assert.equal(result.servingEstimate!.quantity, rule.servingFlOz);
      assert.equal(result.servingEstimate!.label, "Portion estimate");
      assert.equal(result.servingEstimate!.includesRefills, false);
      for (const [store, batchCost] of [
        ["A", 38],
        ["B", 76],
        [null, 57],
      ] as const) {
        const history = result.histories.find((h) => h.storeId === store)!;
        const expected =
          (batchCost * Number(rule.servingFlOz)) /
          Number(estimate.preparedBatchFlOz);
        assert.ok(Math.abs(history.summary.total! - expected) < 1e-12);
        assert.ok(Math.abs(history.months[11].total! - expected) < 1e-12);
        assert.equal(
          history.summary.componentCosts[0].recipeQuantity,
          rule.flavors[0].sourceRecipeQuantity,
        );
        assert.equal(
          history.summary.componentCosts[1].recipeQuantity,
          rule.flavors[1].sourceRecipeQuantity,
        );
        assert.equal(history.summary.componentCosts[0].recipeUnit, "fl oz");
        assert.deepEqual(history.summary.assumptions, [rule.assumption]);
        assert.deepEqual(history.summary.componentCosts[0].opsConfirmations, [
          estimate.batches[0].confirmation,
        ]);
        assert.deepEqual(
          history.summary.componentCosts[1].opsConfirmations,
          [],
        );
        assert.match(history.summary.priceEnd!, /^2025-/);
      }
    }
  }
});

test("large/refill guards reject altered and incomplete unrelated definitions", () => {
  for (const rule of estimate.additionalRules) {
    for (const target of rule.parents) {
      for (const change of [
        "brand",
        "parentKind",
        "quantity",
        "unit",
        "extraFlavor",
        "missingFlavor",
        "inputQuantity",
        "inputUnit",
        "inputIngredient",
        "childKind",
        "duplicateFlavor",
      ] as const) {
        const { parent, children } = fixture(target.id, target.kind, rule);
        if (change === "parentKind")
          parent.kind = target.kind === "prep" ? "menu" : "prep";
        if (change === "quantity") parent.components[0].quantity = "24";
        if (change === "unit") parent.components[0].unit = "fl oz";
        if (change === "extraFlavor")
          parent.components.push({ ...parent.components[0], id: "extra" });
        if (change === "missingFlavor") parent.components.pop();
        if (change === "inputQuantity")
          children[0].components[0].quantity = "64";
        if (change === "inputUnit") children[0].components[0].unit = "oz";
        if (change === "inputIngredient")
          children[0].components[0].ingredientSourceId = "1055";
        if (change === "childKind") children[0].kind = "menu";
        if (change === "duplicateFlavor")
          parent.components[1] = { ...parent.components[0], id: "duplicate" };
        const [attached] = attachAcceptedRecipeAssumptions(
          change === "brand" ? "dunn" : "mooyah",
          [parent, ...children],
        );
        assert.equal(
          attached.evidence?.servingEstimate,
          undefined,
          `${target.id}: ${change}`,
        );
        assert.equal(
          attached.components.some(
            (line) => line.evidence?.estimatedServingAllocation,
          ),
          false,
          `${target.id}: ${change}`,
        );
      }
    }
  }
  for (const sourceId of ["2030", "2031", "2032", "738", "736", "734"]) {
    const { parent, children } = fixture(sourceId);
    const [attached] = attachAcceptedRecipeAssumptions("mooyah", [
      parent,
      ...children,
    ]);
    assert.equal(attached.evidence?.servingEstimate, undefined, sourceId);
    assert.equal(
      attached.components.some(
        (line) => line.evidence?.estimatedServingAllocation,
      ),
      false,
      sourceId,
    );
  }
});
