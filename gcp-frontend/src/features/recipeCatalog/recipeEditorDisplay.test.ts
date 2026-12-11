import assert from "node:assert/strict";
import test from "node:test";

import {
  batchYieldField,
  batchYieldValues,
  describeChange,
  businessDate,
  editablePortionUnit,
  fluidOunces,
  formatQuantity,
  hasEnteredPortion,
  isBatchYieldOnlyChange,
  lineForChoice,
  measuredWeight,
  mergeReviewedLines,
  purchasePortion,
  workbookVolumeSuggestion,
} from "./recipeEditorDisplay";
import type {
  RecipeChange,
  RecipeDefinition,
  RecipeLine,
} from "./recipeEditorApi";
import { saveProductMeasurement } from "./recipeEditorApi";
import { ApiError } from "@/src/lib/api/client";

test("a prep yield defaults to the suggested or saved unit and supports weight or volume entry", () => {
  const prep = { id: "tea", name: "UNSWEET TEA", yieldUnit: "fl oz" as const };
  assert.deepEqual(batchYieldField(prep, null, batchYieldValues(null, "oz")), {
    unit: "fl oz",
    quantity: null,
  });
  const weight = { batchYieldOz: 24, batchYieldFlOz: null };
  assert.deepEqual(batchYieldValues(24, "oz"), weight);
  assert.deepEqual(batchYieldValues(1.5, "lb"), weight);
  assert.deepEqual(batchYieldField(prep, "lb", weight), {
    unit: "lb",
    quantity: 1.5,
  });
  assert.deepEqual(batchYieldField(prep, null, weight), {
    unit: "oz",
    quantity: 24,
  });
  const volume = { batchYieldOz: null, batchYieldFlOz: 128 };
  assert.deepEqual(batchYieldValues(128, "fl oz"), volume);
  assert.deepEqual(batchYieldField(prep, null, volume), {
    unit: "fl oz",
    quantity: 128,
  });
  assert.equal(batchYieldField(prep, "oz", volume).quantity, null);
});

test("adding a menu item starts with one each and keeps its recipe link", () => {
  assert.deepEqual(
    lineForChoice({
      id: "fries",
      name: "Personal Fries",
      type: "menu",
      portionUnit: "ea",
    }),
    {
      ingredientId: null,
      subRecipeId: "fries",
      sourceComponentId: null,
      quantity: 1,
      unit: "ea",
      targetName: "Personal Fries",
    },
  );
});

test("measurements require a positive measured weight and identify the purchase portion", () => {
  for (const input of ["", " ", "0", "-0.3", "3 oz", "Infinity", "1e999"]) {
    assert.equal(measuredWeight(input), null);
  }
  assert.equal(measuredWeight("0.00125"), 0.00125);
  assert.equal(measuredWeight("18.375"), 18.375);
  assert.equal(purchasePortion("fl_oz"), "1 US fl oz");
  assert.equal(purchasePortion("each"), "1 item (each)");
});

test("a product measurement posts the selected pair, date and previously observed weight", async (t) => {
  const body = {
    ingredientId: "ingredient-id",
    productId: "product-id",
    purchaseUnit: "fl_oz" as const,
    effectiveDate: "2026-11-01",
    weightOz: 1.2,
    expectedWeightOz: 1.15,
  };
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async (url: RequestInfo | URL, init?: RequestInit) => {
      assert.ok(init);
      assert.equal(url, "/api/recipe-catalog/mooyah/editor/measurements");
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "include");
      assert.equal(typeof init.body, "string");
      assert.deepEqual(JSON.parse(String(init.body)), body);
      return Response.json({ saved: true });
    },
  );
  assert.deepEqual(await saveProductMeasurement(body), { saved: true });
  fetchMock.mock.mockImplementation(() =>
    Promise.resolve(
      Response.json({ detail: "Measurement changed." }, { status: 409 }),
    ),
  );
  await assert.rejects(
    saveProductMeasurement(body),
    (error) => error instanceof ApiError && error.status === 409,
  );
});

