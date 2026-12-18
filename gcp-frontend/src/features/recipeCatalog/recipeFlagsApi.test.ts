import test from "node:test";
import assert from "node:assert/strict";
import { recipeLineQuestions } from "./recipeLineFlags";
import {
  groupFlagSubjects,
  findReviewQuestion,
  flagMeasurementSavedMessage,
  flagQueueView,
  questionMatches,
  questionRows,
  questionsBySubject,
  portionEstimate,
  portionReviewQuestion,
  coversQuestion,
  nextScheduledMeasurement,
  queueAnswers,
} from "./recipeFlagSubjects";
import type { EditorState } from "./recipeEditorApi";
import {
  findRecipeFlag,
  ingredientMeasurementPrompt,
  flagsInScope,
  portionGroupScope,
  prepBatchExample,
  measuredDefinition,
  type RecipeFlag,
  type FlagAnswer,
  type RecipeFlagsResponse,
} from "./recipeFlagsApi";

const portion: RecipeFlag = {
  id: "portion-12",
  kind: "portion",
  status: "estimate",
  recipeId: "burger",
  recipeName: "A1 Cheeseburger",
  componentId: "line-42",
  position: 2,
  targetName: "GRILLED ONION",
  workbookAmount: "2 1/6 PAN",
  currentAmount: "2 oz",
  estimate: "1 oz",
  question: "How much grilled onion goes on one burger?",
  relatedRecipes: [],
  ingredientId: null,
  subRecipeId: "onions",
  allowedUnits: ["oz", "lb"],
  expectedRevision: "r16",
  productId: null,
  productName: null,
  purchaseUnit: null,
  recipeSource: {
    id: "burger",
    kind: "menu",
    name: "A1 Cheeseburger",
    sourceId: "1",
    workbookName: null,
    workbookId: null,
    workbookSourceId: null,
  },
  targetSource: {
    id: "onions",
    kind: "prep",
    name: "GRILLED ONION",
    sourceId: "2",
    workbookName: null,
    workbookId: null,
    workbookSourceId: null,
  },
  workbookLine: null,
  prepInputs: [],
  workbookYield: null,
  estimateBasis: null,
};
const state: EditorState = {
  recipeId: "burger",
  revision: "r16",
  history: [],
  impact: [],
  definition: {
    name: "A1 Cheeseburger",
    kind: "menu",
    batchYieldOz: null,
    lines: [
      {
        sourceComponentId: "line-1",
        ingredientId: "bun",
        subRecipeId: null,
        unit: "ea",
        quantity: 1,
      },
      {
        sourceComponentId: "line-42",
        ingredientId: null,
        subRecipeId: "onions",
        quantity: 2,
        unit: "oz",
      },
    ],
  },
};
const yieldFlag: RecipeFlag = {
  ...portion,
  id: "yield-7",
  recipeId: "onions",
  recipeName: "GRILLED ONION",
  kind: "prep_yield",
  componentId: null,
  position: null,
  workbookAmount: null,
  relatedRecipes: [{ id: "burger", name: "A1 Cheeseburger" }],
  allowedUnits: ["lb", "oz", "fl oz"],
};

const queue: RecipeFlagsResponse = {
  brandKey: "mooyah",
  asOf: "2026-10-01",
  canReview: true,
  flags: [portion, yieldFlag],
  servingGroups: [],
};

test("a save temporarily removes only committed members and keeps unsaved portions visible", () => {
  const sibling = { ...portion, id: "second", recipeId: "combo" };
  const data = {
    ...queue,
    flags: [portion, sibling, yieldFlag],
    servingGroups: [
      {
        id: "shared",
        expectedRevision: "r1",
        memberIds: [portion.id, sibling.id],
        needsYieldFor: [],
      },
    ],
  };
  const pending = flagQueueView({ key: "a", data }, null, data.asOf, "b", [
    portion.id,
  ]);
  assert.equal(pending.pending, true);
  assert.equal(pending.locked, true);
  assert.deepEqual(pending.current?.flags, [sibling, yieldFlag]);
  assert.deepEqual(
    questionRows(
      groupFlagSubjects(pending.current!.flags, data.servingGroups),
    ).map((row) => row.flagId),
    [sibling.id, yieldFlag.id],
  );
  assert.equal(data.flags.length, 3);
});

