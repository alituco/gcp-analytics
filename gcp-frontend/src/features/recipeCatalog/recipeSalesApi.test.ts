import assert from "node:assert/strict";
import test from "node:test";
import { getCatalogRecipeSales } from "./recipeSalesApi";
import { DEFAULT_RECIPE_SALES_FILTERS } from "./recipeSalesDisplay";

test("sales and purchasing stores are independent authenticated API scopes", async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; credentials?: RequestCredentials }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), credentials: init?.credentials });
    return new Response(JSON.stringify({ sales: { status: "no_sales" } }));
  };
  try {
    const id = "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf";
    await getCatalogRecipeSales(id, DEFAULT_RECIPE_SALES_FILTERS, null);
    await getCatalogRecipeSales(
      id,
      DEFAULT_RECIPE_SALES_FILTERS,
      "356:MOOYAH.356",
      "2026-05-30",
    );
    assert.equal(
      calls[0].url,
      `/api/recipe-catalog/mooyah/recipes/${id}/sales?salesStoreId=402&startDate=2026-03-01&endDate=2026-10-19`,
    );
    assert.equal(
      calls[1].url,
      calls[0].url + "&purchasingLocationId=356%3AMOOYAH.356&asOf=2026-05-30",
    );
    assert.ok(calls.every((call) => call.credentials === "include"));
    assert.ok(calls.every((call) => !call.url.includes("priceYear")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("invalid source IDs and sales dates fail before making a request", () => {
  assert.throws(
    () => getCatalogRecipeSales("424", DEFAULT_RECIPE_SALES_FILTERS, null),
    /invalid/,
  );
  assert.throws(
    () =>
      getCatalogRecipeSales(
        "a35f22e3-f2cd-55ed-a1fc-c147e43ce6cf",
        {
          ...DEFAULT_RECIPE_SALES_FILTERS,
          startDate: "2026-02-30",
        },
        null,
      ),
    /valid/,
  );
});
