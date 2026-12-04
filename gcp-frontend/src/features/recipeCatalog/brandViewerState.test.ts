import assert from "node:assert/strict";
import test from "node:test";

import { getAnalyticsModule } from "@/src/config/analyticsRegistry";
import {
  getAnalyticsModuleAccess,
  getModuleAvailableBrands,
} from "@/src/lib/auth/moduleAccess";

import {
  invalidRecipeBrand,
  RECIPE_VIEWER_PATH,
  recipeViewerTarget,
  recipeCatalogTarget,
  requestedRecipeBrand,
} from "./brandViewerState";

test("switching brands opens one shared page and clears recipe/product/ingredient selections", () => {
  assert.deepEqual(recipeViewerTarget("mooyah"), {
    pathname: RECIPE_VIEWER_PATH,
    query: { brand: "mooyah" },
  });
  assert.deepEqual(recipeViewerTarget("dunn_brothers"), {
    pathname: RECIPE_VIEWER_PATH,
    query: { brand: "dunn_brothers" },
  });
});

test("recipe and ingredient navigation retains the explicit brand", () => {
  const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  assert.deepEqual(
    recipeViewerTarget("mooyah", { recipeId: id, ingredientId: id }).query,
    {
      recipeId: id,
      ingredientId: id,
      brand: "mooyah",
    },
  );
  assert.deepEqual(
    recipeViewerTarget("dunn_brothers", { recipeId: "110", productId: "101" })
      .query,
    {
      recipeId: "110",
      productId: "101",
      brand: "dunn_brothers",
    },
  );
});

test("numeric Dunn bookmarks retain their catalog and explicit Mooyah links use the requested catalog", () => {
  for (const query of [
    { recipeId: "110" },
    { ingredientId: "1001" },
    { productId: "101" },
  ]) {
    assert.equal(requestedRecipeBrand(query), "dunn_brothers");
  }
  assert.equal(
    requestedRecipeBrand({ brand: "mooyah", recipeId: "110" }),
    "mooyah",
  );
  assert.equal(
    requestedRecipeBrand({ brand: "dunn_brothers" }),
    "dunn_brothers",
  );
  assert.equal(requestedRecipeBrand({}), undefined);
  assert.equal(
    requestedRecipeBrand({ recipeId: "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf" }),
    undefined,
  );
});

test("unsupported and repeated brand parameters are rejected rather than treated as a catalog", () => {
  for (const brand of [
    "rusty_taco",
    "",
    "unknown",
    ["mooyah", "dunn_brothers"],
  ]) {
    assert.equal(invalidRecipeBrand({ brand }), true);
    assert.equal(requestedRecipeBrand({ brand }), undefined);
  }
  assert.equal(invalidRecipeBrand({}), false);
});

test("dropdown offers both authorized catalogs even while Mooyah is globally selected", () => {
  const recipeModule = getAnalyticsModule("reciprofity-recipes");
  const context = {
    role: "admin",
    accessibleBrands: ["dunn_brothers", "mooyah"],
    capabilities: ["analytics.read", "mooyah.recipes.manage"],
    releaseChannel: "production" as const,
  };
  assert.deepEqual(
    getModuleAvailableBrands(recipeModule, { ...context, selectedBrand: null }),
    ["dunn_brothers", "mooyah"],
  );
  assert.equal(
    getAnalyticsModuleAccess(recipeModule, {
      ...context,
      selectedBrand: "mooyah",
      brandOverride: "dunn_brothers",
    }).allowed,
    true,
  );
  assert.deepEqual(
    getModuleAvailableBrands(recipeModule, {
      ...context,
      role: "viewer",
      capabilities: ["analytics.read"],
      selectedBrand: null,
    }),
    ["dunn_brothers"],
  );
  assert.equal(
    getAnalyticsModuleAccess(recipeModule, {
      ...context,
      role: "viewer",
      capabilities: ["analytics.read"],
      selectedBrand: "dunn_brothers",
      brandOverride: "mooyah",
    }).allowed,
    false,
  );
  assert.equal(
    getAnalyticsModuleAccess(recipeModule, {
      ...context,
      accessibleBrands: ["mooyah"],
      brandOverride: "dunn_brothers",
    }).allowed,
    false,
  );
});

test("a MOOYAH-only viewer cannot open the pilot catalog or its detail links", () => {
  const recipeModule = getAnalyticsModule("reciprofity-recipes");
  const context = {
    role: "viewer",
    accessibleBrands: ["mooyah"],
    capabilities: ["analytics.read"],
    selectedBrand: "dunn_brothers",
    releaseChannel: "staging" as const,
  };
  assert.deepEqual(getModuleAvailableBrands(recipeModule, context), []);
  const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  const queries: Record<string, string>[] = [
    {},
    { recipeId: id },
    { recipeId: id, ingredientId: id },
    { recipeId: id, ingredientId: id, productId: id },
  ];
  for (const query of queries) {
    const target = recipeCatalogTarget(query);
    const access = getAnalyticsModuleAccess(recipeModule, {
      ...context,
      brandOverride: requestedRecipeBrand(target.query),
    });
    assert.equal(access.allowed, false);
    assert.equal(access.activeBrand, "mooyah");
  }
});

test("latest-price navigation strips legacy purchase years and retains entity links", () => {
  const recipeId = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  const ingredientId = "f56d37b9-e36e-50c4-88da-a5acb3419ec9";
  const productId = "09a7bd22-cd4b-56a9-8745-d5c37e9ec430";
  const queries: Record<string, string>[] = [
    { recipeId },
    { recipeId, ingredientId },
    { recipeId, ingredientId, productId },
    {},
  ];
  for (const query of queries) {
    for (const priceYear of ["2025", "2026", "invalid"]) {
      assert.deepEqual(recipeCatalogTarget({ ...query, priceYear }).query, {
        ...query,
        brand: "mooyah",
      });
    }
    assert.deepEqual(recipeCatalogTarget(query).query, {
      ...query,
      brand: "mooyah",
    });
  }
});