test("server response always wins, including a still unresolved flag or a failed reload", () => {
  const view = (error?: string) =>
    flagQueueView({ key: "b", data: queue, error }, null, queue.asOf, "b", [
      portion.id,
    ]);
  assert.equal(view().current, queue);
  assert.equal(view().locked, false);
  assert.equal(view("Offline").current, queue);
  assert.equal(view("Offline").locked, true);
  const restored = flagQueueView(
    { key: "b", data: queue, error: "Offline" },
    null,
    queue.asOf,
    "c",
    [],
  );
  assert.equal(restored.current, queue);
  assert.equal(restored.error, undefined);
  assert.equal(restored.locked, true);
});

test("iTrade revisions keep a visible draft frozen until the reviewer chooses the latest queue", () => {
  const draft = { key: "a", data: queue };
  const updated = { key: "b", data: { ...queue, flags: [yieldFlag] } };
  const pending = flagQueueView(draft, draft, queue.asOf, "b", []);
  const held = flagQueueView(updated, draft, queue.asOf, "b", []);
  for (const state of [pending, held]) {
    assert.equal(state.current, draft.data);
    assert.equal(state.panelKey, "a");
    assert.equal(state.locked, true);
  }
  assert.equal(held.changed, true);
  const released = flagQueueView(updated, null, queue.asOf, "b", []);
  assert.equal(released.current, updated.data);
  assert.equal(released.locked, false);
  assert.equal(released.panelKey, "b");
});

test("a draft never survives a different date, a revoked role, or denied access", () => {
  const draft = { key: "a", data: queue };
  const viewer = { ...queue, canReview: false };
  assert.equal(
    flagQueueView(draft, draft, "2026-10-02", "b", []).current,
    null,
  );
  const downgraded = flagQueueView(
    { key: "b", data: viewer },
    draft,
    queue.asOf,
    "b",
    [],
  );
  assert.equal(downgraded.current, viewer);
  assert.equal(downgraded.changed, false);
  const denied = flagQueueView(
    { key: "b", data: null, error: "Forbidden" },
    draft,
    queue.asOf,
    "b",
    [],
  );
  assert.equal(denied.current, null);
  assert.equal(denied.locked, true);
});
test("a flagged line links only to its portion and its own shared prep yield", () => {
  const sauceYield = { ...yieldFlag, id: "sauce-yield", recipeId: "sauce" };
  const flags = [sauceYield, portion, yieldFlag];
  assert.deepEqual(
    flagsInScope(flags, "burger", "line-42", "onions").map((f) => f.id),
    ["portion-12", "yield-7"],
  );
  assert.deepEqual(
    flagsInScope([sauceYield, yieldFlag], "burger", "line-42", "onions").map(
      (f) => f.id,
    ),
    ["yield-7"],
  );
  assert.deepEqual(flagsInScope(flags, "burger"), flags);
  assert.deepEqual(flagsInScope(flags, "other"), []);
});
test("changing one measured portion preserves sibling lines and shared prep definitions", () => {
  const next = measuredDefinition(portion, state, 1, "oz");
  assert.equal(next.lines[1].quantity, 1);
  assert.equal(next.lines[0], state.definition?.lines[0]);
  assert.equal(state.definition?.lines[1].quantity, 2);
});

