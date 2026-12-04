import assert from "node:assert/strict";
import test from "node:test";
import { costGraphAt } from "../../costing/recipeDefinitionTimeline";
import { collectRecipeFlags } from "../../costing/recipeFlags";
import estimates from "./toppingPortionEstimates.v1.json";
import { attachAcceptedRecipeAssumptions } from "./acceptedRecipeAssumptions";
import { attachToppingPortionEstimates } from "./toppingPortionEstimates";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryComponent,
  type HistoryRecipe,
  type MonthlyPurchase,
} from "../../costing/recipeCostHistory";

function ingredient(
  id: string,
  quantity: string,
  unit: string,
): HistoryComponent {
  return {
    id: `ingredient-${id}`,
    name: id,
    ingredientId: id,
    ingredientSourceId: id,
    childId: null,
    quantity,
    unit,
  };
}
function child(id: string, quantity: string, unit: string): HistoryComponent {
  return {
    id: `child-${id}`,
    name: id,
    ingredientId: null,
    childId: id,
    quantity,
    unit,
  };
}
function prep(id: string, components: HistoryComponent[]): HistoryRecipe {
  return { id, sourceId: id, name: id, kind: "prep", components };
}
function parent(
  id: string,
  components = [child("2046", "1", "1/3 PAN")],
): HistoryRecipe {
  return { id, sourceId: id, name: id, kind: "menu", components };
}
function onion(): HistoryRecipe {
  return prep("2046", [
    ingredient("1104", "2.5", "oz"),
    ingredient("1011", "16", "fl oz"),
    ingredient("1080", "32", "oz"),
    ingredient("1044", "17", "oz"),
  ]);
}
function ranch(): HistoryRecipe {
  return prep("2045", [
    ingredient("1041", "1", "ea"),
    ingredient("1074", "64", "fl oz"),
    ingredient("1011", "64", "fl oz"),
  ]);
}
function spicy(): HistoryRecipe {
  return prep("2044", [
    ingredient("1099", "8", "fl oz"),
    child("2045", "8", "BATCH"),
  ]);
}
function graph1165(): HistoryRecipe[] {
  return [
    parent("1165", [
      child("2046", "1", "1/3 PAN"),
      child("2044", "6.25E-2", "BOTTLE"),
    ]),
    onion(),
    spicy(),
    ranch(),
  ];
}
const portion = (
  graph: HistoryRecipe[],
  parentId = "1165",
  prepId = "2046",
) => {
  const p = graph.find((recipe) => recipe.sourceId === parentId)!;
  const line = p.components.find((component) => component.childId === prepId)!;
  return {
    p,
    line,
    fraction: prepFraction(
      p,
      line,
      graph.find((recipe) => recipe.id === prepId)!,
    ),
  };
};

test("audited one-unit onion rows reuse one topping as an estimate; reviewed burgers stay Ops confirmed", () => {
  const rule = estimates.rules[0];
  assert.equal(rule.parentIds.length, 17);
  const source = [
    ...rule.parentIds.map((id) => parent(id)),
    parent("51"),
    parent("53"),
    onion(),
  ];
  const attached = attachAcceptedRecipeAssumptions("mooyah", source);
  for (const id of rule.parentIds) {
    const result = portion(attached, id);
    assert.equal(result.fraction!.fraction, 1 / 19, id);
    assert.match(result.fraction!.assumption!, /Assumption.*Ops pending/);
    assert.equal(result.fraction!.opsConfirmation, undefined);
    assert.equal(result.line.evidence!.opsConfirmedAllocation, undefined);
    assert.equal(
      result.line.evidence!.estimatedServingAllocation!.displayQuantity,
      "1",
    );
    assert.equal(
      result.line.evidence!.estimatedServingAllocation!.displayUnit,
      "oz",
    );
    assert.equal(
      result.line.evidence!.estimatedServingAllocation!.operationsApproval,
      "Estimate; Operations review pending",
    );
  }
  for (const id of ["51", "53"]) {
    const result = portion(attached, id);
    assert.equal(result.fraction!.fraction, 1 / 19);
    assert.equal(result.fraction!.assumption, null);
    assert.match(
      result.fraction!.opsConfirmation!,
      /1-oz finished onion-string topping/,
    );
    assert.equal(result.line.evidence!.estimatedServingAllocation, undefined);
  }
  assert.equal(
    source[0].components[0].evidence,
    undefined,
    "original source graph remains unchanged",
  );
});

