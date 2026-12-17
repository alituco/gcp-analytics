import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { Request, Response } from "express";

const requireTest = createRequire(__filename);
function stub(path: string, exports: object) {
  const filename = requireTest.resolve(path);
  requireTest.cache[filename] = {
    id: filename,
    filename,
    loaded: true,
    exports,
  } as NodeModule;
}

let role = "admin";
let storeBrands = ["dunn_brothers"];
let analyticsRead = true;
let grants = ["mooyah"];
let platformAdmin = true;
let accessProfile = "standard";
let calls: unknown[][] = [];
let found = true;
let reviewConflict = false;
let salesInvalid = false;
class SalesValidation extends Error {}
class ReviewNotFound extends Error {}
class ReviewConflict extends Error {}
stub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => ({
    user: { id: 1 },
    accessProfile,
    role,
    hasBrandAccess: (brand: string) => storeBrands.includes(brand),
    hasCapability: () => analyticsRead,
  }),
});
stub("../repositories/recipeCatalogAccess.repo", {
  getUserRecipeCatalogBrands: async () => grants,
  isRecipePlatformAdmin: async () => platformAdmin,
});
stub("../repositories/recipeCatalog.repo", {
  listCatalogRecipeIndex: async (...args: unknown[]) => {
    calls.push(["index", ...args]);
    return { total: 0, recipes: [] };
  },
  listCatalogRecipes: async (...args: unknown[]) => {
    calls.push(args);
    return { total: 0, recipes: [] };
  },
  getCatalogRecipe: async (...args: unknown[]) => {
    calls.push(args);
    return found ? { recipe: {} } : null;
  },
  getCatalogIngredient: async (...args: unknown[]) => {
    calls.push(args);
    return found ? { ingredient: {} } : null;
  },
  getCatalogProduct: async (...args: unknown[]) => {
    calls.push(args);
    return found ? { product: {} } : null;
  },
});
stub("../repositories/recipeCatalogCostHistory.repo", {
  getCatalogRecipeCostHistory: async (...args: unknown[]) => {
    calls.push(args);
    if (args[3] === "2025-10-15")
      return {
        histories: [
          {
            storeId: null,
            months: [{ month: "2025-10", lines: [], componentCosts: [] }],
          },
        ],
      };
    return found ? { year: 2025 } : null;
  },
});
stub("../repositories/recipeCatalogProductReviews.repo", {
  ProductMatchReviewNotFoundError: ReviewNotFound,
  ProductMatchReviewConflictError: ReviewConflict,
  listCatalogProductMatches: async (...args: unknown[]) => {
    calls.push(args);
    return { ingredients: [], summary: { links: 0 } };
  },
  saveCatalogProductMatchReview: async (...args: unknown[]) => {
    calls.push(args);
    if (!found) throw new ReviewNotFound("Match not found");
    if (reviewConflict) throw new ReviewConflict("Reload this match");
    return { review: { decision: "good", version: 1 }, history: [] };
  },
});
stub("../services/recipeCatalog/costing/recipeSales.service", {
  RecipeSalesValidationError: SalesValidation,
  getRecipeSales: async (...args: unknown[]) => {
    calls.push(args);
    if (salesInvalid)
      throw new SalesValidation("Choose dates within the imported range.");
    return found
      ? { status: "no_sales", sales: { averageNetSellingPrice: null } }
      : null;
  },
});
stub("../repositories/recipeFlags.repo", {
  getRecipeWorkbook: async (...args: unknown[]) => {
    calls.push(args);
    return found ? { rows: [], preps: [] } : null;
  },
  listFlagAnswers: async (brand: string, through: string | null) => {
    calls.push(["answers", brand, through]);
    return through ? [] : [{ id: "future" }];
  },
  listRecipeFlags: async (...args: unknown[]) => {
    calls.push(args);
    return [];
  },
});
const { getRecipeFlags } = requireTest(
  "./recipeFlags.controller",
) as typeof import("./recipeFlags.controller");
const controllers = requireTest(
  "./recipeCatalog.controller",
) as typeof import("./recipeCatalog.controller");
const id = "b911cc4c-4c28-4db4-b44a-6e05f3b1cb5c";
function request(brandKey = "mooyah", entityId = id) {
  return {
    params: {
      brandKey,
      recipeId: entityId,
      ingredientId: entityId,
      productId: entityId,
    },
  } as unknown as Request;
}
function response() {
  const captured = { statusCode: 200, body: {} as Record<string, unknown> };
  const res = {
    status(code: number) {
      captured.statusCode = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      captured.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, captured };
}
test.beforeEach(() => {
  role = "admin";
  storeBrands = ["dunn_brothers"];
  analyticsRead = true;
  grants = ["mooyah"];
  calls = [];
  platformAdmin = true;
  accessProfile = "standard";
  found = true;
  reviewConflict = false;
  salesInvalid = false;
});
test("recipe sales keeps sales store and purchase location separate and returns null unmatched ASP", async () => {
  const req = request();
  req.query = {
    salesStoreId: "402",
    startDate: "2026-03-01",
    endDate: "2026-10-19",
    purchasingLocationId: "267887:ROCKWALL",
  };
  const r = response();
  await controllers.getRecipeCatalogSales(req, r.res);
  assert.equal(r.captured.statusCode, 200);
  assert.deepEqual(calls, [["mooyah", id, req.query]]);
  assert.ok("sales" in r.captured.body);
});
test("recipe sales protects financial scope, UUIDs, filter types and imported date errors", async () => {
  role = "viewer";
  platformAdmin = false;
  storeBrands = ["dunn_brothers"];
  let r = response();
  await controllers.getRecipeCatalogSales(request(), r.res);
  assert.equal(r.captured.statusCode, 403);
  assert.equal(
    r.captured.body.detail,
    "MOOYAH recipes require a platform administrator.",
  );
  assert.equal(calls.length, 0);
  role = "admin";
  platformAdmin = true;
  r = response();
  await controllers.getRecipeCatalogSales(request("mooyah", "42"), r.res);
  assert.equal(r.captured.statusCode, 400);
  const req = request();
  req.query = { salesStoreId: ["402"] };
  r = response();
  await controllers.getRecipeCatalogSales(req, r.res);
  assert.equal(r.captured.statusCode, 400);
  salesInvalid = true;
  r = response();
  await controllers.getRecipeCatalogSales(request(), r.res);
  assert.equal(r.captured.statusCode, 400);
});

test("MOOYAH platform access includes the editor and index without a catalog or store grant", async () => {
  grants = [];
  storeBrands = [];
  analyticsRead = false;
  const req = request();
  req.query = { view: "index" };
  const { res, captured } = response();
  await controllers.listRecipeCatalog(req, res);
  assert.equal(captured.statusCode, 200);
  assert.equal(captured.body.canEdit, true);
  assert.deepEqual(calls, [
    ["index", "mooyah", undefined, true, undefined, true],
  ]);
});
test("MOOYAH readers and writers require a standard effective user with a live platform assignment", async () => {
  storeBrands = ["mooyah"];
  grants = ["mooyah"];
  for (const scenario of [
    { role: "viewer", assigned: false, profile: "standard" },
    { role: "manager", assigned: false, profile: "standard" },
    { role: "admin", assigned: false, profile: "standard" },
    { role: "admin", assigned: true, profile: "dbac_reporting" },
  ]) {
    role = scenario.role;
    platformAdmin = scenario.assigned;
    accessProfile = scenario.profile;
    for (const handler of [
      controllers.listRecipeCatalog,
      controllers.getRecipeCatalogRecipe,
      controllers.getRecipeCatalogIngredient,
      controllers.getRecipeCatalogProduct,
      controllers.getRecipeCatalogCostHistory,
      controllers.getRecipeCatalogWorkbook,
      controllers.getRecipeCatalogSales,
      controllers.listRecipeCatalogProductMatches,
      controllers.reviewRecipeCatalogProductMatch,
      getRecipeFlags,
    ]) {
      const { res, captured } = response();
      await handler(request(), res);
      assert.equal(captured.statusCode, 403, handler.name);
    }
  }
  assert.equal(calls.length, 0);
});
test("Dunn viewer keeps its existing authorized brand access", async () => {
  role = "viewer";
  platformAdmin = false;
  grants = [];
  const { res, captured } = response();
  await controllers.listRecipeCatalog(request("dunn_brothers"), res);
  assert.equal(captured.statusCode, 200);
  assert.deepEqual(calls, [["dunn_brothers", undefined, undefined, false]]);
});
test("invalid brands and IDs never reach the repository", async () => {
  const badBrand = response();
  await controllers.listRecipeCatalog(request("rusty_taco"), badBrand.res);
  assert.equal(badBrand.captured.statusCode, 400);
  for (const handler of [
    controllers.getRecipeCatalogRecipe,
    controllers.getRecipeCatalogIngredient,
    controllers.getRecipeCatalogProduct,
  ]) {
    const badId = response();
    await handler(request("mooyah", "110 OR true"), badId.res);
    assert.equal(badId.captured.statusCode, 400);
  }
  assert.equal(calls.length, 0);
});
test("recipe, ingredient and product requests always carry the authorized brand", async () => {
  for (const handler of [
    controllers.getRecipeCatalogRecipe,
    controllers.getRecipeCatalogIngredient,
    controllers.getRecipeCatalogProduct,
  ]) {
    const { res } = response();
    await handler(request(), res);
  }
  assert.deepEqual(calls, [
    ["mooyah", id, undefined, undefined, undefined, true],
    ["mooyah", id, undefined],
    ["mooyah", id, undefined],
  ]);
});
test("unknown catalog entities return 404", async () => {
  found = false;
  for (const handler of [
    controllers.getRecipeCatalogRecipe,
    controllers.getRecipeCatalogIngredient,
    controllers.getRecipeCatalogProduct,
  ]) {
    const { res, captured } = response();
    await handler(request(), res);
    assert.equal(captured.statusCode, 404);
  }
});

test("selected purchasing location is validated and passed without changing brand access", async () => {
  const req = request();
  req.query = { locationId: "117" };
  await controllers.listRecipeCatalog(req, response().res);
  await controllers.getRecipeCatalogRecipe(req, response().res);
  assert.deepEqual(calls, [
    ["mooyah", "117", undefined, true],
    ["mooyah", id, "117", undefined, undefined, true],
  ]);
  const invalid = request();
  invalid.query = { locationId: ["117", "118"] };
  const { res, captured } = response();
  await controllers.listRecipeCatalog(invalid, res);
  assert.equal(captured.statusCode, 400);
  assert.equal(calls.length, 2);
});

test("cost history requires catalog authorization, validates IDs and scopes repository access to the brand", async () => {
  const denied = response();
  role = "viewer";
  platformAdmin = false;
  grants = [];
  await controllers.getRecipeCatalogCostHistory(request(), denied.res);
  assert.equal(denied.captured.statusCode, 403);
  assert.equal(calls.length, 0);
  role = "admin";
  platformAdmin = true;
  grants = ["mooyah"];
  const invalid = response();
  await controllers.getRecipeCatalogCostHistory(
    request("mooyah", "not-a-uuid"),
    invalid.res,
  );
  assert.equal(invalid.captured.statusCode, 400);
  assert.equal(calls.length, 0);
  const valid = response();
  await controllers.getRecipeCatalogCostHistory(request(), valid.res);
  assert.deepEqual(calls, [["mooyah", id, undefined]]);
  assert.deepEqual(valid.captured.body, { history: { year: 2025 } });
  found = false;
  const absent = response();
  await controllers.getRecipeCatalogCostHistory(request(), absent.res);
  assert.equal(absent.captured.statusCode, 404);
});

test("chart requests enforce catalog access and preserve dated lookups while omitting monthly evidence arrays", async () => {
  const req = request();
  req.query = { view: "chart", asOf: "2025-10-15" };
  role = "viewer";
  platformAdmin = false;
  grants = [];
  const denied = response();
  await controllers.getRecipeCatalogCostHistory(req, denied.res);
  assert.equal(denied.captured.statusCode, 403);
  assert.deepEqual(calls, []);
  role = "admin";
  platformAdmin = true;
  grants = ["mooyah"];
  const valid = response();
  await controllers.getRecipeCatalogCostHistory(req, valid.res);
  assert.deepEqual(calls, [["mooyah", id, undefined, "2025-10-15"]]);
  assert.equal(valid.captured.statusCode, 200);
  assert.match(JSON.stringify(valid.captured.body), /2025-10/);
  assert.doesNotMatch(
    JSON.stringify(valid.captured.body),
    /lines|componentCosts/,
  );
});

test("all catalog endpoints propagate the selected year and reject malformed years", async () => {
  const req = request();
  req.query = {
    priceYear: "2025",
    locationId: "267887:MOOYAH BURGERS #356 ROCKWALL",
  };
  await controllers.listRecipeCatalog(req, response().res);
  await controllers.getRecipeCatalogRecipe(req, response().res);
  await controllers.getRecipeCatalogIngredient(req, response().res);
  await controllers.getRecipeCatalogProduct(req, response().res);
  await controllers.getRecipeCatalogCostHistory(req, response().res);
  assert.deepEqual(calls, [
    ["mooyah", "267887:MOOYAH BURGERS #356 ROCKWALL", 2025, true],
    [
      "mooyah",
      id,
      "267887:MOOYAH BURGERS #356 ROCKWALL",
      2025,
      undefined,
      true,
    ],
    ["mooyah", id, 2025],
    ["mooyah", id, 2025],
    ["mooyah", id, 2025],
  ]);
  for (const priceYear of ["2024", "2026 OR true", ["2025", "2026"], ""]) {
    const invalid = request();
    invalid.query = { priceYear };
    const { res, captured } = response();
    await controllers.listRecipeCatalog(invalid, res);
    assert.equal(captured.statusCode, 400);
  }
  const invalidLocation = request();
  invalidLocation.query = { locationId: "A\nB" };
  const badLocation = response();
  await controllers.listRecipeCatalog(invalidLocation, badLocation.res);
  assert.equal(badLocation.captured.statusCode, 400);
  assert.equal(calls.length, 5);
});

test("product match review list requires the authorized MOOYAH administrator", async () => {
  await controllers.listRecipeCatalogProductMatches(request(), response().res);
  assert.deepEqual(calls, [["mooyah", true]]);
  calls = [];
  for (const invalid of ["dunn_brothers", "rusty_taco"]) {
    const result = response();
    await controllers.listRecipeCatalogProductMatches(
      request(invalid),
      result.res,
    );
    assert.equal(result.captured.statusCode, 400);
  }
  platformAdmin = false;
  grants = [];
  const ungranted = response();
  await controllers.listRecipeCatalogProductMatches(request(), ungranted.res);
  assert.equal(ungranted.captured.statusCode, 403);
  grants = ["mooyah"];
  role = "viewer";
  platformAdmin = false;
  const viewer = response();
  await controllers.listRecipeCatalogProductMatches(request(), viewer.res);
  assert.equal(viewer.captured.statusCode, 403);
  assert.equal(calls.length, 0);
});

test("review writes take the actor and brand from authorization", async () => {
  const req = request();
  req.body = {
    decision: "good",
    notes: "Checked the source pack",
    expectedVersion: 0,
  };
  const result = response();
  await controllers.reviewRecipeCatalogProductMatch(req, result.res);
  assert.equal(result.captured.statusCode, 200);
  assert.deepEqual(calls, [
    [
      {
        brandKey: "mooyah",
        ingredientId: id,
        productId: id,
        userId: 1,
        decision: "good",
        notes: "Checked the source pack",
        expectedVersion: 0,
      },
    ],
  ]);
});

test("malformed reviews never reach the repository", async () => {
  const bodies = [
    null,
    [],
    {},
    { decision: "approved", expectedVersion: 0 },
    { decision: ["good"], expectedVersion: 0 },
    { decision: "bad", expectedVersion: -1 },
    { decision: "bad", expectedVersion: "0" },
    { decision: "bad", expectedVersion: 0.5 },
    { decision: "bad", expectedVersion: 0, notes: 3 },
    { decision: "good", expectedVersion: 0, notes: "x".repeat(4001) },
    { decision: "good", expectedVersion: 0, notes: "a\0b" },
    { decision: "good", expectedVersion: 0, userId: 999 },
  ];
  for (const body of bodies) {
    const req = request();
    req.body = body;
    const result = response();
    await controllers.reviewRecipeCatalogProductMatch(req, result.res);
    assert.equal(result.captured.statusCode, 400);
  }
  const invalidId = request("mooyah", "5132234");
  invalidId.body = { decision: "bad", expectedVersion: 0 };
  const result = response();
  await controllers.reviewRecipeCatalogProductMatch(invalidId, result.res);
  assert.equal(result.captured.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("review conflicts and absent links return useful status codes", async () => {
  const req = request();
  req.body = {
    decision: "unsure",
    notes: "Check manufacturer",
    expectedVersion: 3,
  };
  reviewConflict = true;
  const conflict = response();
  await controllers.reviewRecipeCatalogProductMatch(req, conflict.res);
  assert.equal(conflict.captured.statusCode, 409);
  assert.equal(conflict.captured.body.detail, "Reload this match");
  reviewConflict = false;
  found = false;
  const missing = response();
  await controllers.reviewRecipeCatalogProductMatch(req, missing.res);
  assert.equal(missing.captured.statusCode, 404);
});

test("non-admins and ungranted users cannot save review decisions", async () => {
  const req = request();
  req.body = { decision: "bad", expectedVersion: 0 };
  role = "viewer";
  platformAdmin = false;
  const denied = response();
  await controllers.reviewRecipeCatalogProductMatch(req, denied.res);
  assert.equal(denied.captured.statusCode, 403);
  role = "admin";
  platformAdmin = true;
  platformAdmin = false;
  grants = [];
  const ungranted = response();
  await controllers.reviewRecipeCatalogProductMatch(req, ungranted.res);
  assert.equal(ungranted.captured.statusCode, 403);
  assert.equal(calls.length, 0);
});

test("platform admin flags can review and validate date and scope", async () => {
  const req = request();
  req.query = { effectiveDate: "2026-11-24" };
  let r = response();
  await getRecipeFlags(req, r.res);
  assert.equal(r.captured.statusCode, 200);
  assert.equal(r.captured.body.canReview, true);
  assert.equal(r.captured.body.asOf, "2026-11-24");
  assert.deepEqual(calls, [
    ["mooyah", "2026-11-24"],
    ["answers", "mooyah", null],
  ]);
  assert.deepEqual(r.captured.body.answers, [{ id: "future" }]);
  for (const query of [{ effectiveDate: "2026-13-55" }, { scope: "other" }]) {
    req.query = query;
    r = response();
    await getRecipeFlags(req, r.res);
    assert.equal(r.captured.statusCode, 400);
  }
  r = response();
  await getRecipeFlags(request("dunn_brothers"), r.res);
  assert.equal(r.captured.statusCode, 404);
});
test("losing platform access prevents another flags or answers read", async () => {
  const req = request();
  req.query = { effectiveDate: "2026-11-24" };
  await getRecipeFlags(req, response().res);
  assert.equal(calls.length, 2);
  platformAdmin = false;
  const denied = response();
  await getRecipeFlags(req, denied.res);
  assert.equal(denied.captured.statusCode, 403);
  assert.equal(calls.length, 2);
});
test("original MOOYAH workbooks validate the recipe and require a platform admin", async () => {
  const invoke = async (req: Request) => {
    const { res, captured } = response();
    await controllers.getRecipeCatalogWorkbook(req, res);
    return captured;
  };
  assert.deepEqual(await invoke(request()), {
    statusCode: 200,
    body: { rows: [], preps: [] },
  });
  found = false;
  assert.equal((await invoke(request())).statusCode, 404);
  assert.equal((await invoke(request("mooyah", "147"))).statusCode, 400);
  assert.equal((await invoke(request("dunn_brothers"))).statusCode, 404);
});
test("costs-as-of uses the same date for the index, store costs, recipe and history", async () => {
  const req = request();
  const asOf = "2025-06-30";
  req.query = { asOf, view: "index" };
  await controllers.listRecipeCatalog(req, response().res);
  req.query = { asOf, locationId: "101" };
  await controllers.listRecipeCatalog(req, response().res);
  const detail = response();
  await controllers.getRecipeCatalogRecipe(req, detail.res);
  assert.equal(detail.captured.body.canEdit, true);
  assert.equal(detail.captured.body.canViewSales, true);
  await controllers.getRecipeCatalogCostHistory(req, response().res);
  assert.deepEqual(calls, [
    ["index", "mooyah", undefined, true, asOf, true],
    ["mooyah", "101", undefined, true, asOf],
    ["mooyah", id, "101", undefined, asOf, true],
    ["mooyah", id, undefined, asOf],
  ]);
});

test("only platform admins can preview a future recipe version and dates must be unambiguous", async () => {
  const req = request();
  for (const query of [
    { asOf: "2025-02-30" },
    { asOf: "2025-11-02", priceYear: "2025" },
  ]) {
    req.query = query;
    const result = response();
    await controllers.listRecipeCatalog(req, result.res);
    assert.equal(result.captured.statusCode, 400);
  }
  assert.equal(calls.length, 0);
  platformAdmin = true;
  req.query = { asOf: "2099-01-01" };
  const allowed = response();
  await controllers.getRecipeCatalogRecipe(req, allowed.res);
  assert.equal(allowed.captured.statusCode, 200);
  assert.equal(allowed.captured.body.canEdit, true);
});

test("pricing revisions require the same administrator access as recipe costs", async () => {
  platformAdmin = false;
  const denied = response();
  await controllers.getRecipePricingRevision(request(), denied.res);
  assert.equal(denied.captured.statusCode, 403);
  platformAdmin = true;
  accessProfile = "restricted";
  const restricted = response();
  await controllers.getRecipePricingRevision(request(), restricted.res);
  assert.equal(restricted.captured.statusCode, 403);
});