test("a purchase-unit measurement leaves the parent prep reference and its workbook portion intact", () => {
  const nested: RecipeFlag = {
    ...portion,
    allowedUnits: ["fl oz"],
    purchasePortion: {
      ingredientId: "ingredient-in-prep",
      ingredientName: "Ingredient in prep",
      unit: "fl oz",
      workbookAmount: "10 oz",
    },
  };
  assert.equal(measuredDefinition(nested, state, 8, "fl oz"), state.definition);
  assert.deepEqual(
    flagsInScope(
      [nested],
      "burger",
      undefined,
      undefined,
      "ingredient-in-prep",
    ),
    [nested],
  );
  assert.deepEqual(
    flagsInScope(
      [nested],
      "burger",
      undefined,
      undefined,
      "different-ingredient",
    ),
    [],
  );
  assert.throws(
    () => measuredDefinition(nested, state, 8, "oz"),
    /listed units/,
  );
  assert.throws(
    () =>
      measuredDefinition(
        { ...nested, subRecipeId: "other-prep" },
        state,
        8,
        "fl oz",
      ),
    /changed/,
  );
  assert.throws(
    () =>
      measuredDefinition(
        { ...nested, expectedRevision: "old" },
        state,
        8,
        "fl oz",
      ),
    /changed/,
  );
});
test("stale revision, replaced component, unexpected target and invalid units cannot be submitted", () => {
  for (const flag of [
    { ...portion, expectedRevision: "stale" },
    { ...portion, componentId: "gone" },
    { ...portion, subRecipeId: "sauce" },
    { ...portion, position: 7 },
  ])
    assert.throws(() => measuredDefinition(flag, state, 1, "oz"), /changed/);
  assert.throws(() => measuredDefinition(portion, state, -1, "oz"), /positive/);
  assert.throws(
    () => measuredDefinition(portion, state, 1, "ea"),
    /listed units/,
  );
});
test("whole-batch yield uses the selected dimension and leaves the recipe lines in place", () => {
  const prepState: EditorState = {
    ...state,
    recipeId: "onions",
    definition: {
      kind: "prep",
      name: "GRILLED ONION",
      batchYieldOz: 2,
      lines: [],
    },
  };
  assert.deepEqual(measuredDefinition(yieldFlag, prepState, 3, "lb"), {
    ...prepState.definition,
    batchYieldOz: 48,
    batchYieldFlOz: null,
  });
  assert.deepEqual(measuredDefinition(yieldFlag, prepState, 16, "fl oz"), {
    ...prepState.definition,
    batchYieldOz: null,
    batchYieldFlOz: 16,
  });
});

test("old recipe-line links and selected ingredient scopes find the same shared measurement", () => {
  const member = (recipeId: string, component: string) => ({
    flagId: `portion:${recipeId}:${component}`,
    recipeId,
    recipeName: recipeId,
    sourceQuantity: 0.25,
    workbookAmount: "0.25 ea",
  });
  const group: RecipeFlag = {
    ...portion,
    id: "shared-avocado",
    ingredientId: "avocado",
    purchasePortion: {
      ingredientId: "avocado",
      ingredientName: "Avocado",
      workbookAmount: null,
      unit: "oz",
    },
    portionGroup: {
      sourceUnit: "ea",
      members: [
        member("burger", "one"),
        member("combo", "two"),
        member("combo", "three"),
      ],
    },
  };
  assert.equal(findRecipeFlag([group], "portion:combo:two"), group);
  assert.equal(findRecipeFlag([group], group.id), group);
  assert.equal(findRecipeFlag([group], "portion:combo:other"), undefined);
  assert.deepEqual(flagsInScope([group], "combo", "two"), [group]);
  assert.deepEqual(
    flagsInScope([group], "combo", undefined, undefined, "avocado"),
    [group],
  );
  assert.deepEqual(flagsInScope([group], "burger", "two"), []);
  assert.deepEqual(
    flagsInScope([group], "combo", undefined, undefined, "onions"),
    [],
  );
  assert.equal(portionGroupScope(group.portionGroup!), "2 recipes");
});

test("a shared batch is found from either old flag or either parent recipe's prep link", () => {
  const sauce = {
    ...portion,
    id: "prep_batch:campfire",
    recipeId: "sauce",
    subRecipeId: "campfire",
    portionGroup: {
      sourceUnit: "Batch",
      members: [
        {
          flagId: "portion:sauce:first",
          recipeId: "sauce",
          recipeName: "Campfire Sauce",
          sourceQuantity: 2,
          workbookAmount: "2 Batch",
        },
        {
          flagId: "portion:burger:second",
          recipeId: "burger",
          recipeName: "Bacon Cheeseburger",
          sourceQuantity: 1,
          workbookAmount: "1 Batch",
        },
      ],
    },
  } satisfies RecipeFlag;
  const [sauceRow] = recipeLineQuestions(
    { flags: [sauce], servingGroups: [] },
    { recipeId: "sauce", componentId: "first", subRecipeId: "campfire" },
  );
  assert.equal(sauceRow.scope.flagId, "portion:sauce:first");
  assert.equal(prepBatchExample(sauce, sauceRow.scope)?.sourceQuantity, 2);
  assert.match(
    portionReviewQuestion(sauce, "fl oz", undefined, sauceRow.scope),
    /one Campfire Sauce/,
  );
  for (const { recipeId, flagId } of sauce.portionGroup.members) {
    assert.equal(findRecipeFlag([sauce], flagId), sauce);
    assert.deepEqual(flagsInScope([sauce], recipeId, undefined, "campfire"), [
      sauce,
    ]);
    assert.deepEqual(flagsInScope([sauce], recipeId, undefined, "bbq"), []);
  }
  assert.deepEqual(flagsInScope([sauce], "burger", "first", "campfire"), []);
  assert.deepEqual(flagsInScope([sauce], "burger", "second", "campfire"), [
    sauce,
  ]);
  assert.deepEqual(
    flagsInScope([sauce], "burger", undefined, undefined, "campfire"),
    [],
  );
});