test("an unmeasured onion topping and ranch portion keep historical and current totals pending", () => {
  const graph = attachAcceptedRecipeAssumptions("mooyah", graph1165());
  const buys: MonthlyPurchase[] = [
    ...["1104", "1080", "1044"].map((id) => ({
      ingredient_id: id,
      month: "2025-01",
      date: "2025-01-15",
      store_id: "A",
      pack: "1 x 16 OZ",
      spend: "16",
      cases: "1",
      product_id: id,
    })),
    ...["1011", "1074", "1099"].map((id) => ({
      ingredient_id: id,
      month: "2025-01",
      date: "2025-01-15",
      store_id: "A",
      pack: "1 x 16 FL OZ",
      spend: "16",
      cases: "1",
      product_id: id,
    })),
    {
      ingredient_id: "1041",
      month: "2025-01",
      date: "2025-01-15",
      store_id: "A",
      pack: "1 x 1 CT",
      spend: "2",
      cases: "1",
      product_id: "1041",
    },
    {
      ingredient_id: "1080",
      month: "2026-10",
      date: "2026-10-22",
      store_id: "A",
      pack: "1 x 16 OZ",
      spend: "32",
      cases: "1",
      product_id: "1080",
    },
  ];
  const history = calculateRecipeCostHistory("1165", graph, buys, true, {
    sourceStart: "2025-01-01",
    sourceEnd: "2026-10-22",
  });
  const all = history.histories[0];
  assert.equal(all.summary.total, null);
  assert.ok(all.months.every((month) => month.total === null));
  for (const line of all.summary.componentCosts) {
    assert.equal(line.cost, null);
    assert.equal(line.recipeQuantity, null);
    assert.equal(line.recipeUnit, null);
    assert.deepEqual(line.portionReview, {
      recipeId: "1165",
      componentId: line.componentId,
    });
  }
  assert.deepEqual(all.summary.opsConfirmations, []);
  const provenance = portion(graph, "1165", "2044").line.evidence!
    .estimatedServingAllocation!;
  assert.match(provenance.referenceScope!, /Store 145 reference/);
  assert.equal(provenance.referenceAcceptedAt, "2026-10-16T05:48:16.212132Z");
  assert.equal(
    calculateRecipeCostHistory("1165", graph, buys, true, { summaryOnly: true })
      .histories[0].summary.total,
    all.summary.total,
  );
});

test("onion estimates reject unknown pan meanings, changed definitions, duplicate rows, and other brands", () => {
  const changes: ((graph: HistoryRecipe[]) => void)[] = [
    (g) => {
      g[0].sourceId = "1175";
      g[0].components[0].quantity = "6";
    },
    (g) => {
      g[0].sourceId = "new-parent";
    },
    (g) => {
      g[0].kind = "prep";
    },
    (g) => {
      g[0].components[0].quantity = "2";
    },
    (g) => {
      g[0].components[0].unit = "PAN";
    },
    (g) => {
      g[0].components[0].sourceQuantity = "2";
    },
    (g) => {
      g[0].components[0].sourceUnit = "PAN";
    },
    (g) => {
      g[0].components[0].sourceQuantity = "1";
      g[0].components[0].quantity = "2";
    },
    (g) => {
      g[0].components[0].sourceUnit = "1/3 PAN";
      g[0].components[0].unit = "PAN";
    },
    (g) => {
      g[0].components.push({
        ...g[0].components[0],
        id: "duplicate-parent-row",
      });
    },
    (g) => {
      g[0].components.push({
        ...g[0].components[0],
        ingredientId: "malformed-dual-target",
        id: "duplicate-parent-row",
      });
    },
    (g) => {
      g[1].components[0].quantity = "3";
    },
    (g) => {
      g[1].components[0].sourceQuantity = "3";
    },
    (g) => {
      g[1].components[0].sourceQuantity = "2.5";
      g[1].components[0].quantity = "5";
    },
    (g) => {
      g[1].components[0].sourceUnit = "oz";
      g[1].components[0].unit = "fl oz";
    },
    (g) => {
      g[1].components[0].unit = "ea";
    },
    (g) => {
      g[1].components[0].ingredientSourceId = "different";
    },
    (g) => {
      g[1].components.push({ ...g[1].components[0], id: "duplicate-input" });
    },
    (g) => {
      g[1].kind = "menu";
    },
  ];
  for (const change of changes) {
    const source = [parent("1165"), onion()];
    change(source);
    const attached = attachAcceptedRecipeAssumptions("mooyah", source);
    assert.equal(
      attached[0].components[0].evidence?.allocationFraction,
      undefined,
    );
  }
  const source = [parent("1165"), onion()];
  assert.equal(attachToppingPortionEstimates("dunn", source), source);
  assert.equal(attachAcceptedRecipeAssumptions("dunn", source), source);
});