const line: RecipeLine = {
  ingredientId: "garlic",
  subRecipeId: null,
  sourceComponentId: "row-1",
  quantity: 3,
  unit: "pump",
};
test("yield-only edits use measurement wording while new recipes and combined edits keep their start dates", () => {
  const prep: RecipeDefinition = {
    name: "Sauce",
    kind: "prep",
    batchYieldOz: 12,
    lines: [line],
  };
  const volume = { ...prep, batchYieldOz: null, batchYieldFlOz: 8 };
  assert.ok(isBatchYieldOnlyChange(prep, volume));
  assert.ok(isBatchYieldOnlyChange(prep, { ...prep, batchYieldOz: 14 }));
  assert.ok(
    isBatchYieldOnlyChange(volume, { ...volume, batchYieldFlOz: null }),
  );
  assert.equal(isBatchYieldOnlyChange(null, volume), false);
  assert.equal(
    isBatchYieldOnlyChange(prep, { ...prep, batchYieldFlOz: null }),
    false,
  );
  for (const combined of [
    { ...volume, name: "Hot sauce" },
    { ...volume, lines: [] },
    { ...volume, lines: [{ ...line, ingredientId: "pepper" }] },
    { ...volume, lines: [{ ...line, quantity: 2 }] },
    {
      ...volume,
      lines: [{ ...line, portionConfirmationRevision: "reviewed" }],
    },
  ]) {
    assert.equal(isBatchYieldOnlyChange(prep, combined), false);
  }
});

test("in-editor review updates the measured line while preserving unrelated draft edits", () => {
  const other = { ...line, sourceComponentId: null, ingredientId: "onion" };
  const before: RecipeDefinition = {
    name: "Burger",
    kind: "menu",
    batchYieldOz: null,
    lines: [line, other],
  };
  const confirmed = {
    ...other,
    quantity: 0.5,
    unit: "oz",
    portionConfirmationRevision: "saved",
  };
  const after = { ...before, lines: [line, confirmed] };
  const edited = { ...line, quantity: 4, key: 1, original: line };
  const draft = [edited, { ...other, key: 2, original: other }];
  assert.deepEqual(mergeReviewedLines(before, after, draft), [
    edited,
    { ...confirmed, key: 2, original: confirmed },
  ]);
  assert.equal(mergeReviewedLines(before, after, [edited]), null);
  assert.equal(
    mergeReviewedLines(before, after, [edited, { ...draft[1], quantity: 5 }]),
    null,
  );
  assert.equal(
    mergeReviewedLines(before, { ...after, name: "Renamed" }, draft),
    null,
  );
});

test("consecutive reviews reconcile saved manual lines while the draft has other edits", () => {
  const onion = { ...line, sourceComponentId: null, ingredientId: "onion" };
  const garlic = { ...line, sourceComponentId: null };
  const before: RecipeDefinition = {
    name: "Burger",
    kind: "menu",
    batchYieldOz: null,
    lines: [onion, garlic, line],
  };
  const first = structuredClone(before);
  first.lines[0].portionConfirmationRevision = "onion-reviewed";
  const originalDraft = before.lines.map((original, key) => ({
    ...original,
    original,
    key,
  }));
  originalDraft[2].quantity = 5;
  const firstDraft = mergeReviewedLines(before, first, originalDraft);
  assert.ok(firstDraft);
  const second = structuredClone(first);
  second.lines[1].portionConfirmationRevision = "garlic-reviewed";
  const secondDraft = mergeReviewedLines(first, second, firstDraft);
  assert.ok(secondDraft);
  assert.equal(secondDraft[0].portionConfirmationRevision, "onion-reviewed");
  assert.equal(secondDraft[1].portionConfirmationRevision, "garlic-reviewed");
  assert.equal(secondDraft[2].quantity, 5);
});

test("an imported line stays intact until an admin enters the actual weight", () => {
  assert.equal(editablePortionUnit("fl oz", null), null);
  assert.equal(editablePortionUnit("Ounces", null), "oz");
  assert.equal(editablePortionUnit("LBS.", null), "lb");
  assert.equal(hasEnteredPortion(line, null, line), true);
  assert.equal(hasEnteredPortion({ ...line, quantity: 2 }, null, line), false);
  assert.equal(
    hasEnteredPortion({ ...line, quantity: 0.25, unit: "lb" }, null, line),
    true,
  );
  const missing = { ...line, quantity: null, unit: null };
  assert.equal(hasEnteredPortion(missing, null, missing), true);
  assert.equal(
    hasEnteredPortion({ ...missing, sourceComponentId: null }, null),
    false,
  );
  assert.equal(
    hasEnteredPortion({ ...missing, quantity: 2, unit: "oz" }, null, missing),
    true,
  );
});

test("adding or swapping a bun starts at one each, other ingredients and preps start with an empty weight", () => {
  const bun = lineForChoice({
    id: "bun",
    name: "Brioche Bun",
    type: "ingredient",
    portionUnit: "ea",
  });
  assert.deepEqual(bun, {
    ingredientId: "bun",
    subRecipeId: null,
    quantity: 1,
    unit: "ea",
    sourceComponentId: null,
    targetName: "Brioche Bun",
  });
  assert.equal(hasEnteredPortion(bun, "ea"), true);
  assert.equal(hasEnteredPortion(bun, null), false);
  for (const type of ["ingredient", "prep"] as const) {
    const weighted = lineForChoice({ id: "other", name: "Other", type });
    assert.equal(weighted.quantity, null);
    assert.equal(weighted.unit, "oz");
    assert.equal(hasEnteredPortion(weighted, null), false);
  }
});