test("a nested recipe link opens the shared question with the ingredient quantity from that prep", () => {
  const direct = {
    recipeId: "direct",
    recipeName: "Other shake",
    flagId: "portion:direct:mix",
    sourceQuantity: 5,
    workbookAmount: "5 oz",
  };
  const nested = {
    recipeId: "big",
    recipeName: "Big Moo Shake",
    flagId: "portion:big:base",
    sourceQuantity: 10,
    workbookAmount: "1 20 OZ SHAKE",
    viaPrep: { id: "prep", name: "BIG MOO SHAKE", workbookAmount: "10 oz" },
  };
  const flag: RecipeFlag = {
    ...portion,
    id: "portion_group:mix:oz:fl oz",
    purchasePortion: {
      ingredientId: "mix",
      ingredientName: "Vanilla Mix",
      unit: "fl oz",
      workbookAmount: null,
    },
    portionGroup: { sourceUnit: "oz", members: [direct, nested] },
  };
  assert.deepEqual(flagsInScope([flag], "big", "base", "prep"), [flag]);
  assert.deepEqual(flagsInScope([flag], "big", undefined, "prep"), [flag]);
  assert.deepEqual(flagsInScope([flag], "big", undefined, "other-prep"), []);
  assert.deepEqual(flagsInScope([flag], "direct", undefined, "prep"), []);
  assert.equal(findRecipeFlag([flag], nested.flagId), flag);
  for (const scope of [
    { flagId: nested.flagId },
    { recipeId: "big", componentId: "base" },
    { recipeId: "big", subRecipeId: "prep" },
  ]) {
    assert.deepEqual(ingredientMeasurementPrompt(flag, scope), {
      question: "How many fl oz does 10 oz of Vanilla Mix measure?",
      sourceQuantity: 10,
      saved: undefined,
    });
  }
  assert.equal(ingredientMeasurementPrompt(flag)?.sourceQuantity, 5);
});

test("one item groups by entity identity and keeps the larger side and independent readings separate", () => {
  const combo = {
    ...portion,
    id: "combo",
    recipeId: "combo",
    recipeName: "Burger Combo",
  };
  const side = { ...portion, id: "side", recipeId: "side", estimate: "7 oz" };
  const otherIngredient: RecipeFlag = {
    ...portion,
    id: "ingredient",
    targetSource: { ...portion.targetSource, kind: "ingredient" },
    status: "missing",
  };
  const nested: RecipeFlag = {
    ...otherIngredient,
    id: "nested",
    targetSource: { ...portion.targetSource, id: "different-prep" },
    purchasePortion: {
      ingredientId: otherIngredient.targetSource.id,
      ingredientName: otherIngredient.targetName,
      unit: "fl oz",
      workbookAmount: "10 oz",
    },
  };
  const group = {
    id: "g",
    memberIds: [portion.id, combo.id],
    needsYieldFor: [],
    expectedRevision: "revision",
  };
  const subjects = groupFlagSubjects(
    [portion, combo, side, otherIngredient, nested],
    [group],
  );
  assert.equal(subjects.length, 2);
  assert.equal(subjects[0].id, "ingredient:onions");
  assert.equal(subjects[0].questions.length, 2);
  const onions = subjects[1];
  assert.equal(onions.id, "prep:onions");
  assert.deepEqual(
    onions.questions.map((q) => q.id),
    [group.id, side.id],
  );
  const rows = questionRows([onions]);
  assert.deepEqual(
    rows.map((r) => [r.subjectId, r.flagId]),
    [
      ["prep:onions", group.id],
      ["prep:onions", side.id],
    ],
  );
  assert.deepEqual(
    rows
      .filter((r) => questionMatches(r, "burger combo", "all"))
      .map((r) => r.flagId),
    [group.id],
  );
  assert.ok(
    rows.every((r) => !questionMatches(r, "burger combo", "prep_yield")),
  );
  // Both entry points open the complete shared review; the larger side stays separate.
  const all = [portion, combo, side];
  const scoped = flagsInScope(all, combo.recipeId, combo.componentId!);
  const scopedSubjects = groupFlagSubjects(all, [group], scoped);
  for (const [index, visible] of [
    [subjects, all],
    [scopedSubjects, scoped],
  ] as const) {
    for (const id of [combo.id, group.id]) {
      const { question } = findReviewQuestion(index, visible, id);
      assert.equal(question?.type, "shared");
      assert.deepEqual(
        question.members.map((member) => member.id),
        [portion.id, combo.id],
      );
    }
  }
  assert.equal(questionRows(scopedSubjects).length, 1);
  assert.equal(
    findReviewQuestion(subjects, all, side.id).question?.type,
    "individual",
  );
  assert.equal(
    findReviewQuestion(scopedSubjects, scoped, side.id).question,
    undefined,
  );
  assert.deepEqual(groupFlagSubjects([combo], [group])[0].questions, [
    { type: "individual", id: "combo", flag: combo },
  ]);
  assert.deepEqual(portionEstimate(portion), { amount: "1", unit: "oz" });
  assert.equal(portionEstimate({ ...portion, estimate: "1 full prep" }), null);
});