test("spicy ranch is limited to the anchored fraction and complete nested ranch definition", () => {
  const changes: ((graph: HistoryRecipe[]) => void)[] = [
    (g) => {
      g[0].sourceId = "156";
    },
    (g) => {
      g[0].components[1].quantity = "1";
    },
    (g) => {
      g[0].components[1].unit = "BATCH";
    },
    (g) => {
      g[0].components[1].sourceQuantity = "1";
    },
    (g) => {
      g[0].components.push({
        ...g[0].components[1],
        id: "duplicate-parent-row",
      });
    },
    (g) => {
      g[2].components[0].quantity = "16";
    },
    (g) => {
      g[2].components[0].unit = "oz";
    },
    (g) => {
      g[2].components[1].quantity = "16";
    },
    (g) => {
      g[2].components[1].unit = "BOTTLE";
    },
    (g) => {
      g[2].components[1].evidence = { allocationFraction: "0.5" };
    },
    (g) => {
      g[2].components[1].evidence = {
        opsConfirmedAllocation: { confirmation: "Different reviewed portion" },
      };
    },
    (g) => {
      g[2].components.push({
        ...g[2].components[0],
        id: "duplicate-spicy-input",
      });
    },
    (g) => {
      g[3].components[1].quantity = "32";
    },
    (g) => {
      g[3].components[1].sourceUnit = "oz";
    },
    (g) => {
      g[3].components[0].ingredientSourceId = "different";
    },
    (g) => {
      g[3].components.push({
        ...g[3].components[0],
        id: "duplicate-ranch-input",
      });
    },
  ];
  for (const change of changes) {
    const source = graph1165();
    change(source);
    const attached = attachAcceptedRecipeAssumptions("mooyah", source);
    assert.equal(
      attached[0].components[1].evidence?.allocationFraction,
      undefined,
    );
  }
  const raw = graph1165();
  attachToppingPortionEstimates("mooyah", raw);
  assert.equal(
    raw[0].components[1].evidence?.allocationFraction,
    undefined,
    "the saved ranch unit conversion must already be attached",
  );
});

test("existing confirmed or saved allocations are never replaced by a portion estimate", () => {
  for (const prepId of ["2046", "2044"]) {
    for (const existing of [
      { allocationFraction: "0.5" },
      {
        acceptedAllocation: {
          id: "existing-saved-allocation",
          acceptedBy: "User",
        },
      },
      { estimatedServingAllocation: { ruleId: "existing-serving-estimate" } },
      { opsConfirmedAllocation: { confirmation: "Existing reviewed portion" } },
    ]) {
      const source = graph1165();
      const line = source[0].components.find(
        (component) => component.childId === prepId,
      )!;
      line.evidence = structuredClone(existing);
      const attached = attachAcceptedRecipeAssumptions("mooyah", source);
      assert.deepEqual(
        portion(attached, "1165", prepId).line.evidence,
        existing,
      );
    }
  }
});

