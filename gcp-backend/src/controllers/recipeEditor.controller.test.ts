import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { Request, Response } from "express";

const load = createRequire(__filename);
function stub(path: string, exports: object) {
  const key = load.resolve(path);
  load.cache[key] = {
    id: key,
    filename: key,
    loaded: true,
    exports,
  } as NodeModule;
}
let assigned = false;
let accessProfile = "standard";
let actor: number | null = 17;
let called: Record<string, unknown>[] = [];
const recipeId = "00000000-0000-4000-8000-000000000001";
const reqId = "00000000-0000-4000-8000-000000000002";
stub("../services/auth/authorization.service", {
  requireRequestAuthContext: async (_req: Request, res: Response) => {
    if (actor === null) {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
    return {
      user: { id: actor },
      accessProfile,
      role: "admin",
      hasBrandAccess: () => true,
      hasCapability: () => true,
    };
  },
});
stub("../repositories/recipeCatalogAccess.repo", {
  getUserRecipeCatalogBrands: async () => ["mooyah"],
  isRecipePlatformAdmin: async () => assigned,
});
const versions = load("../services/recipeCatalog/recipeVersions");
stub("../services/recipeCatalog/ingredientMeasurements", {
  saveIngredientMeasurement: async (
    brandKey: string,
    input: object,
    expectedWeightOz: number | null,
    actorId: number,
  ) => {
    called.push({ brandKey, ...input, expectedWeightOz, actorId });
    return { saved: true };
  },
});
stub("../services/recipeCatalog/recipeVersions", {
  ...versions,
  saveRecipeVersion: async (input: Record<string, unknown>) => {
    called.push(input);
    if (input.expectedRevision === "stale")
      throw new versions.RecipeVersionError(409, "Reload this recipe.");
    return { recipeId, revision: reqId };
  },
});
stub("../repositories/recipeFlags.repo", {
  saveRecipeServingGroup: async (input: object, actorId: number) => {
    called.push({ ...input, actorId });
    return { saved: true };
  },
  saveRecipePortionGroup: async (
    flagId: string,
    effectiveDate: string,
    expectedRevision: string,
    quantity: number,
    actorId: number,
    unit?: string,
    workbookReview?: string,
  ) => {
    called.push({
      ...(workbookReview && { workbookReview }),
      flagId,
      effectiveDate,
      expectedRevision,
      quantity,
      actorId,
      unit,
    });
    return { saved: true };
  },
});
const ctrl: typeof import("./recipeEditor.controller") = load(
  "./recipeEditor.controller",
);
const valid = {
  effectiveDate: "2026-11-24",
  requestId: reqId,
  expectedRevision: null,
  acknowledgedImpactIds: [],
  definition: {
    name: "Burger",
    kind: "menu",
    batchYieldOz: null,
    lines: [{ ingredientId: recipeId, quantity: 2, unit: "oz" }],
  },
};
async function invoke(
  fn: typeof ctrl.saveRecipe,
  body: unknown = valid,
  brandKey = "mooyah",
  existing = false,
) {
  let status = 200;
  const req = {
    params: { brandKey, ...(existing ? { recipeId } : {}) },
    body,
    query: { effectiveDate: "2026-11-24" },
  } as unknown as Request;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  await fn(req, res);
  return status;
}
test.beforeEach(() => {
  assigned = false;
  accessProfile = "standard";
  actor = 17;
  called = [];
});
test("every editor endpoint, including preview and history, requires a platform assignment and MOOYAH", async () => {
  for (const fn of Object.values(ctrl)) {
    assert.equal(await invoke(fn), 403);
    assigned = true;
    accessProfile = "dbac_reporting";
    assert.equal(await invoke(fn), 403);
    accessProfile = "standard";
    assert.equal(await invoke(fn, valid, "dunn_brothers"), 403);
    assigned = false;
  }
  actor = null;
  assert.equal(await invoke(ctrl.saveRecipe), 401);
  assert.equal(called.length, 0);
});
test("save binds the signed-in platform admin and rejects client-supplied roles and actor IDs", async () => {
  assigned = true;
  for (const extra of [
    { actorId: 9 },
    { brandKey: "dunn_brothers" },
    { role: "admin" },
    { requestId: "bad" },
    { effectiveDate: "2026-02-30" },
  ])
    assert.equal(await invoke(ctrl.saveRecipe, { ...valid, ...extra }), 400);
  assert.equal(called.length, 0);
  assert.equal(await invoke(ctrl.saveRecipe), 200);
  assert.equal(called[0].actorId, 17);
  assert.equal(called[0].requestId, reqId);
  assert.equal(
    await invoke(
      ctrl.saveRecipe,
      { ...valid, expectedRevision: "stale" },
      "mooyah",
      true,
    ),
    409,
  );
});
test("a measured weight must use the signed-in actor, a supported unit, a date, and a positive number", async () => {
  assigned = true;
  const measurement = {
    ingredientId: recipeId,
    productId: reqId,
    purchaseUnit: "fl_oz",
    weightOz: 0.94,
    effectiveDate: "2026-11-24",
    expectedWeightOz: null,
  };
  for (const extra of [
    { actorId: 2 },
    { purchaseUnit: "oz" },
    { weightOz: 0 },
    { weightOz: -1 },
    { weightOz: Infinity },
    { expectedWeightOz: undefined },
    { effectiveDate: "2026-11-31" },
  ]) {
    assert.equal(
      await invoke(ctrl.saveMeasurement, { ...measurement, ...extra }),
      400,
    );
  }
  assert.equal(await invoke(ctrl.saveMeasurement, measurement), 200);
  assert.deepEqual(called, [
    { ...measurement, brandKey: "mooyah", actorId: 17 },
  ]);
});

test("confirming a recipe portion uses the platform-admin actor, an existing recipe and a one-based line", async () => {
  const body = { ...valid, expectedRevision: reqId, confirmPortionPosition: 1 };
  assert.equal(await invoke(ctrl.saveRecipe, body, "mooyah", true), 403);
  assigned = true;
  assert.equal(await invoke(ctrl.saveRecipe, body), 400);
  for (const position of [0, null, 1.5, "1", 501])
    assert.equal(
      await invoke(
        ctrl.saveRecipe,
        { ...body, confirmPortionPosition: position },
        "mooyah",
        true,
      ),
      400,
    );
  assert.equal(called.length, 0);
  assert.equal(await invoke(ctrl.saveRecipe, body, "mooyah", true), 200);
  assert.equal(called[0].confirmPortionPosition, 1);
  assert.equal(called[0].actorId, 17);
});

test("a purchase portion requires a positive amount, a supported unit, and a single existing recipe line", async () => {
  const portion = {
    position: 1,
    ingredientId: recipeId,
    unit: "fl oz",
    quantity: 8,
  };
  const body = {
    ...valid,
    expectedRevision: reqId,
    confirmPurchasePortion: portion,
  };
  assert.equal(await invoke(ctrl.saveRecipe, body, "mooyah", true), 403);
  assigned = true;
  for (const extra of [
    { position: 0 },
    { quantity: -1 },
    { quantity: Infinity },
    { unit: "batch" },
    { ingredientId: "bad" },
    { actorId: 2 },
  ])
    assert.equal(
      await invoke(
        ctrl.saveRecipe,
        { ...body, confirmPurchasePortion: { ...portion, ...extra } },
        "mooyah",
        true,
      ),
      400,
    );
  assert.equal(
    await invoke(
      ctrl.saveRecipe,
      { ...body, confirmPortionPosition: 1 },
      "mooyah",
      true,
    ),
    400,
  );
  assert.equal(
    await invoke(ctrl.saveRecipe, { ...body, expectedRevision: null }),
    400,
  );
  assert.equal(await invoke(ctrl.saveRecipe, body, "mooyah", true), 200);
  assert.deepEqual(called[0].confirmPurchasePortion, portion);
});

test("shared prep Batch reviews validate the prep, unit, quantity and authenticated actor", async () => {
  const body = {
    flagId: `prep_batch:${recipeId}`,
    effectiveDate: "2026-01-01",
    expectedRevision: "a".repeat(64),
    unit: "fl oz",
    quantity: 1.5,
  };
  assert.equal(await invoke(ctrl.savePortionGroup, body), 403);
  assigned = true;
  for (const extra of [
    { unit: "batch", quantity: 1 },
    { unit: "batch", quantity: 2 },
    { unit: "ea" },
    { unit: undefined },
    { expectedRevision: "old" },
    { actorId: 2 },
    { quantity: 0 },
    { quantity: -1 },
    { quantity: Infinity },
    { quantity: "2" },
  ])
    assert.equal(
      await invoke(ctrl.savePortionGroup, { ...body, ...extra }),
      400,
    );
  assert.equal(called.length, 0);
  assert.equal(await invoke(ctrl.savePortionGroup, body), 200);
  assert.deepEqual(called[0], { ...body, actorId: 17 });
  assert.equal(
    await invoke(ctrl.savePortionGroup, {
      ...body,
      unit: "oz",
      quantity: 0.25,
    }),
    200,
  );
});

test("verified workbook labels and measured source conversions share the reviewed admin endpoint", async () => {
  const body = {
    flagId: `workbook_unit:${recipeId}:oz:fl oz`,
    effectiveDate: "2026-12-02",
    expectedRevision: "a".repeat(64),
    quantity: 0.75,
    workbookReview: "measurement",
  };
  assert.equal(await invoke(ctrl.savePortionGroup, body), 403);
  assigned = true;
  for (const extra of [
    { workbookReview: true },
    { unit: "fl oz" },
    { quantity: 0 },
    { flagId: `portion_group:${recipeId}:oz:fl oz` },
    { actorId: 99 },
  ])
    assert.equal(
      await invoke(ctrl.savePortionGroup, { ...body, ...extra }),
      400,
    );
  assert.equal(await invoke(ctrl.savePortionGroup, body), 200);
  assert.deepEqual(called, [{ ...body, actorId: 17, unit: undefined }]);
});

test("shared servings require a reviewed member selection, unit, date and signed-in admin", async () => {
  const memberId = `portion:${recipeId}:${reqId}`;
  const body = {
    groupId: `serving:${"a".repeat(64)}`,
    expectedRevision: "b".repeat(64),
    memberIds: [memberId],
    quantity: 1,
    unit: "oz",
    effectiveDate: "2026-11-24",
    requestId: reqId,
  };
  assert.equal(await invoke(ctrl.saveServingGroup, body), 403);
  assigned = true;
  for (const extra of [
    { groupId: recipeId },
    { expectedRevision: "stale" },
    { memberIds: [] },
    { memberIds: [memberId, memberId] },
    { memberIds: [reqId] },
    { unit: "batch" },
    { quantity: 0 },
    { quantity: Infinity },
    { effectiveDate: "2026-02-30" },
    { requestId: undefined },
    { actorId: 1 },
  ]) {
    assert.equal(
      await invoke(ctrl.saveServingGroup, { ...body, ...extra }),
      400,
    );
  }
  assert.equal(called.length, 0);
  assert.equal(await invoke(ctrl.saveServingGroup, body), 200);
  assert.deepEqual(called, [{ ...body, actorId: 17 }]);
});