test("one prep heading keeps each use and its workbook quantity distinguishable", () => {
  const bottle = (recipeName: string, quantity: string): RecipeFlag => ({
    ...portion,
    id: recipeName,
    recipeId: recipeName,
    recipeName,
    workbookLine: {
      quantity,
      unit: "BOTTLE",
      file: null,
      sheet: null,
      row: null,
      cells: null,
    },
  });
  const items = [
    bottle("Burger", "1"),
    bottle("Burger Combo", "1"),
    bottle("Spicy Ranch", "1"),
    bottle("Loaded Fries", "0.0625"),
  ];
  const shared = {
    id: "burger-portions",
    memberIds: ["Burger", "Burger Combo"],
    needsYieldFor: [],
    expectedRevision: "r1",
  };
  const groups = questionsBySubject(
    questionRows(groupFlagSubjects(items, [shared])),
  );
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].map(({ flagId, label, description }) => [
      flagId,
      label,
      description,
    ]),
    [
      ["burger-portions", "2 recipes", "Recipe portion · 1 × BOTTLE"],
      ["Spicy Ranch", "Spicy Ranch", "Recipe portion · 1 × BOTTLE"],
      ["Loaded Fries", "Loaded Fries", "Recipe portion · 0.0625 × BOTTLE"],
    ],
  );
  items[1] = bottle("Burger Combo", "2");
  assert.equal(
    questionRows(groupFlagSubjects(items, [shared]))[0].description,
    "Recipe portion · BOTTLE",
  );
});

test("a link to a serving line with a separate workbook-unit review opens the serving question", () => {
  const shared = {
    ...portion,
    id: "unit",
    portionGroup: {
      mode: "workbook_unit" as const,
      sourceUnit: "oz" as const,
      members: [
        {
          flagId: portion.id,
          recipeId: portion.recipeId,
          recipeName: portion.recipeName,
          workbookAmount: "1 oz",
          sourceQuantity: 1,
        },
      ],
    },
  };
  assert.equal(findRecipeFlag([shared, portion], portion.id), portion);
  assert.equal(findRecipeFlag([shared, portion], "unit"), shared);
});

test("answer history keeps the most recent effective measurement and earliest scheduled replacement", () => {
  const supplierFlag: RecipeFlag = {
    ...portion,
    id: "product_measurement:tea:sku:each",
    kind: "product_measurement",
  };
  const answer = (date: string, id: string): FlagAnswer => ({
    id,
    questionId: supplierFlag.id,
    name: "Onion",
    category: "weight",
    answer: "2 oz",
    effectiveDate: date,
    recipeId: portion.recipeId,
    ingredientId: null,
    componentId: null,
    memberIds: [],
  });
  const history = [
    answer("2027-02-01", "latest"),
    answer("2027-01-01", "next"),
    answer("2026-12-01", "active"),
    answer("2026-11-01", "old"),
  ];
  const queue = queueAnswers(history, "2026-12-01");
  assert.deepEqual(
    queue.scheduled.map((a) => a.id),
    ["next"],
  );
  assert.deepEqual(
    queue.answered.map((a) => a.id),
    ["active"],
  );
  assert.equal(coversQuestion(history[0], supplierFlag), true);
  assert.equal(coversQuestion(history[0], yieldFlag), false);
});