test("archived burger bottle estimates stay available as evidence while unmeasured portions remain pending", () => {
  const rule = estimates.rules.find(
    (candidate) => candidate.id === "spicy-ranch-burger-one-fl-oz-serving-v1",
  )!;
  assert.deepEqual(rule.parentIds, [
    "156",
    "166",
    "175",
    "177",
    "454",
    "456",
    "464",
    "468",
    "875",
    "881",
  ]);
  const graph = attachAcceptedRecipeAssumptions("mooyah", [
    ...rule.parentIds.map((id) => parent(id, [child("2044", "1", "BOTTLE")])),
    parent("1165", [child("2044", "0.0625", "BOTTLE")]),
    parent("255", [child("2044", "1", "BOTTLE")]),
    spicy(),
    ranch(),
  ]);
  for (const id of rule.parentIds) {
    const { line, fraction } = portion(graph, id, "2044");
    assert.equal(fraction!.fraction, 1 / 16);
    assert.equal(fraction!.opsConfirmation, undefined);
    assert.match(fraction!.assumption!, /nominal 16-fl-oz bottle/);
    assert.match(fraction!.assumption!, /one 1-fl-oz serving/);
    assert.equal(line.quantity, "1", "original exported quantity is retained");
    assert.equal(line.unit, "BOTTLE", "original exported unit is retained");
    const evidence = line.evidence!.estimatedServingAllocation!;
    assert.equal(evidence.sourceRecipeQuantity, "1");
    assert.equal(evidence.sourceRecipeUnit, "BOTTLE");
    assert.equal(evidence.displayQuantity, "1");
    assert.equal(evidence.displayUnit, "fl oz");
    assert.match(
      evidence.referenceScope!,
      /new marked estimates, not confirmed portions/,
    );
  }
  assert.equal(
    portion(graph, "1165", "2044").line.evidence!.estimatedServingAllocation!
      .ruleId,
    "well-d-onion-1165-spicy-ranch-one-sixteenth-bottle-v1",
  );
  assert.equal(
    portion(graph, "255", "2044").fraction!.fraction,
    1 / 16,
    "standalone condiment now uses its separately authorized serving estimate",
  );
  const buys: MonthlyPurchase[] = [
    ...["1011", "1074", "1099"].map((id) => ({
      ingredient_id: id,
      month: "2026-10",
      date: "2026-10-22",
      store_id: "A",
      pack: "1 x 16 FL OZ",
      spend: "16",
      cases: "1",
      product_id: id,
    })),
    {
      ingredient_id: "1041",
      month: "2026-10",
      date: "2026-10-22",
      store_id: "A",
      pack: "1 x 1 CT",
      spend: "2",
      cases: "1",
      product_id: "1041",
    },
  ];
  const meal = calculateRecipeCostHistory("464", graph, buys, true).histories[0]
    .summary;
  const wholeBottle = calculateRecipeCostHistory("2044", graph, buys, true)
    .histories[0].summary;
  assert.equal(wholeBottle.total, null);
  assert.equal(meal.total, null);
  assert.equal(meal.componentCosts[0].portionReview?.recipeId, "464");
  assert.equal(meal.componentCosts[0].cost, meal.total);
  assert.deepEqual(meal.opsConfirmations, []);
});

test("burger serving inference rejects other bottle meanings and preserves existing allocations", () => {
  const changes: ((graph: HistoryRecipe[]) => void)[] = [
    (g) => {
      g[0].sourceId = "unreviewed-bottle-parent";
    },
    (g) => {
      g[0].components[0].quantity = "2";
    },
    (g) => {
      g[0].components[0].quantity = "0.0625";
    },
    (g) => {
      g[0].components[0].sourceQuantity = "2";
    },
    (g) => {
      g[0].components[0].sourceUnit = "BATCH";
    },
    (g) => {
      g[0].components.push({ ...g[0].components[0], id: "duplicate" });
    },
    (g) => {
      g[1].sourceId = "different-prep";
    },
    (g) => {
      g[1].components[0].quantity = "16";
    },
    (g) => {
      g[2].components[1].quantity = "32";
    },
    (g) => {
      g[1].components[1].evidence = { allocationFraction: "0.5" };
    },
  ];
  const fixture = () => [
    parent("464", [child("2044", "1", "BOTTLE")]),
    spicy(),
    ranch(),
  ];
  for (const change of changes) {
    const source = fixture();
    change(source);
    assert.equal(
      attachAcceptedRecipeAssumptions("mooyah", source)[0].components[0]
        .evidence?.allocationFraction,
      undefined,
    );
  }
  const source = fixture();
  assert.equal(attachAcceptedRecipeAssumptions("dunn", source), source);
  source[0].components[0].evidence = { allocationFraction: "0.25" };
  assert.equal(
    attachAcceptedRecipeAssumptions("mooyah", source)[0].components[0].evidence!
      .allocationFraction,
    "0.25",
  );
});

