import assert from "node:assert/strict";
import test from "node:test";

import {
  getCatalogIngredient,
  getCatalogProduct,
  getCatalogRecipe,
  getCatalogRecipeCostHistory,
  listCatalogRecipeIndex,
  listCatalogRecipes,
  listCatalogProductMatches,
  saveCatalogProductMatchReview,
} from "./api";

test("catalog requests use the Mooyah namespace, internal UUIDs and session credentials", async () => {
  const originalFetch = globalThis.fetch;
  const calls: { path: string; credentials: RequestCredentials | undefined }[] =
    [];
  const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  globalThis.fetch = async (path, options) => {
    calls.push({ path: String(path), credentials: options?.credentials });
    return new Response(
      JSON.stringify({ brandKey: "mooyah", total: 0, recipes: [] }),
    );
  };
  try {
    await listCatalogRecipeIndex();
    await listCatalogRecipes();
    await getCatalogRecipe(id);
    await getCatalogIngredient(id);
    await getCatalogProduct(id);
    await getCatalogRecipeCostHistory(id);
    assert.deepEqual(calls, [
      {
        path: "/api/recipe-catalog/mooyah/recipes?view=index",
        credentials: "include",
      },
      {
        path: "/api/recipe-catalog/mooyah/recipes",
        credentials: "include",
      },
      {
        path: `/api/recipe-catalog/mooyah/recipes/${id}`,
        credentials: "include",
      },
      {
        path: `/api/recipe-catalog/mooyah/ingredients/${id}`,
        credentials: "include",
      },
      {
        path: `/api/recipe-catalog/mooyah/products/${id}`,
        credentials: "include",
      },
      {
        path: `/api/recipe-catalog/mooyah/recipes/${id}/cost-history?view=chart`,
        credentials: "include",
      },
    ]);
    assert.throws(() => getCatalogRecipe("110"), /invalid/);
    assert.throws(() => getCatalogProduct("0377384"), /invalid/);
    assert.equal(calls.length, 6);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the chart requests every store for the selected date and supports cancellation", async (t) => {
  const signal = new AbortController().signal;
  const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, init: RequestInit) => {
      assert.equal(
        path,
        `/api/recipe-catalog/mooyah/recipes/${id}/cost-history?asOf=2026-10-22&view=chart`,
      );
      assert.equal(init.credentials, "include");
      assert.equal(init.signal, signal);
      return Response.json({ history: {} });
    },
  );
  await getCatalogRecipeCostHistory(id, signal, "2026-10-22");
});

test("cost requests preserve the selected store for list and receipt, without applying it to ingredient identity", async () => {
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  globalThis.fetch = async (path) => {
    paths.push(String(path));
    return new Response(JSON.stringify({}));
  };
  try {
    await listCatalogRecipes("117");
    await getCatalogRecipe(id, "356");
    await getCatalogIngredient(id);
    assert.deepEqual(paths, [
      "/api/recipe-catalog/mooyah/recipes?locationId=117",
      `/api/recipe-catalog/mooyah/recipes/${id}?locationId=356`,
      `/api/recipe-catalog/mooyah/ingredients/${id}`,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("every price endpoint requests latest purchases without restricting a purchase year", async () => {
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  globalThis.fetch = async (path) => {
    paths.push(String(path));
    return new Response(JSON.stringify({}));
  };
  try {
    await listCatalogRecipes("117");
    await getCatalogRecipe(id, "356");
    await getCatalogIngredient(id);
    await getCatalogProduct(id);
    await getCatalogRecipeCostHistory(id);
    assert.deepEqual(paths, [
      "/api/recipe-catalog/mooyah/recipes?locationId=117",
      `/api/recipe-catalog/mooyah/recipes/${id}?locationId=356`,
      `/api/recipe-catalog/mooyah/ingredients/${id}`,
      `/api/recipe-catalog/mooyah/products/${id}`,
      `/api/recipe-catalog/mooyah/recipes/${id}/cost-history?view=chart`,
    ]);
    assert.ok(paths.every((path) => !path.includes("priceYear")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("product reviews use authenticated writes with concurrency version and no client actor", async () => {
  const originalFetch = globalThis.fetch;
  const calls: { path: string; options: RequestInit | undefined }[] = [];
  const ingredientId = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
  const productId = "4400f5f4-be8f-42bc-ab82-b1a6a30f124a";
  globalThis.fetch = async (path, options) => {
    calls.push({ path: String(path), options });
    return new Response(
      JSON.stringify({ review: { decision: "bad", version: 2 } }),
    );
  };
  try {
    await listCatalogProductMatches();
    const saved = await saveCatalogProductMatchReview(ingredientId, productId, {
      decision: "bad",
      notes: "This is chopped lettuce, not whole heads",
      expectedVersion: 1,
    });
    assert.equal(calls[0].path, "/api/recipe-catalog/mooyah/product-matches");
    assert.equal(
      calls[1].path,
      `/api/recipe-catalog/mooyah/product-matches/${ingredientId}/${productId}`,
    );
    assert.equal(calls[1].options?.credentials, "include");
    assert.equal(calls[1].options?.method, "PUT");
    assert.deepEqual(JSON.parse(String(calls[1].options?.body)), {
      decision: "bad",
      notes: "This is chopped lettuce, not whole heads",
      expectedVersion: 1,
    });
    assert.equal(saved.review.version, 2);
    await assert.rejects(
      () =>
        saveCatalogProductMatchReview("1013", productId, {
          decision: "good",
          notes: "",
          expectedVersion: 0,
        }),
      /invalid/,
    );
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a stale product review returns the server's conflict message", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        error: "conflict",
        detail: "This match was reviewed elsewhere. Reload it before saving.",
      }),
      { status: 409 },
    );
  try {
    await assert.rejects(
      () =>
        saveCatalogProductMatchReview(
          "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf",
          "4400f5f4-be8f-42bc-ab82-b1a6a30f124a",
          { decision: "good", notes: "", expectedVersion: 0 },
        ),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("reviewed elsewhere") &&
        (error as Error & { status?: number }).status === 409,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