test("a future workbook answer is recorded without hiding open questions for other recipe definitions", () => {
  const flag: RecipeFlag = {
    ...portion,
    id: "portion:burger:line-42",
    recipeSource: { ...portion.recipeSource, workbookId: portion.recipeId },
    workbookLine: {
      file: null,
      sheet: null,
      row: null,
      quantity: "2",
      unit: "1/6 PAN",
      cells: [],
    },
  };
  const answer: FlagAnswer = {
    id: "portion:changed-formula",
    category: "portion",
    questionId: flag.id,
    name: "Onion",
    answer: "2 oz",
    effectiveDate: "2026-12-01",
    recipeId: flag.recipeId,
    ingredientId: null,
    componentId: flag.componentId,
    memberIds: [],
  };
  assert.equal(
    flagMeasurementSavedMessage(flag, "2026-12-02", "2025-01-01"),
    "Measurement saved for matching workbook entries.",
  );
  for (const questionId of [
    flag.id,
    "prep_batch:onions",
    "workbook_unit:cheese:ea:oz",
    "portion_group:ice:oz:fl oz",
  ]) {
    const recorded = { ...answer, questionId };
    assert.deepEqual(queueAnswers([recorded], "2025-01-01"), {
      answered: [recorded],
      scheduled: [],
    });
    assert.equal(coversQuestion(recorded, { ...flag, id: questionId }), false);
  }
});

test("saving a yield from inside a recipe reports its historical scope while dated product measurements keep their start date", () => {
  const supplier: RecipeFlag = { ...portion, kind: "product_measurement" };
  const today = "2026-12-01";
  for (const date of ["2026-11-01", "2026-12-02"]) {
    assert.equal(
      flagMeasurementSavedMessage(yieldFlag, date, today),
      "Batch yield saved. This yield applies to every date that uses the same batch recipe.",
    );
  }
  assert.equal(
    flagMeasurementSavedMessage(supplier, "2026-12-02", today),
    "Measurement scheduled for Dec 2, 2026",
  );
  assert.equal(
    flagMeasurementSavedMessage(supplier, "2026-11-01", today),
    "Measurement saved · Effective Nov 1, 2026",
  );
});

test("saved yields are recorded for their batch recipes even when viewing an earlier date", () => {
  const yieldAnswer: FlagAnswer = {
    id: "yield:b1",
    category: "yield",
    questionId: yieldFlag.id,
    name: "Diced onion",
    answer: "28 oz per batch",
    effectiveDate: "2026-11-02",
    recipeId: yieldFlag.recipeId,
    ingredientId: null,
    componentId: null,
    memberIds: [],
  };
  const earlierBatch = {
    ...yieldAnswer,
    id: "yield:b0",
    answer: "14 oz per batch",
    effectiveDate: "2026-09-15",
  };
  const queue = queueAnswers([yieldAnswer, earlierBatch], "2026-09-01");
  assert.deepEqual(queue.scheduled, []);
  assert.deepEqual(queue.answered, [yieldAnswer, earlierBatch]);
  const workbookAnswer: FlagAnswer = {
    ...yieldAnswer,
    questionId: "portion_group:onions:batch:oz",
    category: "portion",
    memberIds: ["portion:burger:onions"],
  };
  const ids = new Set([yieldAnswer.questionId, ...workbookAnswer.memberIds]);
  const reviewed = [yieldAnswer, earlierBatch, workbookAnswer];
  assert.equal(
    nextScheduledMeasurement(reviewed, "2026-09-01", ids),
    undefined,
  );
  const product: FlagAnswer = {
    ...yieldAnswer,
    questionId: "product_measurement:onions:sku:each",
    category: "weight",
    effectiveDate: "2026-12-01",
  };
  ids.add(product.questionId);
  assert.equal(
    nextScheduledMeasurement([...reviewed, product], "2026-09-01", ids),
    product,
  );
});