test("existing counts display as each and can be updated, including fractional portions", () => {
  for (const unit of ["ea", "EA", " Each ", "ct", "count", "piece", "pieces"]) {
    const original = { ...line, unit, quantity: 0.5 };
    assert.equal(editablePortionUnit(unit, "ea"), "ea");
    assert.equal(editablePortionUnit(unit, null), null);
    assert.equal(formatQuantity(original), "0.5 each");
    assert.equal(hasEnteredPortion(original, "ea", original), true);
    assert.equal(
      hasEnteredPortion(
        { ...original, quantity: 1.5, unit: "ea" },
        "ea",
        original,
      ),
      true,
    );
  }
  for (const quantity of [null, 0, -1, NaN, Infinity]) {
    assert.equal(
      hasEnteredPortion({ ...line, quantity, unit: "ea" }, "ea"),
      false,
    );
  }
});

test("historical bun weights can be preserved or explicitly replaced with a count", () => {
  for (const sourceComponentId of [null, "row-1"]) {
    const original = {
      ...line,
      sourceComponentId,
      ingredientId: "bun",
      quantity: 2,
      unit: "oz",
    };
    assert.equal(editablePortionUnit(original.unit, "ea"), null);
    assert.equal(formatQuantity(original), "2 oz");
    assert.equal(hasEnteredPortion(original, "ea", original), true);
    assert.equal(hasEnteredPortion(original, "ea"), false);
    assert.equal(
      hasEnteredPortion({ ...original, quantity: 3 }, "ea", original),
      false,
    );
    assert.equal(
      hasEnteredPortion({ ...original, unit: "lb" }, "ea", original),
      false,
    );
    assert.equal(
      hasEnteredPortion(
        { ...original, unit: "ea", quantity: 3 },
        "ea",
        original,
      ),
      true,
    );
  }
});

test("liquid ingredients and preps added or swapped into a recipe require a positive fl oz portion", () => {
  for (const type of ["ingredient", "prep"] as const) {
    const fresh = lineForChoice({
      id: "sauce",
      name: "Sauce",
      type,
      portionUnit: "fl oz",
    });
    assert.equal(fresh.quantity, null);
    assert.equal(fresh.unit, "fl oz");
    assert.equal(fresh.sourceComponentId, null);
    for (const quantity of [null, 0, -1, NaN, Infinity]) {
      assert.equal(hasEnteredPortion({ ...fresh, quantity }, "fl oz"), false);
    }
    assert.equal(
      hasEnteredPortion({ ...fresh, quantity: 0.25 }, "fl oz"),
      true,
    );
    for (const unit of ["ea", "oz", "lb", "pump"]) {
      assert.equal(
        hasEnteredPortion({ ...fresh, quantity: 2, unit }, "fl oz"),
        false,
      );
    }
  }
});

test("fixed fluid-ounce inputs normalize explicit volumes and never infer volume from a weight or count", () => {
  for (const unit of ["fl oz", "FL OZ", "fl. oz.", "US fluid ounces", "FO"]) {
    assert.equal(editablePortionUnit(unit, "fl oz"), "fl oz");
    assert.equal(fluidOunces({ unit, quantity: 1 }), 1);
  }
  assert.equal(fluidOunces({ unit: "ml", quantity: 29.5735295625 }), 1);
  assert.equal(fluidOunces({ unit: "gal", quantity: 0.25 }), 32);
  for (const unit of ["oz", "lb", "ea", "pump", "BOTTLE", null]) {
    assert.equal(editablePortionUnit(unit, "fl oz"), null);
    assert.equal(fluidOunces({ unit, quantity: 1 }), null);
  }
});