test("equivalent chip, lettuce, side and condiment assumptions apply with complete prep guards", () => {
  const newRules = estimates.rules.filter((rule) =>
    [
      "onion-strings-side-seven-topping-portions-v1",
      "spicy-ranch-standalone-one-fl-oz-serving-v1",
      "chips-14-raw-oz-equivalent-portion-v1",
      "chips-2-raw-oz-equivalent-portion-v1",
      "chips-1-raw-oz-equivalent-portion-v1",
      "iceburger-cup-one-third-head-equivalent-portion-v1",
    ].includes(rule.id),
  );
  assert.equal(newRules.length, 6);
  for (const rule of newRules) {
    for (const id of rule.parentIds) {
      const nested =
        rule.prepId === "2044"
          ? spicy()
          : prep(
              rule.prepId,
              rule.expectedPrepInputs.map((input) =>
                ingredient(
                  input.ingredientSourceId!,
                  input.quantity,
                  input.unit,
                ),
              ),
            );
      const source = [
        parent(id, [
          child(rule.prepId, rule.sourceRecipeQuantity, rule.sourceRecipeUnit),
        ]),
        nested,
        ranch(),
      ];
      // Raw workbook evidence still contains the old lettuce estimate. Costing replaces it
      // with the confirmed conversion, which has its own guards in opsRecipeConfirmations.
      const apply =
        rule.prepId === "2007"
          ? attachToppingPortionEstimates
          : attachAcceptedRecipeAssumptions;
      const graph = apply("mooyah", structuredClone(source));
      const result = portion(graph, id, rule.prepId);
      assert.equal(
        result.fraction!.fraction,
        Number(rule.allocationNumerator) / Number(rule.allocationDenominator),
        id,
      );
      assert.match(result.fraction!.assumption!, /Assumption.*Ops pending/);
      assert.equal(result.fraction!.opsConfirmation, undefined);
      if (rule.keepForCosting) {
        assert.equal(result.line.calculatedForCosting, true);
        const replayed = attachAcceptedRecipeAssumptions("mooyah", graph);
        assert.equal(replayed[0].components[0].calculatedForCosting, true);
        const edited = structuredClone(graph);
        edited[1].components[0].quantity = "999";
        assert.equal(
          attachAcceptedRecipeAssumptions("mooyah", edited)[0].components[0]
            .calculatedForCosting,
          undefined,
        );
      }
      assert.equal(
        result.line.evidence!.estimatedServingAllocation!.displayQuantity,
        rule.displayQuantity,
      );
      assert.equal(
        result.line.evidence!.estimatedServingAllocation!.displayUnit,
        rule.displayUnit,
      );
      for (const change of [
        "quantity",
        "unit",
        "duplicate",
        "prepDefinition",
      ] as const) {
        const changed = structuredClone(source);
        if (change === "quantity") changed[0].components[0].quantity = "999";
        if (change === "unit") changed[0].components[0].unit = "OTHER PAN";
        if (change === "duplicate")
          changed[0].components.push({
            ...changed[0].components[0],
            id: "duplicate",
          });
        if (change === "prepDefinition")
          changed[1].components[0].quantity = "999";
        assert.equal(
          apply("mooyah", changed)[0].components[0].evidence
            ?.allocationFraction,
          undefined,
          `${id}/${change}`,
        );
      }
    }
  }
});

