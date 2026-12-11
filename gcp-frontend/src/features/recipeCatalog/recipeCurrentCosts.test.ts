import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CatalogRecipe, CatalogRecipeCostHistory } from "./types";

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = (module) => {
  module.exports = {};
};
const { CatalogRecipeDetail } =
  require("./CatalogRecipeDetail") as typeof import("./CatalogRecipeDetail");
if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
else delete require.extensions[".css"];

function renderRecipe(
  currentCosts?: CatalogRecipeCostHistory,
  overrides: Partial<CatalogRecipe> = {},
  canEdit = false,
) {
  const recipe: CatalogRecipe = {
    recipeId: "recipe",
    sourceId: "147",
    name: "Recipe",
    recipeType: "menu",
    category: null,
    componentCount: 0,
    components: [],
    source: { system: "workbook", fileName: null, importedAt: null },
    currentCosts,
    ...overrides,
  };
  return renderToStaticMarkup(
    React.createElement(CatalogRecipeDetail, {
      recipe,
      storeRoster: [
        {
          storeIdNum: 123,
          storeKey: "123",
          displayName: "Preview North",
          included: true,
          comp: true,
        },
        {
          storeIdNum: 124,
          storeKey: "124",
          displayName: "Preview South",
          included: false,
          comp: false,
        },
      ],
      recipeSummaries: new Map(),
      canEdit,
      onBack() {},
      onOpenRecipe() {},
      onOpenIngredient() {},
      onOpenProduct() {},
    }),
  );
}

test("a recipe opens with current pricing and purchasing stores before any monthly history is loaded", () => {
  const html = renderRecipe({
    year: null,
    basis: "latest_available_purchase_prices",
    scope: "listed_recipe_inputs",
    sourceLoaded: true,
    assumptions: [],
    stores: ["123:MOOYAH.123", "124:MOOYAH 124"],
    histories: [null, "123:MOOYAH.123", "124:MOOYAH 124"].map((storeId) => ({
      storeId,
      months: [],
      summary: {
        month: "2026-10",
        asOf: "2026-10-31",
        total: 2.5,
        knownSubtotal: 2.5,
        complete: true,
        pricedInputs: 1,
        requiredInputs: 1,
        storeCount: 1,
        missing: [],
        lines: [],
        componentCosts: [],
      },
    })),
  });
  assert.match(html, /\$2\.50/);
  assert.match(html, /value="store:123:MOOYAH\.123">Preview North \(123\)/);
  assert.doesNotMatch(html, /Preview South|124:MOOYAH/);
  assert.match(html, /aria-controls="recipe-cost-history"/);
  assert.match(html, /Cost over time/);
  assert.doesNotMatch(
    html,
    /Loading recipe cost history|Current purchase costs are unavailable/,
  );
});

test("older recipe details can still open the chart when current summary data is absent", () => {
  const html = renderRecipe();
  assert.match(html, /Current purchase costs are unavailable/);
  assert.match(html, /Cost over time/);
  assert.doesNotMatch(html, /Loading recipe cost history|\$0\.00/);
});

test("menu and prep recipes show only ingredients and cost history for viewers and editors", () => {
  for (const recipeType of ["menu", "prep"] as const) {
    for (const canEdit of [false, true]) {
      const html = renderRecipe(undefined, { recipeType }, canEdit);
      const nav = html.match(
        /<nav\b[^>]*aria-label="Recipe detail"[^>]*>([\s\S]*?)<\/nav>/,
      )?.[1];
      assert.ok(nav);
      assert.deepEqual(
        Array.from(
          nav.matchAll(/<button\b[^>]*>([^<]+)<\/button>/g),
          ([, label]) => label,
        ),
        ["What’s in it", "Cost over time"],
      );
    }
  }
});