test("recipe row resolves the precise server-approved topping group without including a side that shares its workbook unit", () => {
  const topping = {
    ...portion,
    id: "portion:burger:topping",
    componentId: "topping",
    workbookAmount: "1 BOTTLE",
  };
  const combo = {
    ...topping,
    id: "portion:combo:combo-line",
    recipeId: "combo",
    componentId: "combo-line",
  };
  const side = {
    ...topping,
    id: "portion:side:side-line",
    recipeId: "side",
    componentId: "side-line",
  };
  const flags = [topping, side, combo];
  const data = {
    flags,
    servingGroups: [
      {
        id: "serving:topping",
        memberIds: [topping.id, combo.id],
        expectedRevision: "r2",
        needsYieldFor: [],
      },
    ],
  };
  const [match] = recipeLineQuestions(data, {
    recipeId: "combo",
    componentId: "combo-line",
    subRecipeId: "onions",
  });
  assert.equal(match.flag.id, combo.id);
  assert.equal(match.question.id, "serving:topping");
  assert.deepEqual(
    match.question.type === "shared" && match.question.group.memberIds,
    [topping.id, combo.id],
  );
  assert.deepEqual(
    recipeLineQuestions(data, {
      recipeId: "side",
      componentId: "side-line",
      subRecipeId: "onions",
    }).map((q) => q.question.id),
    [side.id],
  );
  assert.deepEqual(
    recipeLineQuestions(data, {
      recipeId: "burger",
      componentId: "different",
      subRecipeId: "onions",
    }),
    [],
  );
});

test("a line can have its own portion, its prep yield and ingredient flags from within the prep", () => {
  const nested = {
    ...portion,
    id: "portion:onions:salt-line",
    recipeId: "onions",
    componentId: "salt-line",
    ingredientId: "salt",
    subRecipeId: null,
  };
  const deeper = {
    ...nested,
    id: "weight-5",
    kind: "product_measurement" as const,
    recipeId: "sub-prep",
    componentId: "nested-line",
  };
  const otherYield = { ...yieldFlag, id: "yield-other", recipeId: "sauce" };
  const roastYield = {
    ...yieldFlag,
    id: "prep_yield:roast",
    recipeId: "roast",
    relatedRecipes: [{ id: "deepest-prep", name: "Deepest prep" }],
  };
  const data = {
    flags: [nested, portion, yieldFlag, otherYield, deeper, roastYield],
    servingGroups: [],
  };
  const matches = recipeLineQuestions(data, {
    recipeId: "burger",
    componentId: "line-42",
    subRecipeId: "onions",
    reviews: [
      { recipeId: "sub-prep", componentId: "nested-line", flagId: deeper.id },
      {
        recipeId: "deepest-prep",
        componentId: "roast-line",
        flagId: roastYield.id,
      },
    ],
  });
  assert.deepEqual(
    matches.map((q) => q.question.id),
    [deeper.id, roastYield.id, portion.id, nested.id, yieldFlag.id],
  );
  assert.deepEqual(
    recipeLineQuestions(
      { flags: [yieldFlag], servingGroups: [] },
      { recipeId: "whole-prep-user", subRecipeId: "onions" },
    ),
    [],
  );
  assert.deepEqual(
    recipeLineQuestions(data, {
      recipeId: "onions",
      yieldRecipeId: "onions",
    }).map((q) => q.question.id),
    [yieldFlag.id],
  );
  assert.deepEqual(
    recipeLineQuestions(data, {
      recipeId: "burger",
      componentId: "no-price",
      ingredientId: "no-price-ingredient",
    }),
    [],
  );
});
test("a shared supplier measurement is limited to the same ingredient and recipes that actually need it", () => {
  const item = {
    ...portion,
    kind: "product_measurement" as const,
    ingredientId: "sauce",
    subRecipeId: null,
    relatedRecipes: [{ id: "other", name: "Other" }],
  };
  const data = { flags: [item], servingGroups: [] };
  const row = {
    recipeId: "other",
    componentId: "specific",
    ingredientId: "sauce",
  };
  assert.equal(recipeLineQuestions(data, row)[0]?.question.id, item.id);
  assert.deepEqual(
    recipeLineQuestions(data, { ...row, ingredientId: "bun" }),
    [],
  );
  assert.deepEqual(
    recipeLineQuestions(data, { ...row, recipeId: "unrelated" }),
    [],
  );
});
