import assert from "node:assert/strict";
import test from "node:test";
import { attachAcceptedRecipeAssumptions } from "./acceptedRecipeAssumptions";
import { attachPanPortionEstimates } from "./panPortionEstimates";
import shared from "./panPortionEstimates.v1.json";
import confirmed from "./opsRecipeConfirmations.v1.json";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

const auditedPreps = [
  {
    sourceId: "2042",
    nominalOz: 32,
    inputs: [{ ingredientSourceId: "1080", quantity: "32", unit: "oz" }],
    parents: [
      ["1165", "0.5"],
      ["156", "0.5"],
      ["162", "0.5"],
      ["228", "1"],
      ["434", "0.5"],
      ["436", "0.5"],
      ["446", "0.5"],
      ["454", "0.5"],
      ["550", "0.5"],
      ["555", "0.5"],
      ["557", "0.5"],
      ["559", "0.5"],
      ["59", "0.5"],
      ["64", "0.5"],
    ],
  },
  {
    sourceId: "2043",
    nominalOz: 32,
    inputs: [
      { ingredientSourceId: "1080", quantity: "32", unit: "oz" },
      { ingredientSourceId: "1104", quantity: "0.25", unit: "oz" },
    ],
    parents: [
      ["153", "2"],
      ["173", "2"],
      ["230", "1.5"],
      ["432", "2"],
      ["450", "2"],
      ["462", "2"],
      ["66", "2"],
      ["720", "2"],
      ["847", "2"],
      ["868", "2"],
      ["871", "2"],
    ],
  },
  {
    sourceId: "2047",
    nominalOz: 40,
    inputs: [{ ingredientSourceId: "1016", quantity: "40", unit: "oz" }],
    parents: [
      ["1165", "2"],
      ["183", "4"],
      ["426", "2"],
      ["489", "4"],
      ["515", "6"],
      ["53", "2"],
      ["685", "3"],
      ["690", "4"],
    ],
  },
  {
    sourceId: "2018",
    nominalOz: 24,
    inputs: [
      { ingredientSourceId: "1076", quantity: "24", unit: "oz" },
      { ingredientSourceId: "1104", quantity: "0.25", unit: "oz" },
    ],
    parents: [
      ["211", "1"],
      ["420", "1"],
      ["432", "1"],
      ["51", "1"],
      ["66", "1"],
      ["971", "0.5"],
    ],
  },
];

function fixture(prepIndex = 1, parentId = "173", quantity = "2") {
  const definition = auditedPreps[prepIndex];
  const child: HistoryRecipe = {
    id: `prep-${definition.sourceId}`,
    sourceId: definition.sourceId,
    name: definition.sourceId,
    kind: "prep",
    components: definition.inputs.map((input) => ({
      id: `${definition.sourceId}-${input.ingredientSourceId}`,
      name: input.ingredientSourceId,
      ingredientId: input.ingredientSourceId,
      ingredientSourceId: input.ingredientSourceId,
      quantity: input.quantity,
      sourceQuantity: input.quantity,
      unit: input.unit,
      sourceUnit: input.unit,
      childId: null,
    })),
  };
  const parent: HistoryRecipe = {
    id: `parent-${parentId}`,
    sourceId: parentId,
    name: parentId,
    kind: "menu",
    components: [
      {
        id: `portion-${parentId}-${definition.sourceId}`,
        name: definition.sourceId,
        childId: child.id,
        ingredientId: null,
        quantity,
        sourceQuantity: quantity,
        unit: "1/6 PAN",
        sourceUnit: "1/6 PAN",
      },
    ],
  };
  return { parent, child, definition };
}

test("shared pan manifest records the Ops anchor, audited scope and superseded estimates", () => {
  assert.equal(shared.provenance.acceptedAt, "2026-10-26");
  assert.equal(
    shared.provenance.acceptedBy,
    "User instruction in conversation",
  );
  assert.match(shared.provenance.operationsApproval, /review pending/i);
  assert.equal(shared.reference.sourceRuleId, "quesonario-53-onion-strings");
  assert.equal(shared.reference.quantity, "1");
  assert.equal(shared.reference.unit, "1/3 PAN");
  assert.equal(shared.reference.weightOz, "1");
  assert.equal(shared.rules.length, 4);
  for (const expected of auditedPreps) {
    const rule = shared.rules.find(
      (entry) => entry.prepId === expected.sourceId,
    )!;
    assert.ok(rule, expected.sourceId);
    assert.equal(rule.sourceRecipeUnit, "1/6 PAN");
    assert.equal(rule.weightOzPerRecipeUnit, "0.5");
    assert.equal(Number(rule.nominalBatchInputWeightOz), expected.nominalOz);
    assert.deepEqual(
      [...rule.parentIds].sort(),
      expected.parents.map(([id]) => id).sort(),
    );
    assert.deepEqual(rule.expectedPrepInputs, expected.inputs);
    assert.ok(rule.supersedesRuleIds.length > 0);
  }
});

