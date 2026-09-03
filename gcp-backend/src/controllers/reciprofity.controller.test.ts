import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";

import type { Request, Response } from "express";

const testRequire = createRequire(__filename);

function installModuleStub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    path: filename,
    exports,
    loaded: true,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

type AuthMode = "allowed" | "missing_capability" | "wrong_brand";

let authMode: AuthMode = "allowed";
let listCalls: string[] = [];
let detailCalls: Array<{ brandKey: string; recipeId: string }> = [];
let listError: Error | null = null;
let detailFound = true;

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => ({
    hasBrandAccess: (brandKey: string) =>
      authMode !== "wrong_brand" && brandKey === "dunn_brothers",
  }),
  requireCapability: (_authz: unknown, capability: string) => {
    assert.equal(capability, "analytics.read");
    return authMode === "missing_capability"
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: "missing capability: analytics.read",
        }
      : { ok: true };
  },
});

installModuleStub("../services/reciprofity/reciprofityRecipe.service", {
  listReciprofityRecipes: async (brandKey: string) => {
    listCalls.push(brandKey);
    if (listError) throw listError;
    return {
      brandKey,
      total: 1,
      recipes: [
        {
          recipeId: "100",
          name: "Test recipe",
          recipeType: "Serving Recipe",
          category: "Beverages",
          componentCount: 2,
        },
      ],
    };
  },
  getReciprofityRecipe: async (input: {
    brandKey: string;
    recipeId: string;
  }) => {
    detailCalls.push(input);
    return detailFound
      ? {
          brandKey: input.brandKey,
          recipe: {
            recipeId: input.recipeId,
            name: "Test recipe",
            recipeType: "Serving Recipe",
            category: "Beverages",
            components: [],
          },
        }
      : null;
  },
});

const controller = testRequire(
  "./reciprofity.controller",
) as typeof import("./reciprofity.controller");

function responseRecorder() {
  let statusCode = 200;
  let jsonBody: unknown;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      return this;
    },
  } as Response;
  return {
    response,
    status: () => statusCode,
    body: () => jsonBody,
  };
}

test.beforeEach(() => {
  authMode = "allowed";
  listCalls = [];
  detailCalls = [];
  listError = null;
  detailFound = true;
});

test("lists the Dunn recipe catalog using the fixed response contract", async () => {
  const recorded = responseRecorder();
  await controller.listDunnReciprofityRecipes({} as Request, recorded.response);

  assert.equal(recorded.status(), 200);
  assert.deepEqual(listCalls, ["dunn_brothers"]);
  assert.deepEqual(recorded.body(), {
    brandKey: "dunn_brothers",
    total: 1,
    recipes: [
      {
        recipeId: "100",
        name: "Test recipe",
        recipeType: "Serving Recipe",
        category: "Beverages",
        componentCount: 2,
      },
    ],
  });
});

test("requires analytics access and explicit Dunn brand access", async () => {
  authMode = "missing_capability";
  const missingCapability = responseRecorder();
  await controller.listDunnReciprofityRecipes(
    {} as Request,
    missingCapability.response,
  );
  assert.equal(missingCapability.status(), 403);

  authMode = "wrong_brand";
  const wrongBrand = responseRecorder();
  await controller.listDunnReciprofityRecipes(
    {} as Request,
    wrongBrand.response,
  );
  assert.equal(wrongBrand.status(), 403);
  assert.deepEqual(listCalls, []);
});

test("keeps recipe IDs as strings and rejects unsafe path values", async () => {
  const allowed = responseRecorder();
  await controller.getDunnReciprofityRecipe(
    { params: { recipeId: "1000667" } } as unknown as Request,
    allowed.response,
  );
  assert.equal(allowed.status(), 200);
  assert.deepEqual(detailCalls, [
    { brandKey: "dunn_brothers", recipeId: "1000667" },
  ]);

  const invalid = responseRecorder();
  await controller.getDunnReciprofityRecipe(
    { params: { recipeId: "1 OR 1=1" } } as unknown as Request,
    invalid.response,
  );
  assert.equal(invalid.status(), 400);
  assert.equal(detailCalls.length, 1);

  const outsidePostgresBigint = responseRecorder();
  await controller.getDunnReciprofityRecipe(
    { params: { recipeId: "9223372036854775808" } } as unknown as Request,
    outsidePostgresBigint.response,
  );
  assert.equal(outsidePostgresBigint.status(), 400);
  assert.equal(detailCalls.length, 1);
});

test("returns 404 when an active recipe does not exist", async () => {
  detailFound = false;
  const recorded = responseRecorder();
  await controller.getDunnReciprofityRecipe(
    { params: { recipeId: "999" } } as unknown as Request,
    recorded.response,
  );

  assert.equal(recorded.status(), 404);
  assert.deepEqual(recorded.body(), {
    error: "not_found",
    detail: "Recipe not found.",
  });
});

test("returns a generic error without exposing database details", async (t: TestContext) => {
  listError = new Error("relation reciprofity.recipes does not exist");
  t.mock.method(console, "error", () => undefined);
  const recorded = responseRecorder();
  await controller.listDunnReciprofityRecipes({} as Request, recorded.response);

  assert.equal(recorded.status(), 500);
  assert.deepEqual(recorded.body(), {
    error: "internal_error",
    detail: "Unable to load recipes.",
  });
  assert.doesNotMatch(JSON.stringify(recorded.body()), /relation/i);
});