test("named shake prep evidence identifies the base mix but does not price an unconfirmed serving", () => {
  for (const [menuId, prepId, unit, weight] of [
    ["145", "2039", "14 OZ SHAKE", "8"],
    ["147", "2040", "20 OZ SHAKE", "10"],
  ]) {
    const source = [
      parent(menuId, [child(prepId, "1", unit)]),
      prep(prepId, [ingredient("1052", weight, "oz")]),
    ];
    const graph = attachAcceptedRecipeAssumptions("mooyah", source);
    const result = portion(graph, menuId, prepId);
    assert.equal(result.fraction!.fraction, 1);
    assert.equal(graph[0].evidence!.baseMixOnly, true);
    assert.match(result.fraction!.assumption!, /base mix only/);
    const history = calculateRecipeCostHistory(
      menuId,
      graph,
      [
        {
          ingredient_id: "1052",
          month: "2026-10",
          store_id: "A",
          pack: "1 x 16 OZ",
          spend: "16",
          cases: "1",
        },
      ],
      true,
    );
    assert.equal(history.histories[0].summary.total, null);
    assert.equal(history.baseMixOnly, true);
    assert.equal(
      history.histories[0].summary.componentCosts[0].portionReview?.recipeId,
      menuId,
    );
    const changed = structuredClone(source);
    changed[1].components[0].quantity = "12";
    assert.equal(
      attachAcceptedRecipeAssumptions("mooyah", changed)[0].components[0]
        .evidence?.allocationFraction,
      undefined,
    );
  }
});

test("side policies and confirmed lettuce portions use the eligible purchase prices", () => {
  const chip = prep("2049", [
    ingredient("1093", "164", "oz"),
    ingredient("1104", "0.5", "oz"),
  ]);
  const lettuce = prep("2007", [ingredient("1062", "3", "ea")]);
  const graph = attachAcceptedRecipeAssumptions("mooyah", [
    parent("96", [child("2049", "14", "HOTEL PAN")]),
    parent("330", [child("2049", "1", "HOTEL PAN")]),
    parent("436", [child("2007", "1", "1/3 PAN")]),
    parent("1175", [child("2046", "7", "1/3 PAN")]),
    chip,
    lettuce,
    onion(),
  ]);
  const buys: MonthlyPurchase[] = [
    ...["1093", "1104", "1080", "1044"].map((ingredient_id) => ({
      ingredient_id,
      month: "2026-10",
      store_id: "A",
      pack: "1 x 16 OZ",
      spend: "16",
      cases: "1",
    })),
    {
      ingredient_id: "1011",
      month: "2026-10",
      store_id: "A",
      pack: "1 x 16 FL OZ",
      spend: "16",
      cases: "1",
    },
    {
      ingredient_id: "1062",
      month: "2026-10",
      store_id: "A",
      pack: "1 x 1 CT",
      spend: "6",
      cases: "1",
    },
  ];
  for (const [id, expected] of [
    ["96", (14 / 164) * 164.5],
    ["330", 164.5 / 164],
    ["436", 2],
    ["1175", (7 / 19) * 67.5],
  ] as const) {
    const summary = calculateRecipeCostHistory(id, graph, buys, true)
      .histories[0].summary;
    assert.ok(Math.abs(summary.total! - expected) < 1e-12, id);
    assert.equal(summary.componentCosts[0].cost, summary.total);
    if (id === "436") {
      assert.equal(summary.opsConfirmations.length, 1);
      assert.deepEqual(summary.assumptions, []);
      continue;
    }
    assert.deepEqual(summary.opsConfirmations, []);
    assert.ok(summary.assumptions.length > 0);
  }
});