test("an open onion portion shows the workbook amount, links to the measurement, and withholds the total", () => {
  const history: CatalogRecipeCostHistory = {
    year: null,
    asOf: "2026-05-30",
    definitionDate: "2026-12-02",
    basis: "latest_available_purchase_prices",
    scope: "listed_recipe_inputs",
    sourceLoaded: true,
    assumptions: [],
    stores: [],
    histories: [
      {
        storeId: null,
        months: [],
        summary: {
          month: "2026-05",
          asOf: "2026-05-30",
          total: null,
          knownSubtotal: 1.2,
          complete: false,
          pricedInputs: 1,
          requiredInputs: 2,
          storeCount: 1,
          missing: [],
          lines: [],
          componentCosts: [
            {
              componentId: "onion",
              cost: null,
              knownSubtotal: null,
              complete: false,
              missingReason: "Portion measurement needed",
              portionReview: { recipeId: "recipe", componentId: "onion" },
            },
          ],
        },
      },
    ],
  };
  const overrides: Partial<CatalogRecipe> = {
    components: [
      {
        componentId: "onion",
        position: 1,
        componentType: "recipe",
        quantity: "2",
        unit: "1/6 PAN",
        recipe: {
          recipeId: "prep",
          sourceId: "2043",
          recipeType: "prep",
          name: "GRILLED ONION",
        },
      },
    ],
    cost: {
      lines: [
        {
          componentId: "onion",
          quantity: "1",
          unit: "oz",
          cost: "0.03",
          assumptionBased: true,
          assumptions: ["Estimated topping"],
        },
      ],
    } as CatalogRecipe["cost"],
  };
  const html = renderRecipe(history, overrides, true);
  assert.match(html, /2 × 1\/6 PAN/);
  assert.match(html, /Known subtotal/);
  assert.match(html, /\$1\.20/);
  assert.match(html, /Portion measurement needed/);
  assert.match(html, /Enter measurement/);
  assert.match(html, /effectiveDate=2026-12-02/);
  assert.match(html, /componentId=onion/);
  assert.doesNotMatch(
    html,
    /\$0\.03|Costed as|Ops pending|effectiveDate=2026-05-30/,
  );
  assert.match(renderRecipe(history, overrides), /View measurement/);
  const cost = history.histories[0].summary.componentCosts[0];
  cost.portionReview = {
    recipeId: "prep",
    componentId: "nested",
    flagId: "prep_yield:prep",
  };
  const nested = renderRecipe(history, overrides);
  assert.match(nested, /Finished batch yield needed/);
  assert.match(nested, /flagId=prep_yield%3Aprep/);
  assert.doesNotMatch(nested, /componentId=onion/);
});

test("an accepted drink average displays a price without prompting Ops", () => {
  const html = renderRecipe(
    {
      year: null,
      basis: "latest_available_purchase_prices",
      scope: "listed_recipe_inputs",
      sourceLoaded: true,
      assumptions: [],
      stores: [],
      histories: [
        {
          storeId: null,
          months: [],
          summary: {
            month: "2026-05",
            asOf: "2026-05-30",
            total: 0.48,
            knownSubtotal: 0.48,
            complete: true,
            pricedInputs: 1,
            requiredInputs: 1,
            storeCount: 1,
            missing: [],
            lines: [],
            componentCosts: [
              {
                componentId: "drink",
                cost: 0.48,
                knownSubtotal: 0.48,
                complete: true,
                recipeQuantity: "24",
                recipeUnit: "fl oz",
                assumptions: ["Includes refills"],
                opsConfirmations: [
                  "Ops confirmed",
                  "Ops confirmed: Farmers Punch batch yields 304 fl oz.",
                ],
              },
            ],
          },
        },
      ],
    },
    {
      components: [
        {
          componentId: "drink",
          componentType: "recipe",
          position: 1,
          quantity: "1",
          unit: "BATCH",
          recipe: {
            recipeId: "tractor",
            sourceId: "2058",
            name: "Tractor",
            recipeType: "prep",
          },
        },
      ],
    },
  );
  assert.match(html, /24 fl oz/);
  assert.doesNotMatch(
    html,
    /Measurement details|Farmers Punch batch yields|Ops confirmed|View confirmation/i,
  );
  assert.match(html, /\$0\.48/);
  assert.doesNotMatch(
    html,
    /Ops pending|Uses estimates|Enter measurement|View measurement|Known subtotal/,
  );
});