test("all 39 audited one-sixth-pan rows use the shared half-ounce estimate and retain source amounts", () => {
  let checked = 0;
  for (const [index, definition] of auditedPreps.entries()) {
    for (const [parentId, quantity] of definition.parents) {
      const { parent, child } = fixture(index, parentId, quantity);
      const [p, c] = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
      const line = p.components[0];
      const actual = prepFraction(p, line, c)!;
      const expectedOz = Number(quantity) / 2;
      assert.ok(
        Math.abs(actual.fraction - expectedOz / definition.nominalOz) < 1e-12,
        `${parentId} → ${definition.sourceId}`,
      );
      assert.equal(line.quantity, quantity);
      assert.equal(line.sourceQuantity, quantity);
      assert.equal(line.unit, "1/6 PAN");
      assert.equal(line.sourceUnit, "1/6 PAN");
      assert.equal(
        line.evidence?.estimatedServingAllocation?.displayQuantity,
        String(expectedOz),
      );
      assert.equal(
        line.evidence?.estimatedServingAllocation?.displayUnit,
        "oz",
      );
      assert.match(actual.assumption!, /pending/i);
      assert.equal(
        actual.opsConfirmation,
        undefined,
        "shared portions remain estimates",
      );
      assert.equal(
        parent.components[0].evidence,
        undefined,
        "the original source graph is preserved",
      );
      checked++;
    }
  }
  assert.equal(checked, 39);
});

test("A1 onion costs stay pending until the portion is measured and the prep yield is known", () => {
  const { parent, child } = fixture();
  const graph = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
  const purchases: MonthlyPurchase[] = [
    {
      ingredient_id: "1080",
      store_id: "A",
      month: "2026-10",
      date: "2026-10-01",
      pack: "1 x 32 OZ",
      spend: "3.20",
      cases: "1",
    },
    {
      ingredient_id: "1104",
      store_id: "A",
      month: "2026-10",
      date: "2026-10-01",
      pack: "1 x 1 OZ",
      spend: "2",
      cases: "1",
    },
  ];
  const summary = calculateRecipeCostHistory(parent.id, graph, purchases, true)
    .histories[0].summary;
  assert.equal(summary.total, null);
  const [pending] = summary.componentCosts;
  assert.equal(pending.knownSubtotal, null);
  assert.equal(pending.recipeQuantity, null);
  assert.equal(pending.recipeUnit, null);
  assert.deepEqual(pending.portionReview, {
    recipeId: parent.id,
    componentId: parent.components[0].id,
  });
  assert.equal(pending.missingReason, "Portion measurement needed");
  assert.equal(summary.lines.length, 0);

  const reviewed = {
    ...graph[0],
    components: [
      {
        ...graph[0].components[0],
        quantity: "1",
        unit: "oz",
        portionConfirmed: true,
        evidence: {},
      },
    ],
  };
  const price = (prep: HistoryRecipe) =>
    calculateRecipeCostHistory(reviewed.id, [reviewed, prep], purchases, true)
      .histories[0].summary;
  assert.equal(
    price(graph[1]).componentCosts[0].portionReview?.flagId,
    `prep_yield:${child.id}`,
  );
  const priced = price({ ...graph[1], batchYieldOz: 32 });
  assert.equal(priced.complete, true);
  assert.ok(Math.abs(priced.total! - (3.2 + 0.25 * 2) / 32) < 1e-12);
  assert.equal(priced.componentCosts[0].portionReview, undefined);
  assert.equal(priced.lines.length, 2);
});

