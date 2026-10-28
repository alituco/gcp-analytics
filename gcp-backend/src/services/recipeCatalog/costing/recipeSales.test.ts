import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateRecipeSales,
  type MealRecipePrice,
  type RecipeReceipt,
} from "./recipeSales";
import type { HistoryRecipe } from "./recipeCostHistory";
import type { StoredPosRecipeMapping } from "../../../repositories/recipeCatalogPosMappings.repo";

const root: HistoryRecipe = {
  id: "root",
  sourceId: "424",
  name: "Mooyah Cheeseburger Combo",
  kind: "menu",
  definitionImportId: "definition",
  components: [],
};
const side: HistoryRecipe = {
  id: "side",
  sourceId: "81",
  name: "Personal Fries",
  kind: "menu",
  definitionImportId: "definition",
  components: [],
};
const drink: HistoryRecipe = {
  id: "drink",
  sourceId: "112",
  name: "Regular Drink",
  kind: "menu",
  definitionImportId: "definition",
  components: [],
};
const price = (total: number): MealRecipePrice => ({
  complete: true,
  total,
  knownSubtotal: total,
  componentCosts: [],
  assumptions: [],
  opsConfirmations: [],
});
function mapping(
  posId: string,
  name: string,
  role: StoredPosRecipeMapping["role"],
  contextKey: string,
  recipe: HistoryRecipe,
): StoredPosRecipeMapping {
  return {
    brandKey: "mooyah",
    sourceSystem: "plum",
    storeId: "402",
    posId,
    name,
    itemType: "sale",
    role,
    size: null,
    contextKey,
    parentPosId: contextKey === "root" ? null : "424",
    groupId: null,
    identityHold: false,
    observedFrom: "2026-03-01",
    observedThrough: "2026-10-19",
    observationEvidence: { rows: 1 },
    importId: "catalog",
    sourceVersion: "v1",
    inspectionStatus: "captured",
    capturedAt: "2026-10-27T00:00:00Z",
    recipeId: recipe.id,
    recipeSourceId: recipe.sourceId,
    recipeName: recipe.name,
    definitionImportId: "definition",
    definitionCurrent: true,
    decision: "auto_exact",
    method: "config_direct_link",
    scopeBasis: "observed_receipts",
    evidence: {},
    notes: "",
    version: 1,
    reviewedBy: null,
    reviewedAt: null,
    reviewSourceSha256: "a".repeat(64),
  };
}
function setup() {
  const group: RecipeReceipt = {
    id: "g1",
    brandKey: "mooyah",
    sourceSystem: "plum",
    storeId: "402",
    businessDate: "2026-06-01",
    posId: "424",
    name: root.name,
    role: "combo",
    contextKey: "root",
    signedQuantity: 2,
    netSalesCents: 2400,
    choices: [
      {
        posId: "341",
        name: side.name,
        role: "side",
        contextKey: "parent:424",
        signedQuantity: 2,
        journal: "2",
      },
      {
        posId: "345",
        name: drink.name,
        role: "drink",
        contextKey: "parent:424",
        signedQuantity: 2,
        journal: "3",
      },
    ],
  };
  return {
    recipeId: "root",
    groups: [group],
    recipes: [
      structuredClone(root),
      structuredClone(side),
      structuredClone(drink),
    ],
    prices: new Map([
      ["root", price(3)],
      ["side", price(0.5)],
      ["drink", price(1)],
    ]),
    mappings: [
      mapping("424", root.name, "combo", "root", root),
      mapping("341", side.name, "side", "parent:424", side),
      mapping("345", drink.name, "drink", "parent:424", drink),
    ],
  };
}
test("physical choice quantities are extended once and combo ASP uses only root-group net sales", () => {
  const result = calculateRecipeSales(setup());
  assert.equal(result.sales.signedUnits, 2);
  assert.equal(result.sales.averageNetSellingPrice, 12);
  assert.equal(result.priced.totalIngredientCost, 9);
  assert.equal(result.priced.averageMealCost, 4.5);
  assert.equal(result.priced.foodCostPct, 37.5);
  assert.equal(result.priced.estimatedIngredientMargin, 15);
  assert.equal(
    result.breakdown.reduce((sum, line) => sum + line.knownCost, 0),
    9,
  );
});
test("incomplete meals use neither zero unknown costs nor an all-sales denominator", () => {
  const input = setup(),
    second = structuredClone(input.groups[0]!);
  second.id = "g2";
  second.netSalesCents = 3600;
  second.choices[0]!.posId = "unknown";
  input.groups.push(second);
  const result = calculateRecipeSales(input);
  assert.equal(result.sales.netSales, 60);
  assert.equal(result.sales.averageNetSellingPrice, 15);
  assert.equal(result.priced.netSales, 24);
  assert.equal(result.priced.averageNetSellingPrice, 12);
  assert.equal(result.priced.totalIngredientCost, 9);
  assert.equal(result.priced.foodCostPct, 37.5);
  assert.equal(result.priced.netSalesCoveragePct, 40);
  assert.equal(result.priced.incompleteReceipts, 1);
});
function defaults() {
  const input = setup();
  input.recipes[0]!.sourceId = "936";
  input.recipes[0]!.name = "Classic Combo";
  input.recipes[0]!.components = [
    {
      id: "potatoes",
      name: "Potatoes",
      ingredientId: "potato",
      ingredientSourceId: "1093",
      childId: null,
      quantity: "12.6",
      unit: "oz",
      sourceQuantity: "12.6",
      sourceUnit: "oz",
    },
    {
      id: "fountain",
      name: "Fountain",
      ingredientId: null,
      childId: "prep",
      quantity: "1",
      unit: "20 OZ FOUNTAIN",
      sourceQuantity: "1",
      sourceUnit: "20 OZ FOUNTAIN",
    },
  ];
  input.recipes.push({
    id: "prep",
    sourceId: "2030",
    name: "FOUNTAIN DRINK - REGULAR",
    kind: "prep",
    components: [],
  });
  input.prices.set("root", {
    ...price(4.5),
    componentCosts: [
      { componentId: "potatoes", complete: true, cost: 0.5 },
      { componentId: "fountain", complete: true, cost: 1 },
    ],
  });
  input.mappings[0]!.recipeSourceId = "936";
  return input;
}
test("validated source defaults are removed once before selected choices are added", () => {
  const input = defaults();
  input.prices.set("side", price(1));
  input.prices.set("drink", price(1.5));
  const result = calculateRecipeSales(input);
  assert.equal(result.priced.totalIngredientCost, 11);
  assert.equal(
    result.breakdown
      .filter((row) => row.kind === "default_offset")
      .reduce((sum, row) => sum + row.knownCost, 0),
    -3,
  );
  assert.equal(
    result.breakdown.reduce((sum, row) => sum + row.knownCost, 0),
    11,
  );
});
test("known defaults remain without choices; altered signatures or unavailable offsets are incomplete", () => {
  const retained = defaults();
  retained.groups[0]!.choices = [];
  assert.equal(calculateRecipeSales(retained).priced.totalIngredientCost, 9);
  const changed = defaults();
  changed.recipes[0]!.components[0]!.sourceQuantity = "14";
  assert.equal(calculateRecipeSales(changed).priced.totalIngredientCost, null);
  const missing = defaults();
  missing.prices.get("root")!.componentCosts[0]!.complete = false;
  assert.equal(calculateRecipeSales(missing).priced.receipts, 0);
});
test("MOOYAH default rules never apply to another brand with the same source recipe number", () => {
  const input = defaults();
  input.groups[0]!.brandKey = "dunn_brothers";
  input.groups[0]!.choices = [];
  input.mappings.forEach((mapping) => (mapping.brandKey = "dunn_brothers"));
  assert.equal(calculateRecipeSales(input).priced.receipts, 0);
});
test("combos without validated defaults require observed side and drink", () => {
  const input = setup();
  input.groups[0]!.choices.pop();
  const result = calculateRecipeSales(input);
  assert.equal(result.priced.receipts, 0);
  assert.ok(
    result.gaps.some((row) => row.reason.includes("drink was not observed")),
  );
});
test("signed refunds reverse modeled usage and zero net units never produce a unit ratio or margin", () => {
  const input = setup(),
    refund = structuredClone(input.groups[0]!);
  refund.id = "refund";
  refund.signedQuantity = -2;
  refund.netSalesCents = -2000;
  refund.choices.forEach((choice) => (choice.signedQuantity = -2));
  input.groups.push(refund);
  const result = calculateRecipeSales(input);
  assert.equal(result.sales.signedUnits, 0);
  assert.equal(result.sales.averageNetSellingPrice, null);
  assert.equal(result.priced.totalIngredientCost, 0);
  assert.equal(result.priced.averageMealCost, null);
  assert.equal(result.priced.foodCostPct, null);
  assert.equal(result.priced.estimatedIngredientMargin, null);
});
test("wrong sign, duplicate physical journals, unmapped/stale IDs and other-store rows cannot create a complete meal", () => {
  const sign = setup();
  sign.groups[0]!.choices[0]!.signedQuantity = -2;
  assert.equal(calculateRecipeSales(sign).priced.receipts, 0);
  const duplicate = setup();
  duplicate.groups[0]!.choices.push({ ...duplicate.groups[0]!.choices[0]! });
  assert.equal(calculateRecipeSales(duplicate).priced.receipts, 0);
  const stale = setup();
  stale.recipes[0]!.definitionImportId = "new-definition";
  assert.equal(calculateRecipeSales(stale).sales.receipts, 0);
  const store = setup();
  store.groups[0]!.storeId = "other";
  assert.equal(calculateRecipeSales(store).sales.receipts, 0);
  const held = setup();
  held.mappings[0]!.identityHold = true;
  assert.equal(calculateRecipeSales(held).sales.receipts, 0);
});
test("no top-level sales gives null ASP; ignored customization rows never become extra ingredients", () => {
  const empty = setup();
  empty.groups = [];
  assert.equal(calculateRecipeSales(empty).sales.averageNetSellingPrice, null);
  const input = setup();
  input.groups[0]!.choices.push({
    posId: "cheese",
    name: "Extra Cheese",
    role: "customization" as "side",
    contextKey: "parent:424",
    signedQuantity: 99,
    journal: "99",
  });
  assert.equal(calculateRecipeSales(input).priced.totalIngredientCost, 9);
});