test("a workbook volume is an explicit draft choice for the matching legacy line, including on duplicate", () => {
  const saved = { ...line, quantity: 1, unit: "oz" };
  const workbook = {
    sourceComponentId: saved.sourceComponentId,
    quantity: 0.75,
    unit: "fl oz",
  };
  assert.equal(workbookVolumeSuggestion(saved, saved, workbook), 0.75);
  assert.deepEqual(
    { quantity: saved.quantity, unit: saved.unit },
    { quantity: 1, unit: "oz" },
  );
  assert.equal(hasEnteredPortion(saved, "fl oz", saved), true);
  assert.equal(
    hasEnteredPortion({ ...saved, quantity: 1.5 }, "fl oz", saved),
    false,
  );
  const applied = { ...saved, quantity: 0.75, unit: "fl oz" };
  assert.equal(hasEnteredPortion(applied, "fl oz", saved), true);
  assert.equal(workbookVolumeSuggestion(applied, saved, workbook), null);
  assert.equal(
    workbookVolumeSuggestion({ ...applied, quantity: null }, saved, workbook),
    null,
  );
  const previouslySavedVolume = { ...saved, quantity: 1.5, unit: "fl oz" };
  assert.equal(
    workbookVolumeSuggestion(
      previouslySavedVolume,
      previouslySavedVolume,
      workbook,
    ),
    null,
  );
  for (const noVolume of [
    undefined,
    { ...workbook, sourceComponentId: "other row" },
    { ...workbook, unit: "oz" },
    { ...workbook, quantity: 0 },
  ]) {
    assert.equal(workbookVolumeSuggestion(saved, saved, noVolume), null);
  }
});

test("history identifies changed portions, added and removed ingredients, including repeated items", () => {
  const before = {
    name: "Sauce",
    kind: "prep" as const,
    batchYieldOz: 12,
    lines: [
      line,
      { ...line, quantity: 4 },
      { ...line, ingredientId: "salt", quantity: 1, unit: "oz" },
    ],
  };
  const after = {
    ...before,
    batchYieldOz: 16,
    lines: [
      { ...line, quantity: 2, unit: "oz" },
      line,
      { ...line, ingredientId: "pepper", quantity: 1, unit: "oz" },
    ],
  };
  const change: RecipeChange = {
    definition: after,
    previousDefinition: before,
    actorEmail: "admin@example.invalid",
    recordedAt: "2026-11-23T12:00:00Z",
    effectiveDate: "2026-11-01",
  };
  assert.deepEqual(
    describeChange(
      change,
      new Map([
        ["garlic", "Garlic"],
        ["salt", "Salt"],
        ["pepper", "Pepper"],
      ]),
    ),
    [
      "Finished batch weight: 12 oz → 16 oz",
      "Garlic: 4 pump → 2 oz",
      "Added Pepper (1 oz)",
      "Removed Salt (1 oz)",
    ],
  );
});

test("the editor uses the MOOYAH business date at the Central day boundary", () => {
  assert.equal(businessDate(new Date("2026-11-24T05:59:59Z")), "2026-11-23");
  assert.equal(businessDate(new Date("2026-11-24T06:00:00Z")), "2026-11-24");
  assert.equal(businessDate(new Date("2026-07-24T04:59:59Z")), "2026-07-23");
});

test("history marks a newly confirmed portion even if its amount stayed the same", () => {
  const onion = {
    ...line,
    quantity: 1,
    unit: "oz",
    targetName: "Grilled onion",
  };
  const confirmed = {
    ...onion,
    portionConfirmationRevision: "review-revision",
  };
  const before = {
    name: "Burger",
    kind: "menu" as const,
    batchYieldOz: null,
    lines: [onion],
  };
  const after = { ...before, lines: [confirmed] };
  const change = {
    previousDefinition: before,
    definition: after,
    effectiveDate: "2026-11-24",
    recordedAt: "2026-11-24T12:00:00Z",
    actorEmail: "admin@example.invalid",
  };
  assert.deepEqual(describeChange(change, new Map()), [
    "Confirmed portion for Grilled onion (1 oz)",
  ]);
  assert.deepEqual(
    describeChange({ ...change, previousDefinition: after }, new Map()),
    ["Saved recipe definition"],
  );
});

test("recipe history identifies the purchased ingredient on a nested prep confirmation", () => {
  const prepLine = {
    ...line,
    ingredientId: null,
    subRecipeId: "prep",
    targetName: "Shake prep",
  };
  const previousDefinition = {
    name: "Big Moo Shake",
    kind: "menu" as const,
    batchYieldOz: null,
    lines: [prepLine],
  };
  const purchasePortion = {
    ingredientId: "mix",
    quantity: 8,
    unit: "fl oz" as const,
  };
  const change = {
    previousDefinition,
    definition: {
      ...previousDefinition,
      lines: [{ ...prepLine, purchasePortion }],
    },
    effectiveDate: "2026-11-30",
    recordedAt: "2026-11-30T12:00:00Z",
    actorEmail: "admin@example.invalid",
  };
  assert.deepEqual(
    describeChange(change, new Map([["mix", "Ice Cream Mix"]])),
    ["Confirmed 8 fl oz of Ice Cream Mix"],
  );
});