test("shared pan estimates reject changed source definitions and ambiguous parent rows", () => {
  for (const change of [
    "brand",
    "parent",
    "parentKind",
    "parentUnit",
    "sourceUnit",
    "sourceQuantity",
    "parentQuantity",
    "zeroQuantity",
    "negativeQuantity",
    "invalidQuantity",
    "duplicatePortion",
    "child",
    "childKind",
    "ingredient",
    "inputQuantity",
    "inputUnit",
    "inputSourceUnit",
    "inputSourceQuantity",
    "extraInput",
    "missingInput",
  ] as const) {
    const { parent, child } = fixture();
    let brand = "mooyah";
    if (change === "brand") brand = "dunn_brothers";
    if (change === "parent") parent.sourceId = "unreviewed";
    if (change === "parentKind") parent.kind = "prep";
    if (change === "parentUnit") parent.components[0].unit = "1/3 PAN";
    if (change === "sourceUnit") parent.components[0].sourceUnit = "1/3 PAN";
    if (change === "sourceQuantity") parent.components[0].sourceQuantity = "3";
    if (change === "parentQuantity") parent.components[0].quantity = "3";
    if (change === "zeroQuantity")
      parent.components[0].quantity = parent.components[0].sourceQuantity = "0";
    if (change === "negativeQuantity")
      parent.components[0].quantity = parent.components[0].sourceQuantity =
        "-1";
    if (change === "invalidQuantity")
      parent.components[0].quantity = parent.components[0].sourceQuantity =
        "NaN";
    if (change === "duplicatePortion")
      parent.components.push({ ...parent.components[0], id: "duplicate" });
    if (change === "child") child.sourceId = "unreviewed";
    if (change === "childKind") child.kind = "menu";
    if (change === "ingredient")
      child.components[0].ingredientSourceId = "unreviewed";
    if (change === "inputQuantity") child.components[0].quantity = "31";
    if (change === "inputUnit") child.components[0].unit = "fl oz";
    if (change === "inputSourceUnit") child.components[0].sourceUnit = "fl oz";
    if (change === "inputSourceQuantity")
      child.components[0].sourceQuantity = "31";
    if (change === "extraInput")
      child.components.push({ ...child.components[0], id: "extra" });
    if (change === "missingInput") child.components.pop();
    const result = attachPanPortionEstimates(brand, [parent, child]);
    assert.equal(
      result[0].components[0].evidence?.estimatedServingAllocation,
      undefined,
      change,
    );
  }
});

test("specific Ops-confirmed fries, chips, fried-onion and lettuce portions retain their own units and yields", () => {
  for (const rule of confirmed.portionRules) {
    const child: HistoryRecipe = {
      id: `prep-${rule.prepId}`,
      sourceId: rule.prepId,
      name: rule.prepId,
      kind: "prep",
      components: rule.expectedPrepInputs.map((input) => ({
        id: `input-${input.ingredientSourceId}`,
        name: input.ingredientSourceId,
        ingredientId: input.ingredientSourceId,
        ingredientSourceId: input.ingredientSourceId,
        quantity: input.quantity,
        unit: input.unit,
        childId: null,
      })),
    };
    const parent: HistoryRecipe = {
      id: `parent-${rule.parentId}`,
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
    const [p, c] = attachAcceptedRecipeAssumptions("mooyah", [parent, child]);
    const actual = prepFraction(p, p.components[0], c)!;
    assert.equal(
      actual.fraction,
      Number(rule.allocationNumerator) / Number(rule.allocationDenominator),
    );
    assert.equal(actual.opsConfirmation, rule.confirmation);
    assert.equal(actual.assumption, null);
    assert.equal(
      p.components[0].evidence?.estimatedServingAllocation,
      undefined,
    );
    assert.equal(
      p.components[0].evidence?.opsConfirmedAllocation?.displayUnit,
      rule.displayUnit,
    );
  }
});

test("already confirmed allocations are not replaced by shared pan inference", () => {
  const { parent, child } = fixture();
  parent.components[0].evidence = {
    allocationFraction: "0.125",
    opsConfirmedAllocation: {
      operationsApproval: "Confirmed for the specific portion or yield only",
      confirmation: "Specific reviewed serving",
    },
  };
  const [p, c] = attachPanPortionEstimates("mooyah", [parent, child]);
  assert.equal(prepFraction(p, p.components[0], c)?.fraction, 0.125);
  assert.equal(p.components[0].evidence?.estimatedServingAllocation, undefined);
});

test("unrelated saved allocations are not silently superseded by the shared estimate", () => {
  for (const evidence of [
    { allocationFraction: "0.125" },
    { acceptedAllocation: { id: "unrelated-reviewed-allocation" } },
    {
      allocationFraction: "0.125",
      estimatedServingAllocation: { ruleId: "unrelated-reviewed-serving" },
    },
    {
      allocationFraction: "0.125",
      estimatedServingAllocation: {
        ruleId: "shared-pan-2043-half-weight-oz-per-sixth-v1",
      },
      acceptedAllocation: { id: "unrelated-reviewed-allocation" },
    },
    {
      allocationFraction: "0.125",
      estimatedServingAllocation: { ruleId: "unrelated-reviewed-serving" },
      acceptedAllocation: { id: "grilled-onions-2043-two-fl-oz-addon-v1" },
    },
  ]) {
    const { parent, child } = fixture();
    parent.components[0].evidence = structuredClone(evidence);
    const original = structuredClone(evidence);
    const [p] = attachPanPortionEstimates("mooyah", [parent, child]);
    assert.deepEqual(p.components[0].evidence, original);
  }
});
