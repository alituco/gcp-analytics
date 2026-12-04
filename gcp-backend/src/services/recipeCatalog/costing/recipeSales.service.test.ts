import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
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
let kind = "menu",
  available = true,
  withSales = false;
const calls: unknown[][] = [];
stub("../../../config/db", { pool: {} });
stub("../../../repositories/recipeCatalogSales.repo", {
  getRecipeSalesHeader: async () => ({
    recipeId: "r",
    sourceId: "42",
    name: "MOOYAH Cheeseburger",
    kind,
  }),
  getRecipeSalesSources: async () =>
    available
      ? [
          {
            id: "receipt-import",
            storeId: "402",
            name: "Rockwall #356",
            startDate: "2026-03-01",
            endDate: "2026-10-19",
            partialDates: ["2026-10-19"],
            sourceSystem: "plum",
            sourceVersion: "v1",
            catalogImportId: "catalog",
          },
        ]
      : [],
  getRecipeSalesReceipts: async (...args: unknown[]) => {
    calls.push(["receipts", ...args]);
    return withSales
      ? [
          {
            id: "g",
            brandKey: "mooyah",
            sourceSystem: "plum",
            storeId: "402",
            businessDate: "2026-06-01",
            posId: "42",
            name: "MOOYAH Cheeseburger",
            role: "entree",
            contextKey: "root",
            signedQuantity: 2,
            netSalesCents: 1200,
            choices: [],
          },
        ]
      : [];
  },
});
stub("../../../repositories/recipeCatalogPosMappings.repo", {
  listCatalogPosRecipeMappings: async () => [
    {
      posId: "42",
      role: "entree",
      contextKey: "root",
      recipeId: "r",
      definitionImportId: "d",
    },
  ],
  posMappingAppliesToReceipt: () => true,
});
stub("../../../repositories/recipeCatalogCostHistory.repo", {
  getCatalogMealRecipePrices: async (...args: unknown[]) => {
    calls.push(["prices", ...args]);
    return {
      recipes: [
        {
          id: "r",
          sourceId: "42",
          name: "MOOYAH Cheeseburger",
          kind: "menu",
          definitionImportId: "d",
          components: [],
        },
      ],
      prices: new Map([
        [
          "r",
          {
            complete: true,
            total: 2,
            knownSubtotal: 2,
            componentCosts: [],
            assumptions: ["Accepted portion estimate"],
            opsConfirmations: [],
          },
        ],
      ]),
      asOf: "2026-10-22",
      purchaseStart: "2025-01-01",
      purchaseEnd: "2026-10-22",
    };
  },
});
const { getRecipeSales, RecipeSalesValidationError } = requireTest(
  "./recipeSales.service",
) as typeof import("./recipeSales.service");
test.beforeEach(() => {
  kind = "menu";
  available = true;
  withSales = false;
  calls.length = 0;
});
test("no top-level matches returns null ASP without pricing combo children", async () => {
  const result = await getRecipeSales("mooyah", "r");
  assert.equal(result?.status, "no_sales");
  assert.equal(result?.sales.averageNetSellingPrice, null);
  assert.equal(result?.priced.foodCostPct, null);
  assert.ok(!calls.some((row) => row[0] === "prices"));
  assert.equal(result?.metadata.salesStoreId, "402");
  assert.equal(result?.metadata.salesStoreName, "Rockwall #356");
  assert.equal(result?.metadata.finalDayPartial, true);
});
test("prep recipes have no sales and the live ingredient history remains independent", async () => {
  kind = "prep";
  const result = await getRecipeSales("mooyah", "r");
  assert.equal(result?.status, "prep_recipe");
  assert.equal(result?.sales.averageNetSellingPrice, null);
  assert.equal(calls.length, 0);
});
test("calendar/store/date bounds fail clearly rather than extrapolating beyond imported sales", async () => {
  await assert.rejects(
    getRecipeSales("mooyah", "r", { startDate: "2026-02-30" }),
    RecipeSalesValidationError,
  );
  await assert.rejects(
    getRecipeSales("mooyah", "r", { startDate: "2026-01-01" }),
    /2026-03-01 through 2026-10-19/,
  );
  await assert.rejects(
    getRecipeSales("mooyah", "r", { salesStoreId: "other" }),
    /No imported sales/,
  );
});
test("receipt dates, purchasing location and pricing cutoff are passed separately", async () => {
  withSales = true;
  const result = await getRecipeSales("mooyah", "r", {
    salesStoreId: "402",
    startDate: "2026-06-01",
    endDate: "2026-06-30",
    purchasingLocationId: "267887:ROCKWALL",
    asOf: "2026-10-22",
  });
  assert.equal(result?.status, "ready");
  assert.equal(result?.sales.averageNetSellingPrice, 6);
  assert.equal(result?.priced.averageMealCost, 2);
  assert.equal(result?.costBasis.asOf, "2026-10-22");
  assert.equal(result?.metadata.finalDayPartial, false);
  assert.deepEqual(
    calls.find((row) => row[0] === "prices"),
    ["prices", "mooyah", ["r"], "267887:ROCKWALL", "2026-10-22"],
  );
});
test("missing receipt import returns unavailable, never invented zero selling price", async () => {
  available = false;
  const result = await getRecipeSales("mooyah", "r");
  assert.equal(result?.status, "not_available");
  assert.equal(result?.metadata.availableStart, null);
  assert.equal(result?.sales.averageNetSellingPrice, null);
});