test("confirmed sauce portions retain only compatible documented nominal yields", () => {
  const measured = { ...child("2048", "1", "oz"), portionConfirmed: true };
  const mustard = prep("2048", [
    ingredient("1074", "8", "fl oz"),
    ingredient("1078", "11", "oz"),
    ingredient("1104", "0.25", "oz"),
  ]);
  const sauce = parent("868", [measured]);
  function price(batch: HistoryRecipe, portion = measured, brand = "mooyah") {
    const graph = costGraphAt(
      brand,
      [{ ...sauce, components: [portion] }, batch],
      "2026-12-01",
    );
    return prepFraction(graph[0], graph[0].components[0], graph[1]);
  }
  const nominal = (8 * 2 * 14) / 28.349523125 + 11 + 0.25;
  assert.equal(price(mustard)?.fraction, 1 / nominal);
  assert.match(price(mustard)?.assumption ?? "", /estimated.*batch weight/i);
  assert.deepEqual(price({ ...mustard, batchYieldOz: 18 }), {
    fraction: 1 / 18,
    assumption: null,
  });
  assert.equal(price(mustard, { ...measured, unit: "fl oz" }), null);
  assert.equal(price(mustard, measured, "dunn"), null);
  assert.equal(
    price({ ...mustard, components: mustard.components.slice(0, 2) }),
    null,
  );
  assert.equal(
    price({
      ...mustard,
      components: mustard.components.map((line, i) =>
        i ? line : { ...line, quantity: "4", sourceQuantity: "8" },
      ),
    }),
    null,
  );
});

test("a dated Ranch conversion updates the Spicy Ranch yield and preserves the distinct burger and fries rules", () => {
  const rows = [
    parent("175", [child("2044", "1", "BOTTLE")]),
    parent("255", [child("2044", "1", "BOTTLE")]),
    ...graph1165(),
    parent("saved", [
      { ...child("2044", "3", "fl oz"), portionConfirmed: true },
    ]),
  ].map((row) => ({
    ...row,
    latestRevision: row.id,
    components: row.components.map((line) => ({
      ...line,
      sourceQuantity: line.quantity,
      sourceUnit: line.unit,
    })),
  }));
  const mapping = {
    prepId: "2045",
    unit: "fl oz" as const,
    quantity: 2,
    effectiveDate: "2026-12-02",
  };
  const before = costGraphAt("mooyah", rows, "2026-12-01", [], [mapping]);
  const after = costGraphAt("mooyah", rows, "2026-12-02", [], [mapping]);
  for (const graph of [before, after]) {
    const output = graph === before ? 16 : 24;
    assert.equal(
      graph.find((r) => r.id === "2044")!.workbookVolumeYield?.flOz,
      output,
    );
    for (const id of ["175", "255"])
      assert.equal(portion(graph, id, "2044").fraction?.fraction, 1 / output);
    assert.equal(portion(graph, "1165", "2044").fraction?.fraction, 1 / 16);
    assert.equal(
      Number(
        portion(graph, "1165", "2044").line.evidence?.estimatedServingAllocation
          ?.displayQuantity,
      ),
      output / 16,
    );
    const saved = portion(graph, "saved", "2044").fraction;
    assert.equal(saved?.fraction, 3 / output);
    assert.match(saved?.assumption ?? "", /Estimated Spicy Ranch yield/);
    const flags = collectRecipeFlags(
      "mooyah",
      "2026-12-02",
      rows,
      graph,
      { ingredients: [], preps: [] },
      [],
      [],
      null,
    );
    assert.equal(
      flags.some(
        (flag) => flag.kind === "prep_yield" && flag.recipeId === "2044",
      ),
      false,
      "adding measured volumes is not a new Ops measurement",
    );
  }
  const unmapped = costGraphAt(
    "mooyah",
    rows,
    "2026-12-02",
    [],
    [{ ...mapping, unit: "oz" }],
  );
  for (const id of ["saved", "175", "255", "1165"])
    assert.equal(portion(unmapped, id, "2044").fraction, null);
  const explicit = costGraphAt(
    "mooyah",
    rows.map((r) => (r.id === "2044" ? { ...r, batchYieldFlOz: 20 } : r)),
    "2026-12-02",
    [],
    [mapping],
  );
  assert.deepEqual(portion(explicit, "saved", "2044").fraction, {
    fraction: 3 / 20,
    assumption: null,
  });
  assert.equal(portion(explicit, "1165", "2044").fraction?.fraction, 1 / 16);
});
