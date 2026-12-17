import { expect, login, test } from "./fixtures";

test("Cost over time switches stores without a second chart request and preserves ingredient pricing", async ({
  page,
}) => {
  const recipeId = "00000000-0000-4000-8000-000000000001";
  const asOf = "2026-10-22";
  const chartRequests: string[] = [];
  const detailRequests: (string | null)[] = [];
  const history = (selectedLocationId: string | null, chart: boolean) => ({
    year: null,
    asOf,
    sourceEnd: asOf,
    basis: "latest_available_purchase_prices",
    scope: "listed_recipe_inputs",
    sourceLoaded: true,
    assumptions: [],
    stores: ["123"],
    costLocations: [{ locationId: "123", name: "North (123)" }],
    selectedLocationId,
    histories: [null, "123"].map((storeId) => {
      const total = storeId ? 3.75 : 2.5;
      const month = {
        month: "2026-10",
        asOf,
        complete: true,
        total,
        knownSubtotal: total,
        pricedInputs: 1,
        missing: [],
      };
      return {
        storeId,
        summary: {
          ...month,
          requiredInputs: 1,
          storeCount: 1,
          lines: [],
          componentCosts: [
            {
              componentId: "line",
              complete: true,
              cost: total,
              knownSubtotal: total,
            },
          ],
        },
        months: chart
          ? [
              {
                ...month,
                priceStart: "2026-10-01",
                priceEnd: "2026-10-15",
                carriedForward: true,
              },
            ]
          : [],
      };
    }),
  });

  await login(page, "franchiseeplatform");
  await page.route("**/api/recipe-catalog/mooyah/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/pricing-revision"))
      return route.fulfill({ json: { revision: "same" } });
    if (url.pathname.endsWith("/" + recipeId + "/cost-history")) {
      chartRequests.push(url.search);
      return route.fulfill({ json: { history: history(null, true) } });
    }
    if (url.pathname.endsWith("/recipes/" + recipeId)) {
      const store = url.searchParams.get("locationId");
      detailRequests.push(store);
      return route.fulfill({
        json: {
          canEdit: false,
          recipe: {
            recipeId,
            sourceId: "101",
            name: "Synthetic burger",
            recipeType: "menu",
            category: null,
            source: { system: "workbook", fileName: null, importedAt: null },
            componentCount: 1,
            components: [
              {
                componentId: "line",
                position: 1,
                componentType: "ingredient",
                quantity: "1",
                unit: "ea",
                ingredient: {
                  ingredientId: "00000000-0000-4000-8000-000000000002",
                  sourceId: "102",
                  name: "Synthetic patty",
                  category: null,
                  baseUnit: "ea",
                },
              },
            ],
            currentCosts: history(store, false),
          },
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(
    `/app/analytics/reciprofity-recipes?brand=mooyah&recipeId=${recipeId}&asOf=${asOf}`,
  );
  const patty = page.getByRole("row", { name: /Synthetic patty/ });
  await expect(patty).toContainText("$2.50");
  expect(chartRequests).toEqual([]);
  await page.getByRole("button", { name: "Cost over time" }).click();
  const month = page.getByRole("row", { name: /Oct 2026/ });
  await expect(month).toContainText("$2.50");
  const store = page.getByLabel("Recipe cost store");
  await store.selectOption("store:123");
  await expect(month).toContainText("$3.75");
  await store.selectOption("all");
  await expect(month).toContainText("$2.50");
  await store.selectOption("store:123");
  await expect(month).toContainText("$3.75");
  await expect(page).toHaveURL(/costStore=123/);
  expect(detailRequests).toEqual([null]);
  await page.getByRole("button", { name: "What’s in it" }).click();
  await expect(patty).toContainText("$3.75");
  expect(chartRequests).toEqual([`?asOf=${asOf}&view=chart`]);
});
