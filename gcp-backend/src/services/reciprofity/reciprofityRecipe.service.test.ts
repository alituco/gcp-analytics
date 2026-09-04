import assert from "node:assert/strict";
import test from "node:test";

import type { ReciprofityRecipeGraphRecords } from "../../repositories/reciprofity.repo";
import {
  buildReciprofityRecipeTree,
  parseReciprofityRecipeTags,
  ReciprofityRecipeDataError,
  ReciprofityRecipeValidationError,
} from "./reciprofityRecipe.service";

function graphFixture(): ReciprofityRecipeGraphRecords {
  return {
    recipes: [
      {
        recipeId: "100",
        name: "Finished drink",
        recipeType: "Serving Recipe",
        category: "Beverages",
        sellsForAmount: "6.50",
        yieldCostAmount: "1.25",
        portionCostAmount: "1.25",
        marginFraction: "0.1923",
        pluCode: "100",
        allergensRaw: null,
        description: null,
        tags: ["current"],
        priceHistory: [],
      },
      {
        recipeId: "200",
        name: "Espresso prep",
        recipeType: "Prep Recipe",
        category: null,
        sellsForAmount: null,
        yieldCostAmount: "0.75",
        portionCostAmount: "0.75",
        marginFraction: null,
        pluCode: null,
        allergensRaw: null,
        description: null,
        tags: [],
        priceHistory: [],
      },
    ],
    components: [
      {
        lineId: "1002",
        ownerRecipeId: "100",
        position: 2,
        amountRaw: "2 fl oz",
        prep: null,
        componentType: "recipe",
        componentId: "200",
      },
      {
        lineId: "1001",
        ownerRecipeId: "100",
        position: 1,
        amountRaw: "1 ea",
        prep: null,
        componentType: "ingredient",
        componentId: "300",
      },
      {
        lineId: "2001",
        ownerRecipeId: "200",
        position: 1,
        amountRaw: "18 g",
        prep: "ground",
        componentType: "ingredient",
        componentId: "400",
      },
    ],
    ingredients: [
      {
        ingredientId: "300",
        name: "Cup",
        category: null,
        currentCostAmount: null,
        unitCostAmount: null,
        unitCostUnit: null,
        sellingUnit: null,
        vendorName: null,
        itemCode: null,
        primaryProductId: null,
      },
      {
        ingredientId: "400",
        name: "Coffee beans",
        category: null,
        currentCostAmount: "45.00",
        unitCostAmount: "0.50",
        unitCostUnit: "oz",
        sellingUnit: null,
        vendorName: "Coffee Vendor",
        itemCode: "ESP-1",
        primaryProductId: "500",
      },
    ],
    products: [
      {
        productId: "500",
        ingredientId: "400",
        name: "House espresso",
        vendorName: "Coffee Vendor",
        itemCode: "ESP-1",
        packDescription: "case",
        unitRaw: "5 lb",
        unitsPerPack: "2",
        asPurchasedPriceAmount: "45.00",
        preferred: true,
        usedInRecipe: true,
      },
      {
        productId: "501",
        ingredientId: "400",
        name: "Backup espresso",
        vendorName: "Backup Vendor",
        itemCode: "ESP-2",
        packDescription: "bag",
        unitRaw: "5 lb",
        unitsPerPack: "1",
        asPurchasedPriceAmount: "25.00",
        preferred: false,
        usedInRecipe: false,
      },
    ],
  };
}

test("builds ordered nested recipes and attaches every ingredient product", () => {
  const recipe = buildReciprofityRecipeTree({
    rootRecipeId: "100",
    graph: graphFixture(),
  });

  assert.equal(recipe.recipeId, "100");
  assert.deepEqual(
    recipe.components.map((component) => component.lineId),
    ["1001", "1002"],
  );

  const nested = recipe.components[1];
  assert.equal(nested.componentType, "recipe");
  if (nested.componentType !== "recipe") return;
  assert.equal(nested.recipe.recipeId, "200");
  assert.equal(nested.recipe.components[0]?.componentType, "ingredient");

  const beanLine = nested.recipe.components[0];
  if (!beanLine || beanLine.componentType !== "ingredient") return;
  assert.equal(beanLine.ingredient.name, "Coffee beans");
  assert.deepEqual(
    beanLine.ingredient.products.map((product) => product.productId),
    ["500", "501"],
  );
  assert.equal("ingredientId" in beanLine.ingredient.products[0], false);
});

test("fails closed when a future recipe graph contains a cycle", () => {
  const graph = graphFixture();
  graph.components.push({
    lineId: "2002",
    ownerRecipeId: "200",
    position: 2,
    amountRaw: "1 serving",
    prep: null,
    componentType: "recipe",
    componentId: "100",
  });

  assert.throws(
    () => buildReciprofityRecipeTree({ rootRecipeId: "100", graph }),
    (error: unknown) =>
      error instanceof ReciprofityRecipeDataError &&
      /cycle/.test(error.message),
  );
});

test("fails closed instead of silently truncating a graph past its limit", () => {
  const graph = graphFixture();
  graph.recipes.push({
    recipeId: "250",
    name: "Nested prep",
    recipeType: "Prep Recipe",
    category: null,
    sellsForAmount: null,
    yieldCostAmount: "0.25",
    portionCostAmount: "0.25",
    marginFraction: null,
    pluCode: null,
    allergensRaw: null,
    description: null,
    tags: [],
    priceHistory: [],
  });
  graph.components.push({
    lineId: "2002",
    ownerRecipeId: "200",
    position: 2,
    amountRaw: "1 serving",
    prep: null,
    componentType: "recipe",
    componentId: "250",
  });

  assert.throws(
    () =>
      buildReciprofityRecipeTree({
        rootRecipeId: "100",
        graph,
        maxDepth: 1,
      }),
    (error: unknown) =>
      error instanceof ReciprofityRecipeDataError &&
      /maximum depth/.test(error.message),
  );
});

test("validates and canonically orders the fixed recipe tags", () => {
  assert.deepEqual(
    parseReciprofityRecipeTags(["lto_winter", "current", "lto_spring"]),
    ["current", "lto_spring", "lto_winter"],
  );
  assert.deepEqual(parseReciprofityRecipeTags([]), []);
});

test("rejects invalid, duplicate, and mutually exclusive recipe tags", () => {
  for (const tags of [
    "current",
    ["future"],
    ["current", "current"],
    ["current", "archive_historic"],
  ]) {
    assert.throws(
      () => parseReciprofityRecipeTags(tags),
      (error: unknown) => error instanceof ReciprofityRecipeValidationError,
    );
  }
});
