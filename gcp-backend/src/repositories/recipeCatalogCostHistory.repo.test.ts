import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import {
  catalogCostHistories,
  currentRecipeSummary,
  getCatalogRecipeCostHistory,
  getCatalogRecipeCurrentCost,
  loadRecipePriceContext,
  loadViewerContext,
  summarizeCatalogPrices,
  getCatalogLatestRecipeCosts,
  getCatalogMealRecipePrices,
  previewCatalogRecipeCost,
} from "./recipeCatalogCostHistory.repo";
import { contextAfterFlagAnswer } from "./recipeFlagCostPreview.repo";
import { loadViewerStoreRoster } from "./recipeViewerStoreRoster";
import {
  costGraphAt,
  type CostRecipeRow,
} from "../services/recipeCatalog/costing/recipeDefinitionTimeline";
import type { RecipeFlag } from "../services/recipeCatalog/costing/recipeFlags";
import tractor from "../services/recipeCatalog/rules/drinks/tractorServingEstimate.v1.json";

async function batchedHistories(
  date: string,
  db: Pick<typeof pool, "query"> = pool,
) {
  const entries = [];
  for await (const { recipeId, history } of catalogCostHistories(
    "mooyah",
    date,
    db,
  ))
    entries.push([recipeId, history] as const);
  return new Map(entries);
}

function rosterFixture(sql: string, keys: string[]) {
  if (
    sql.includes(
      "SELECT DISTINCT o.store_id FROM recipe_catalog.purchase_observations",
    )
  )
    return { rows: keys.map((store_id) => ({ store_id })) };
  if (sql.includes("JOIN public.mooyah_plum_franchisees"))
    return {
      rows: keys.map((storeKey) => ({
        storeKey,
        displayName: storeKey,
        included: true,
      })),
    };
  if (sql.includes("FROM recipe_catalog.purchase_store_aliases"))
    return { rows: [] };
  return null;
}

test("recipe pricing follows the activated Daily Sales roster and resolves confirmed invoice aliases", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("JOIN public.mooyah_plum_franchisees")) {
      return {
        rows: [
          { storeKey: "356", displayName: "Rockwall TX", included: true },
          {
            storeKey: "332",
            displayName: "Mooyah #332 Wellington",
            included: false,
          },
        ],
      };
    }
    assert.match(sql, /FROM recipe_catalog\.purchase_store_aliases/);
    return {
      rows: [
        {
          invoice_store_id: "267887:MOOYAH BURGERS #356 ROCKWALL",
          plum_store_key: "356",
        },
        {
          invoice_store_id: "722738867:MOOYAH WELLINGTON",
          plum_store_key: "332",
        },
      ],
    };
  });
  const roster = await loadViewerStoreRoster("mooyah");
  assert.ok(roster);
  assert.deepEqual(roster.costLocations, [
    { locationId: "356", name: "Rockwall TX (356)" },
  ]);
  assert.deepEqual(
    roster.purchases([
      { store_id: "267887:MOOYAH BURGERS #356 ROCKWALL", spend: "120.00" },
      { store_id: "722738867:MOOYAH WELLINGTON", spend: "14.00" },
    ]),
    [{ store_id: "356", spend: "120.00" }],
  );
});

function isMeasurementLookup(sql: string) {
  return (
    sql.includes("FROM recipe_catalog.ingredient_measurements") ||
    sql.includes("FROM recipe_catalog.recipe_unit_conversions") ||
    sql.includes("FROM recipe_catalog.prep_batch_measurements")
  );
}

test("the viewer list scopes raw purchases to activated stores, preserving aliases and the as-of cutoff on one client", async (t) => {
  t.mock.method(pool, "query", async () => assert.fail("escaped transaction"));
  const sourceIds = ["annual", "incremental"];
  const activeIds = ["00356:Rockwall", "alias:Rockwall"];
  const excludedId = "356:excluded alias";
  const date = "2026-05-01";
  let reads = 0;
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes("JOIN public.mooyah_plum_franchisees"))
      return {
        rows: [
          { storeKey: "356", displayName: "Rockwall", included: true },
          { storeKey: "332", displayName: "Wellington", included: false },
          { storeKey: "111", displayName: "No invoices", included: true },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_store_aliases"))
      return {
        rows: [
          { invoice_store_id: activeIds[1], plum_store_key: "356" },
          { invoice_store_id: excludedId, plum_store_key: "332" },
        ],
      };
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "r",
            sourceId: "r",
            name: "Recipe",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Input",
                ingredientId: "i",
                quantity: "1",
                unit: "lb",
                childId: null,
              },
            ],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: sourceIds.map((id) => ({
          id,
          year: 2026,
          source_start: "2026-01-01",
          source_end: "2026-12-31",
        })),
      };
    if (sql.includes("SELECT DISTINCT o.store_id")) {
      assert.deepEqual(params, ["mooyah", sourceIds]);
      return {
        rows: [...activeIds, excludedId, "332", "999"].map((store_id) => ({
          store_id,
        })),
      };
    }
    reads++;
    assert.deepEqual(params, ["mooyah", sourceIds, ["i"], date, activeIds]);
    assert.equal(sql.match(/o\.store_id=ANY\(\$5::text\[\]\)/g)?.length, 4);
    assert.match(sql, /o\.purchase_date <= \$4::date/);
    assert.match(
      sql,
      /PARTITION BY o\.ingredient_id,o\.product_id,o\.store_id/,
    );
    return {
      rows: activeIds.map((store_id, i) => ({
        ingredient_id: "i",
        product_id: "p",
        store_id,
        pack: "1 x 1 LB",
        date,
        month: "2026-05",
        spend: i ? "8" : "4",
        cases: "1",
      })),
    };
  };
  const db = { query } as unknown as Pick<typeof pool, "query">;
  const viewer = await loadViewerContext(
    "mooyah",
    undefined,
    undefined,
    undefined,
    { kind: "current", date },
    db,
  );
  assert.deepEqual(
    viewer.context?.purchases.map((r) => r.store_id),
    ["356", "356"],
  );
  assert.equal(summarizeCatalogPrices(viewer).costs.get("r")?.total, "6");
  assert.equal(
    summarizeCatalogPrices(viewer, "356").costs.get("r")?.total,
    "6",
  );
  assert.equal(
    summarizeCatalogPrices(viewer, "111").costs.get("r")?.total,
    null,
  );
  assert.equal(reads, 1);
});

test("excluded stores cannot supply prices but their presence still allows dated measurements after the last invoice", async (t) => {
  const date = "2026-10-12";
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("SELECT DISTINCT o.store_id"))
      return { rows: [{ store_id: "hidden" }] };
    const fixture = rosterFixture(sql, ["open"]);
    if (fixture) return fixture;
    if (sql.includes("FROM recipe_catalog.ingredient_measurements"))
      return {
        rows: [
          {
            ingredientId: "i",
            productId: "p",
            purchaseUnit: "fl_oz",
            weightOz: 2,
            effectiveDate: date,
          },
        ],
      };
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "r",
            historyRoots: ["r"],
            sourceId: "r",
            name: "Item",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Input",
                ingredientId: "i",
                quantity: "1",
                unit: "lb",
                childId: null,
              },
            ],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "a",
            year: 2026,
            source_start: "2026-08-01",
            source_end: "2026-08-31",
          },
        ],
      };
    if (sql.includes("o.store_id=ANY")) return { rows: [] };
    return {
      rows: [
        {
          ingredient_id: "i",
          product_id: "p",
          store_id: "hidden",
          date: "2026-08-10",
          pack: "1 x 1 LB",
          cases: "1",
          spend: "1",
        },
      ],
    };
  });
  const result = await getCatalogLatestRecipeCosts(
    "mooyah",
    undefined,
    undefined,
    date,
  );
  assert.equal(result.asOf, date);
  assert.equal(result.costs.get("r")?.total, null);
  const history = (await batchedHistories(date)).get("r");
  assert.ok(history);
  assert.equal(history.asOf, date);
  assert.equal(history.histories[0].summary.total, null);
});

test("unknown recipe does not query purchasing data", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    calls++;
    assert.deepEqual(params, ["mooyah", "missing"]);
    assert.match(sql, /r.brand_key=\$1 AND r.id=\$2/);
    assert.match(sql, /i.status='active'/);
    return { rows: [] };
  });
  assert.equal(await getCatalogRecipeCostHistory("mooyah", "missing"), null);
  assert.equal(calls, 1);
});

test("an effective measured weight prices preview, list, detail, monthly history and sold meals from carried-forward purchases", async (t) => {
  const component = {
    id: "line",
    name: "Mayonnaise",
    ingredientId: "mayo",
    childId: null,
    quantity: "8",
    unit: "oz",
    sourceQuantity: "8",
    sourceUnit: "oz",
  };
  const definition = {
    name: "Sauce",
    kind: "menu" as const,
    batchYieldOz: null,
    lines: [
      {
        ingredientId: "mayo",
        subRecipeId: null,
        sourceComponentId: "line",
        quantity: 8,
        unit: "oz",
      },
    ],
  };
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["A", "B"]);
    if (roster) return roster;
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "sauce",
            sourceId: "sauce",
            name: "Sauce",
            kind: "menu",
            components: [component],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.ingredients i"))
      return { rows: [{ id: "mayo", name: "Mayonnaise", sourceId: "mayo" }] };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2025,
            source_start: "2025-01-01",
            source_end: "2025-01-31",
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.recipe_unit_conversions"))
      return { rows: [] };
    if (sql.includes("FROM recipe_catalog.ingredient_measurements")) {
      assert.deepEqual(params, ["mooyah", ["mayo"]]);
      return {
        rows: [
          {
            ingredientId: "mayo",
            productId: "1",
            purchaseUnit: "fl_oz",
            weightOz: 99,
            effectiveDate: "2099-01-01",
          },
          {
            ingredientId: "mayo",
            productId: "1",
            purchaseUnit: "fl_oz",
            weightOz: 2,
            effectiveDate: "2025-03-10",
          },
          {
            ingredientId: "mayo",
            productId: "1",
            purchaseUnit: "fl_oz",
            weightOz: 1,
            effectiveDate: "2025-02-10",
          },
        ],
      };
    }
    assert.match(sql, /FROM recipe_catalog.purchase_observations o/);
    assert.match(sql, /product\.name,' \(',product\.supplier,' ',product\.sku/);
    return {
      rows: [
        {
          ingredient_id: "mayo",
          product_id: "1",
          product_name: "Extra heavy (Sysco 1)",
          month: "2025-01",
          date: "2025-01-19",
          store_id: "A:MOOYAH A",
          pack: "1 x 1 GAL",
          spend: "64",
          cases: "1",
        },
        {
          ingredient_id: "mayo",
          product_id: "1",
          product_name: "Extra heavy (Sysco 1)",
          month: "2025-01",
          date: "2025-01-19",
          store_id: "outside:MOOYAH outside",
          pack: "1 x 1 GAL",
          spend: "500",
          cases: "1",
        },
        {
          ingredient_id: "mayo",
          product_id: "2",
          product_name: "Extra heavy (Sysco 2)",
          month: "2025-01",
          date: "2025-01-20",
          store_id: "B",
          pack: "1 x 1 GAL",
          spend: "512",
          cases: "1",
        },
      ],
    };
  });
  const preview = (date: string) =>
    previewCatalogRecipeCost("mooyah", definition, date, "sauce");
  const beforePrice = await preview("2025-01-17");
  assert.deepEqual(beforePrice.lines[0].measurementOptions, []);
  assert.equal(beforePrice.pendingCount, 1);
  const beforeMeasure = await preview("2025-02-09");
  assert.equal(beforeMeasure.total, null);
  assert.deepEqual(
    beforeMeasure.lines[0].measurementOptions.map((o) => [
      o.productId,
      o.weightOz,
    ]),
    [
      ["1", null],
      ["2", null],
    ],
  );
  assert.equal((await preview("2025-02-10")).total, 4);
  const corrected = await preview("2025-03-10");
  assert.equal(corrected.lines[0].priceEnd, "2025-01-19");
  assert.deepEqual(
    corrected.lines[0].measurementOptions.map((o) => [
      o.productName,
      o.weightOz,
    ]),
    [
      ["Extra heavy (Sysco 1)", 2],
      ["Extra heavy (Sysco 2)", null],
    ],
  );
  assert.equal(corrected.total, 2);
  const history = (await getCatalogRecipeCostHistory("mooyah", "sauce"))!;
  const list = await getCatalogLatestRecipeCosts("mooyah");
  const sold = await getCatalogMealRecipePrices("mooyah", ["sauce"]);
  assert.equal(history.histories[0].summary.total, corrected.total);
  assert.deepEqual(
    history.histories[0].months.slice(0, 3).map((m) => m.total),
    [null, 4, 2],
  );
  assert.equal(Number(list.costs.get("sauce")?.total), corrected.total);
  assert.equal(sold.prices.get("sauce")?.total, corrected.total);
  assert.equal(sold.purchaseEnd, "2025-01-31");
  const otherStore = await getCatalogLatestRecipeCosts("mooyah", "B");
  assert.equal(otherStore.costs.get("sauce")?.total, null);
});

test("one dated item conversion scales workbook portions in the list, editor and history", async (t) => {
  const uses = [
    ["burger", "0.25"],
    ["catering", "1.25"],
    ["prep", "2"],
  ];
  const recipes = uses.map(([id, quantity]) => ({
    id,
    sourceId: id,
    name: id,
    kind: id === "prep" ? "prep" : "menu",
    components: [
      {
        id: id + "-line",
        ingredientId: "avocado",
        childId: null,
        name: "Avocado",
        sourceQuantity: quantity,
        quantity,
        sourceUnit: "ea",
        unit: "ea",
      },
    ],
  }));
  const conversion = (effectiveDate: string, quantity: number) => ({
    ingredientId: "avocado",
    sourceUnit: "ea",
    purchaseUnit: "oz",
    quantity,
    effectiveDate,
  });
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, ["1"]);
    if (roster) return roster;
    if (sql.includes("WITH RECURSIVE")) return { rows: recipes };
    if (sql.includes("FROM recipe_catalog.recipe_unit_conversions"))
      return {
        rows: [
          conversion("2025-03-15", 8),
          conversion("2025-02-10", 6),
          conversion("2099-01-01", 99),
        ],
      };
    if (sql.includes("FROM recipe_catalog.ingredient_measurements"))
      return { rows: [] };
    if (sql.includes("FROM recipe_catalog.ingredients i"))
      return { rows: [{ id: "avocado", name: "Avocado" }] };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2025,
            source_start: "2025-01-01",
            source_end: "2025-01-31",
          },
        ],
      };
    assert.match(sql, /FROM recipe_catalog.purchase_observations o/);
    return {
      rows: [
        {
          ingredient_id: "avocado",
          product_id: "fruit",
          store_id: "1",
          date: "2025-01-02",
          month: "2025-01",
          pack: "1 x 1 LB",
          spend: "16",
          cases: "1",
        },
      ],
    };
  });
  const list = await getCatalogLatestRecipeCosts("mooyah", undefined, 2025);
  assert.deepEqual(
    uses.map(([id]) => Number(list.costs.get(id)?.total)),
    [2, 10, 16],
  );
  const detail = await getCatalogRecipeCurrentCost("mooyah", "burger", 2025);
  assert.equal(detail?.histories[0].summary.total, 2);
  const history = await getCatalogRecipeCostHistory("mooyah", "burger", 2025);
  assert.deepEqual(
    history?.histories[0].months.slice(0, 3).map((m) => m.total),
    [null, 1.5, 2],
  );
  const line = {
    ingredientId: "avocado",
    subRecipeId: null,
    sourceComponentId: "burger-line",
    quantity: 0.25,
    unit: "ea",
  };
  const definition = {
    name: "burger",
    kind: "menu" as const,
    batchYieldOz: null,
    lines: [line],
  };
  const before = await previewCatalogRecipeCost(
    "mooyah",
    definition,
    "2025-02-09",
    "burger",
  );
  const onDate = await previewCatalogRecipeCost(
    "mooyah",
    definition,
    "2025-02-10",
    "burger",
  );
  assert.equal(before.total, null);
  assert.equal(onDate.total, 1.5);
});

test("dated prep Batch measurements flow through menu, editor, cost history and list", async (t) => {
  const menus = [
    ["sauce-order", "2"],
    ["burger-order", "1"],
  ].map(([id, count]) => ({
    id,
    sourceId: id,
    name: id,
    kind: "menu",
    components: [
      {
        id: id + "-line",
        name: "Sauce",
        ingredientId: null,
        childId: "sauce",
        quantity: count,
        unit: "Batch",
        sourceQuantity: count,
        sourceUnit: "Batch",
      },
    ],
  }));
  const mayo = {
    id: "mayo-line",
    name: "Mayo",
    ingredientId: "mayo",
    childId: null,
    quantity: "8",
    unit: "fl oz",
    sourceQuantity: "8",
    sourceUnit: "fl oz",
  };
  const prep = {
    id: "sauce",
    sourceId: "sauce",
    name: "Sauce",
    kind: "prep",
    components: [mayo],
    versions: [
      {
        effectiveDate: "2025-04-10",
        baseline: false,
        name: "Sauce",
        kind: "prep",
        batchYieldOz: null,
        batchYieldFlOz: 4,
        components: [mayo],
      },
    ],
  };
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (sql.includes("WITH RECURSIVE")) return { rows: [...menus, prep] };
    if (sql.includes("FROM recipe_catalog.prep_batch_measurements")) {
      assert.deepEqual(params, ["mooyah", ["sauce"]]);
      return {
        rows: [
          {
            prepId: "sauce",
            unit: "fl oz",
            quantity: 1.5,
            effectiveDate: "2025-03-01",
          },
          {
            prepId: "sauce",
            unit: "batch",
            quantity: 1,
            effectiveDate: "2025-02-03",
          },
          {
            prepId: "sauce",
            unit: "fl oz",
            quantity: 99,
            effectiveDate: "2099-01-01",
          },
        ],
      };
    }
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2025,
            source_start: "2025-01-01",
            source_end: "2025-01-31",
          },
        ],
      };
    assert.match(sql, /FROM recipe_catalog.purchase_observations o/);
    return {
      rows: [
        {
          ingredient_id: "mayo",
          product_id: "mayo-product",
          month: "2025-01",
          date: "2025-01-01",
          store_id: "A",
          pack: "1 x 1 GAL",
          cases: "1",
          spend: "128",
        },
      ],
    };
  });
  // The $8 prep yields 4 fl oz throughout. The March workbook mapping changes
  // the portion from one whole batch to 1.5 fl oz per workbook Batch.
  const list = await getCatalogLatestRecipeCosts("mooyah", undefined, 2025);
  assert.deepEqual(
    menus.map((m) => Number(list.costs.get(m.id)?.total)),
    [6, 3],
  );
  const detail = await getCatalogRecipeCurrentCost(
    "mooyah",
    "sauce-order",
    2025,
  );
  assert.equal(detail?.histories[0].summary.total, 6);
  assert.equal(
    detail?.histories[0].summary.componentCosts[0].recipeQuantity,
    "3",
  );
  const history = await getCatalogRecipeCostHistory(
    "mooyah",
    "sauce-order",
    2025,
  );
  assert.deepEqual(
    history?.histories[0].months.slice(0, 4).map((m) => m.total),
    [16, 16, 6, 6],
  );
  const definition = {
    name: "Order",
    kind: "menu" as const,
    batchYieldOz: null,
    lines: [
      {
        ingredientId: null,
        subRecipeId: "sauce",
        sourceComponentId: "sauce-order-line",
        quantity: 2,
        unit: "Batch",
      },
    ],
  };
  const preview = (date: string) =>
    previewCatalogRecipeCost("mooyah", definition, date, "sauce-order");
  assert.equal((await preview("2025-02-02")).total, 16);
  assert.equal((await preview("2025-02-03")).total, 16);
  assert.equal((await preview("2025-03-01")).total, 6);
  assert.equal((await preview("2025-04-10")).total, 6);
});

test("saved good product matches clear only mapping assumptions consistently across list, detail and sold-meal prices", async (t) => {
  let decision: "good" | "unsure" | null = null;
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "recipe",
            sourceId: "test",
            name: "Bun",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Potato dough ball",
                quantity: "1",
                unit: "ea",
                ingredientId: "bun",
                ingredientSourceId: "1037",
                childId: null,
              },
            ],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    assert.match(
      sql,
      /LEFT JOIN recipe_catalog\.product_match_reviews reviewed ON reviewed\.brand_key=link\.brand_key/,
    );
    assert.match(
      sql,
      /reviewed\.ingredient_id=link\.ingredient_id AND reviewed\.product_id=link\.product_id/,
    );
    assert.match(sql, /reviewed\.decision AS review_decision/);
    assert.match(sql, /review\.decision='bad'/);
    return {
      rows: [
        {
          ingredient_id: "bun",
          product_id: "bun-product",
          month: "2026-05",
          date: "2026-05-30",
          store_id: "A",
          pack: "240 x 2.4 OZ",
          costing_pack: "240 x 1 EA",
          conversion_reason:
            "Source pack explicitly counts individual pieces; no yield or density assumption.",
          spend: "43.49",
          cases: "1",
          match_kind: "ingredient_equivalent",
          review_decision: decision,
        },
      ],
    };
  });
  for (decision of [null, "unsure", "good"] as const) {
    const list = await getCatalogLatestRecipeCosts("mooyah");
    const detail = await getCatalogRecipeCostHistory("mooyah", "recipe");
    const meals = await getCatalogMealRecipePrices("mooyah", ["recipe"]);
    const summary = detail!.histories[0].summary;
    const expectedAssumptions =
      decision === "good"
        ? []
        : ["Ingredient equivalents used; Operations review pending"];
    assert.deepEqual(summary.assumptions, expectedAssumptions);
    assert.deepEqual(
      summary.componentCosts[0].assumptions,
      expectedAssumptions,
    );
    assert.deepEqual(
      meals.prices.get("recipe")!.assumptions,
      expectedAssumptions,
    );
    assert.deepEqual(
      summary.opsConfirmations,
      [],
      "user match approval is not an Ops confirmation",
    );
    assert.deepEqual(meals.prices.get("recipe")!.opsConfirmations, []);
    assert.equal(
      list.costs.get("recipe")!.assumptionBased,
      decision !== "good",
    );
    assert.equal(
      list.costs.get("recipe")!.status,
      decision === "good" ? "good_estimate" : "needs_information",
    );
    assert.equal(Number(list.costs.get("recipe")!.total), summary.total);
    assert.equal(meals.prices.get("recipe")!.total, summary.total);
    assert.ok(
      Math.abs(summary.total! - 43.49 / 240) < 1e-10,
      "approval never changes pack math or price",
    );
  }
});

test("approving a product match leaves its unmeasured density, drained yield, or recipe portion pending", async (t) => {
  const definitions = ["density", "drained", "portion"].map((id) => ({
    id,
    sourceId: `test-${id}`,
    name: id,
    kind: "menu",
    components: [
      {
        id: `${id}-line`,
        name: id,
        quantity: "1",
        unit: "oz",
        ingredientId: id,
        childId: null,
        ...(id === "portion"
          ? {
              evidence: {
                assumptionBased: true,
                acceptedQuantity: { id: "unconfirmed-portion" },
                assumptionLabel:
                  "Assumption — Ops pending: estimated serving portion",
              },
            }
          : {}),
      },
    ],
  }));
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("WITH RECURSIVE")) return { rows: definitions };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    return {
      rows: definitions.map(({ id }) => ({
        ingredient_id: id,
        product_id: id,
        month: "2026-05",
        date: "2026-05-30",
        store_id: "A",
        pack: id === "portion" ? "1 x 100 OZ" : "1 x 1 GAL",
        costing_pack: "1 x 100 OZ",
        spend: "10",
        cases: "1",
        match_kind: "ingredient_equivalent",
        review_decision: "good",
        conversion_reason:
          id === "density"
            ? "Assumption — Ops pending: liquid mix density"
            : id === "drained"
              ? "Assumption — Ops pending: drained usable weight"
              : "Source explicit pack count",
      })),
    };
  });
  const list = await getCatalogLatestRecipeCosts("mooyah");
  const meals = await getCatalogMealRecipePrices(
    "mooyah",
    definitions.map((r) => r.id),
  );
  for (const id of ["density", "drained", "portion"]) {
    const price = meals.prices.get(id)!;
    const summary = list.costs.get(id)!;
    assert.equal(summary.complete, false);
    assert.equal(summary.total, null);
    assert.equal(price.total, null);
    assert.equal(price.knownSubtotal, null);
    assert.deepEqual(price.opsConfirmations, []);
    const line = price.componentCosts[0];
    assert.equal(
      line.missingReason,
      id === "portion"
        ? "Portion measurement needed"
        : "Portion conversion needed",
    );
    assert.equal(line.portionReview?.recipeId, id);
    assert.equal(line.portionReview?.componentId, `${id}-line`);
  }
});
test("history restricts prices to active import and approved ingredient links, preserving monthly store totals", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["141"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    calls++;
    assert.equal(params[0], "mooyah");
    if (calls === 1)
      return {
        rows: [
          {
            id: "recipe",
            sourceId: "1",
            name: "Test",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Input",
                quantity: "16",
                unit: "oz",
                ingredientId: "input",
                childId: null,
              },
            ],
          },
        ],
      };
    if (calls === 2) {
      assert.match(sql, /status='active' AND year=\$2/);
      return { rows: [{ id: "active" }] };
    }
    assert.deepEqual(params, ["mooyah", ["active"], ["input"]]);
    assert.equal(
      sql.match(/scoped_link\.ingredient_id=ANY\(\$3::uuid\[\]\)/g)?.length,
      3,
    );
    assert.match(sql, /recipe_catalog\.itrade_case_quantity\(/);
    assert.doesNotMatch(
      sql,
      /recipe_catalog\.itrade_format_prices|latest_rows AS MATERIALIZED|o\.store_id=ANY/,
    );
    assert.match(sql, /source_data->'links'->0->>'costingPack'/);
    assert.match(sql, /source_data->'links'->0->>'conversionReason'/);
    assert.match(sql, /link.mapping_status IN \('accepted','source_match'\)/);
    assert.match(sql, /FROM recipe_catalog\.product_match_reviews review/);
    assert.match(sql, /review\.ingredient_id=link\.ingredient_id/);
    assert.match(sql, /review\.product_id=link\.product_id/);
    assert.match(sql, /review\.decision='bad'/);
    assert.match(sql, /o.status='eligible' OR/);
    return {
      rows: [
        {
          ingredient_id: "input",
          month: "2025-01",
          store_id: "141",
          pack: "2 x 5 LB",
          spend: "40",
          cases: "1",
        },
      ],
    };
  });
  const result = await getCatalogRecipeCostHistory("mooyah", "recipe", 2025);
  assert.equal(result?.histories[0].months[0].total, 4);
  assert.deepEqual(result?.stores, ["141"]);
});

test("a rejected price is removed from list, detail and monthly history while another product still prices the ingredient", async (t) => {
  let rejected = false;
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, ["141"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "recipe",
            sourceId: "test",
            name: "Test",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Input",
                quantity: "16",
                unit: "oz",
                ingredientId: "ingredient",
                childId: null,
              },
            ],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    assert.match(
      sql,
      /NOT EXISTS \([\s\S]*product_match_reviews[\s\S]*review\.decision='bad'/,
    );
    const purchases = [
      {
        ingredient_id: "ingredient",
        product_id: "good",
        date: "2026-01-10",
        month: "2026-01",
        store_id: "141",
        pack: "1 x 10 LB",
        spend: "10",
        cases: "1",
      },
      {
        ingredient_id: "ingredient",
        product_id: "wrong",
        date: "2026-01-10",
        month: "2026-01",
        store_id: "141",
        pack: "1 x 10 LB",
        spend: "100",
        cases: "1",
      },
    ];
    return {
      rows: purchases.filter((row) => !rejected || row.product_id !== "wrong"),
    };
  });
  const before = await getCatalogLatestRecipeCosts("mooyah");
  assert.equal(Number(before.costs.get("recipe")?.total), 5.5);
  rejected = true;
  const after = await getCatalogLatestRecipeCosts("mooyah");
  const history = await getCatalogRecipeCostHistory("mooyah", "recipe");
  assert.equal(Number(after.costs.get("recipe")?.total), 1);
  assert.equal(history?.histories[0].summary.total, 1);
  assert.equal(history?.histories[0].months[0].total, 1);
  rejected = false;
  const restored = await getCatalogLatestRecipeCosts("mooyah");
  assert.equal(Number(restored.costs.get("recipe")?.total), 5.5);
});

test("a recipe with no remaining purchases is incomplete instead of falling back to a saved cost", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, []);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "recipe",
            sourceId: "test",
            name: "Test",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Input",
                quantity: "16",
                unit: "oz",
                ingredientId: "ingredient",
                childId: null,
              },
            ],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    assert.match(sql, /review\.decision='bad'/);
    return { rows: [] };
  });
  const result = await getCatalogLatestRecipeCosts("mooyah");
  const cost = result.costs.get("recipe");
  assert.equal(cost?.complete, false);
  assert.equal(cost?.total, null);
  assert.equal(cost?.pricedInputs, 0);
  assert.equal(cost?.requiredInputs, 1);
});

test("recipe list latest costs share one 2025 graph/purchase load and ignore saved prices", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    calls++;
    assert.equal(params[0], "mooyah");
    if (calls === 1) {
      assert.match(sql, /WITH RECURSIVE/);
      assert.doesNotMatch(sql, /line\.cost[,)]|cost\.total_cost/);
      return {
        rows: ["one", "two"].map((id) => ({
          id,
          sourceId: id,
          name: id,
          kind: "menu",
          components: [
            {
              id: `${id}-line`,
              name: "Beef",
              quantity: "16",
              unit: "oz",
              ingredientId: "beef",
              childId: null,
            },
          ],
        })),
      };
    }
    if (calls === 2) {
      assert.match(sql, /status='active' AND year=\$2/);
      return {
        rows: [
          {
            id: "2025-import",
            source_start: "2025-01-01",
            source_end: "2025-12-31",
          },
        ],
      };
    }
    assert.equal(calls, 3);
    assert.match(sql, /o.product_id/);
    assert.match(
      sql,
      /GROUP BY link.ingredient_id,o.product_id,o.purchase_date,o.store_id,o.pack/,
    );
    assert.match(
      sql,
      /purchase_date >= GREATEST\(imported.source_start,make_date\(imported.year,1,1\)\)/,
    );
    assert.match(
      sql,
      /purchase_date <= LEAST\(imported.source_end,make_date\(imported.year,12,31\)\)/,
    );
    return {
      rows: [
        {
          ingredient_id: "beef",
          month: "2025-01",
          store_id: "A",
          pack: "1 x 10 LB",
          spend: "40",
          cases: "1",
        },
      ],
    };
  });
  const result = await getCatalogLatestRecipeCosts("mooyah", undefined, 2025);
  assert.equal(calls, 3);
  assert.equal(result.selectedLocationId, null);
  assert.equal(result.costs.size, 2);
  assert.equal(result.costs.get("one")?.total, "4");
  assert.equal(result.costs.get("two")?.total, "4");
  assert.equal(result.costs.get("one")?.year, 2025);
  assert.equal(result.costs.get("one")?.runId, "2025-import");
});

test("Ops-confirmed portions reach list summaries and detail history through the same scoped definition graph", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    const phase = calls++ % 3;
    if (phase === 0)
      return {
        rows: [
          {
            id: "kids",
            sourceId: "326",
            name: "Kids Fries",
            kind: "menu",
            components: [
              {
                id: "portion",
                name: "Fries",
                quantity: "2",
                unit: "HOTEL PAN",
                ingredientId: null,
                childId: "fries",
              },
            ],
          },
          {
            id: "fries",
            sourceId: "2028",
            name: "Fries",
            kind: "prep",
            components: [
              {
                id: "potato",
                name: "Potato",
                quantity: "160",
                unit: "oz",
                ingredientId: "potato",
                ingredientSourceId: "1093",
                childId: null,
              },
            ],
          },
        ],
      };
    if (phase === 1) return { rows: [{ id: "2025-import" }] };
    return {
      rows: [
        {
          ingredient_id: "potato",
          month: "2025-01",
          store_id: "A",
          pack: "1 x 160 OZ",
          spend: "16",
          cases: "1",
        },
      ],
    };
  });
  const latest = (
    await getCatalogLatestRecipeCosts("mooyah", undefined, 2025)
  ).costs.get("kids")!;
  const history = await getCatalogRecipeCostHistory("mooyah", "kids", 2025);
  assert.equal(latest.total, "0.2");
  assert.equal(Number(latest.total), history!.histories[0].summary.total);
  assert.equal(
    latest.assumptionBased,
    false,
    "a confirmed portion is not a pending assumption",
  );
  assert.equal(latest.status, "good_estimate");
  assert.equal(latest.opsConfirmations.length, 1);
  assert.deepEqual(
    latest.opsConfirmations,
    history!.histories[0].summary.opsConfirmations,
  );
  assert.equal(
    history!.histories[0].summary.componentCosts[0].recipeQuantity,
    "2",
  );
  assert.equal(
    history!.histories[0].summary.componentCosts[0].recipeUnit,
    "oz",
  );
});

test("explicit 2026 selection binds its active import and cutoff in price queries", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    calls++;
    if (calls === 1)
      return {
        rows: [
          {
            id: "r",
            sourceId: "r",
            name: "Recipe",
            kind: "menu",
            components: [
              {
                id: "l",
                name: "Input",
                quantity: "1",
                unit: "lb",
                ingredientId: "i",
                childId: null,
              },
            ],
          },
        ],
      };
    if (calls === 2) {
      assert.match(sql, /year=\$2/);
      assert.deepEqual(params, ["mooyah", 2026]);
      return {
        rows: [
          {
            id: "2026-import",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    }
    assert.deepEqual(params, ["mooyah", ["2026-import"], ["i"], ["A"]]);
    assert.match(
      sql,
      /purchase_date >= GREATEST\(imported.source_start,make_date\(imported.year,1,1\)\)/,
    );
    return {
      rows: [
        {
          ingredient_id: "i",
          month: "2025-01",
          store_id: "A",
          pack: "1 x 1 LB",
          spend: "99",
          cases: "1",
        },
        {
          ingredient_id: "i",
          month: "2026-10",
          date: "2026-10-22",
          store_id: "A",
          pack: "1 x 1 LB",
          spend: "5",
          cases: "1",
        },
      ],
    };
  });
  const result = await getCatalogLatestRecipeCosts("mooyah", undefined, 2026);
  assert.equal(result.costs.get("r")?.total, "5");
  assert.equal(result.costs.get("r")?.year, 2026);
  assert.equal(result.costs.get("r")?.asOf, "2026-10-22");
  assert.equal(result.costs.get("r")?.sourceEnd, "2026-10-22");
});

test("missing selected-year import never falls back to a different year or saved costs", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, []);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (++calls === 1)
      return {
        rows: [
          {
            id: "r",
            sourceId: "r",
            name: "Recipe",
            kind: "menu",
            components: [
              {
                id: "l",
                name: "Input",
                quantity: "1",
                unit: "lb",
                ingredientId: "i",
                childId: null,
              },
            ],
          },
        ],
      };
    assert.deepEqual(params, ["mooyah", 2026]);
    return { rows: [] };
  });
  const result = await getCatalogRecipeCostHistory("mooyah", "r", 2026);
  assert.equal(calls, 2);
  assert.equal(result?.sourceLoaded, false);
  assert.equal(result?.histories[0].summary.total, null);
  assert.equal(result?.priceSource, null);
});

test("default latest costs combine all active imports and retain older ingredients until a newer purchase exists", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (++calls === 1)
      return {
        rows: [
          {
            id: "r",
            sourceId: "r",
            name: "Burger",
            kind: "menu",
            components: [
              {
                id: "beef",
                name: "Beef",
                quantity: "1",
                unit: "lb",
                ingredientId: "beef",
                childId: null,
              },
              {
                id: "bun",
                name: "Bun",
                quantity: "1",
                unit: "ea",
                ingredientId: "bun",
                childId: null,
              },
            ],
          },
        ],
      };
    if (calls === 2) {
      assert.deepEqual(params, ["mooyah"]);
      assert.match(sql, /status='active'/);
      assert.doesNotMatch(sql, /AND year=/);
      return {
        rows: [
          {
            id: "2025-import",
            year: 2025,
            source_file: "2025.csv",
            source_start: "2025-01-01",
            source_end: "2025-12-31",
          },
          {
            id: "2026-import",
            year: 2026,
            source_file: "2026.csv",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    }
    assert.deepEqual(params, [
      "mooyah",
      ["2025-import", "2026-import"],
      ["beef", "bun"],
    ]);
    assert.match(sql, /o.import_id=ANY\(\$2::uuid\[\]\)/);
    assert.match(sql, /imported.status='active'/);
    assert.match(
      sql,
      /purchase_date >= GREATEST\(imported.source_start,make_date\(imported.year,1,1\)\)/,
    );
    assert.match(
      sql,
      /purchase_date <= LEAST\(imported.source_end,make_date\(imported.year,12,31\)\)/,
    );
    return {
      rows: [
        {
          ingredient_id: "beef",
          product_id: "beef-product",
          month: "2025-01",
          date: "2025-01-02",
          store_id: "A",
          pack: "1 x 1 LB",
          spend: "2",
          cases: "1",
        },
        {
          ingredient_id: "bun",
          product_id: "bun-product",
          month: "2025-01",
          date: "2025-01-03",
          store_id: "A",
          pack: "1 x 1 CT",
          spend: "1",
          cases: "1",
        },
        {
          ingredient_id: "beef",
          product_id: "beef-product",
          month: "2026-10",
          date: "2026-10-21",
          store_id: "A",
          pack: "1 x 1 LB",
          spend: "5",
          cases: "1",
        },
      ],
    };
  });
  const result = await getCatalogRecipeCostHistory("mooyah", "r");
  assert.equal(result?.year, null);
  assert.equal(result?.basis, "latest_available_purchase_prices");
  assert.equal(result?.sourceStart, "2025-01-01");
  assert.equal(result?.sourceEnd, "2026-10-22");
  assert.equal(result?.histories[0].summary.total, 6);
  assert.equal(result?.histories[0].summary.priceStart, "2025-01-03");
  assert.equal(result?.histories[0].summary.priceEnd, "2026-10-21");
  assert.equal(result?.histories[0].months.length, 22);
  assert.equal(
    result?.histories[0].months[12].total,
    3,
    "January does not erase older known ingredient prices",
  );
  assert.equal(result?.histories[0].months[21].asOf, "2026-10-22");
  assert.deepEqual(result?.priceSource?.sourceFiles, ["2025.csv", "2026.csv"]);
  assert.deepEqual(result?.priceSource?.importIds, [
    "2025-import",
    "2026-import",
  ]);
});

test("recipe purchase rows apply the same approved pickle conversion to the observed pail without changing prices", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string) => {
    const roster = rosterFixture(sql, ["A"]);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (++calls === 1)
      return {
        rows: [
          {
            id: "r",
            sourceId: "224",
            name: "Pickles",
            kind: "menu",
            components: [
              {
                id: "l",
                name: "Pickles",
                quantity: "0.35",
                unit: "oz",
                ingredientId: "pickle",
                childId: null,
              },
            ],
          },
        ],
      };
    if (calls === 2)
      return {
        rows: [
          {
            id: "2026-import",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    return {
      rows: [
        {
          ingredient_id: "pickle",
          ingredient_source_id: "1090",
          product_id: "p",
          supplier: "Sysco",
          sku: "1537711",
          mapping_status: "accepted",
          month: "2026-10",
          date: "2026-10-22",
          store_id: "A",
          pack: "1 x 5 GAL",
          spend: "55",
          cases: "1",
        },
      ],
    };
  });
  const result = await getCatalogRecipeCostHistory("mooyah", "r");
  assert.ok(
    Math.abs(result!.histories[0].summary.total! - (55 * 0.35) / 352) < 1e-12,
  );
  assert.equal(result!.histories[0].summary.complete, true);
});

test("scoped patty evidence is loaded only for the approved menu graph and passed through its active import IDs", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, []);
    if (roster) return roster;
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (++calls === 1)
      return {
        rows: [
          {
            id: "r",
            sourceId: "213",
            name: "Extra Beef Patty",
            kind: "menu",
            components: [
              {
                id: "line",
                name: "Beef",
                quantity: "3.8",
                unit: "oz",
                ingredientId: "beef",
                ingredientSourceId: "1008",
                childId: null,
              },
            ],
          },
        ],
      };
    if (calls === 2)
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    if (calls === 3) return { rows: [] };
    assert.match(sql, /o.store_id=ANY\(\$3::text\[\]\)/);
    assert.match(sql, /o.sku=ANY\(\$4::text\[\]\)/);
    assert.deepEqual(params.slice(0, 2), ["mooyah", ["active"]]);
    return { rows: [] };
  });
  const result = await getCatalogRecipeCostHistory("mooyah", "r");
  assert.equal(calls, 4);
  assert.equal(
    result?.histories[0].summary.total,
    null,
    "no invented patty price when neither standard nor scoped evidence exists",
  );
});

test("batched histories share approved patty evidence without extending another beef recipe's history", async (t) => {
  const date = "2026-03-10";
  const recipes = ["213", "593", "other"].map((id) => ({
    id,
    sourceId: id,
    name: "Patty",
    kind: "menu",
    components: [
      {
        id: "line",
        name: "Beef",
        ingredientId: "beef",
        ingredientSourceId: "1008",
        childId: null,
        quantity: "3.8",
        unit: "oz",
      },
    ],
  }));
  let pattyQueries = 0;
  let purchaseQueries = 0;
  const query = async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["340"]);
    if (roster) return roster;
    if (sql.includes("WITH RECURSIVE")) {
      if (params[1] !== date)
        return { rows: recipes.filter((r) => r.id === params[1]) };
      assert.match(sql, /scheduled_date IS NULL/);
      assert.match(sql, /g\.root_id,edge\.sub_recipe_id/);
      return { rows: recipes.map((r) => ({ ...r, historyRoots: [r.id] })) };
    }
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-01-31",
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.ingredient_measurements"))
      return {
        rows: [
          {
            ingredientId: "beef",
            productId: "p",
            purchaseUnit: "fl_oz",
            weightOz: 2,
            effectiveDate: date,
          },
        ],
      };
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("o.sku=ANY($4::text[])")) {
      pattyQueries++;
      return {
        rows: [
          {
            date: "2026-01-10",
            store_id: "340",
            sku: "7236418",
            supplier: "Sysco",
            dc: "SYSCO NORTH TEXAS",
            pack: "54 x 4 OZ",
            status: "unmatched_product",
            spend: "54",
            cases: "1",
            reported_case_price: "54",
            description: "BEEF PATTY 80/20 RND FRSH",
            upc: "10889356130879",
          },
        ],
      };
    }
    assert.deepEqual(params, ["mooyah", ["active"], ["beef"]]);
    purchaseQueries++;
    return { rows: [] };
  };
  t.mock.method(pool, "query", async () => assert.fail("escaped transaction"));
  const db = { query } as unknown as Pick<typeof pool, "query">;
  const batch = await batchedHistories(date, db);
  assert.equal(batch.size, recipes.length);
  assert.equal(pattyQueries, 1);
  assert.equal(purchaseQueries, 1);
  t.mock.restoreAll();
  t.mock.method(pool, "query", query);
  for (const { id } of recipes) {
    const history = batch.get(id);
    assert.ok(history);
    assert.deepEqual(
      history,
      await getCatalogRecipeCostHistory("mooyah", id, undefined, date),
    );
    assert.equal(history.asOf, id === "other" ? "2026-01-31" : date);
    assert.equal(history.histories[0].summary.total, id === "other" ? null : 1);
  }
});

test("named Tractor detail histories load yield validation dependencies without charging the prep a second time", async (t) => {
  for (const rule of tractor.namedFlavorMenus) {
    const batch = tractor.batches.find(
      (entry) => entry.prepId === rule.prepId,
    )!;
    const mock = t.mock.method(
      pool,
      "query",
      async (sql: string, params: unknown[]) => {
        const roster = rosterFixture(sql, ["A"]);
        if (roster) return roster;
        if (isMeasurementLookup(sql)) return { rows: [] };
        if (sql.includes("WITH RECURSIVE")) {
          assert.deepEqual(
            params,
            params.length === 2 ? ["mooyah", "named-drink"] : ["mooyah"],
          );
          for (const dependency of tractor.namedFlavorMenus) {
            assert.ok(
              sql.includes(`('${dependency.recipeId}','${dependency.prepId}')`),
            );
          }
          assert.match(sql, /edge.recipe_id=g.id/);
          return {
            rows: [
              {
                id: "named-drink",
                sourceId: rule.recipeId,
                name: "Named Tractor",
                kind: "menu",
                components: [
                  {
                    id: "pour",
                    name: "Concentrate",
                    quantity: rule.sourceQuantity,
                    unit: rule.effectiveUnit,
                    sourceQuantity: rule.sourceQuantity,
                    sourceUnit: rule.sourceUnit,
                    ingredientId: "concentrate",
                    ingredientSourceId: rule.ingredientSourceId,
                    childId: null,
                  },
                ],
              },
              {
                id: rule.prepId,
                sourceId: rule.prepId,
                name: "Yield validation prep",
                kind: "prep",
                components: batch.expectedPrepInputs.map((input) => ({
                  id: "whole-carton",
                  name: "Whole carton",
                  quantity: input.quantity,
                  unit:
                    "effectiveUnit" in input ? input.effectiveUnit : input.unit,
                  sourceQuantity: input.quantity,
                  sourceUnit: input.unit,
                  ingredientId: "concentrate",
                  ingredientSourceId: input.ingredientSourceId,
                  childId: null,
                })),
              },
            ],
          };
        }
        if (sql.includes("FROM recipe_catalog.purchase_imports"))
          return {
            rows: [
              {
                id: "active",
                year: 2026,
                source_start: "2026-01-01",
                source_end: "2026-10-22",
              },
            ],
          };
        assert.deepEqual(
          params,
          sql.includes("latest_rows AS MATERIALIZED")
            ? ["mooyah", ["active"], ["concentrate"], ["A"]]
            : ["mooyah", ["active"], ["concentrate"]],
        );
        return {
          rows: [
            {
              ingredient_id: "concentrate",
              month: "2026-10",
              date: "2026-10-22",
              store_id: "A",
              pack: "1 x 32 FO",
              spend: "32",
              cases: "1",
            },
          ],
        };
      },
    );
    const history = await getCatalogRecipeCostHistory("mooyah", "named-drink");
    const list = await getCatalogLatestRecipeCosts("mooyah");
    const summary = history!.histories[0].summary;
    assert.equal(summary.complete, true);
    assert.equal(summary.requiredInputs, 1);
    assert.equal(summary.componentCosts.length, 1);
    assert.equal(history!.runtimeComponents.length, 0);
    assert.ok(Math.abs(summary.total! - (24 * 32) / 304) < 1e-10);
    assert.equal(Number(list.costs.get("named-drink")?.total), summary.total);
    assert.equal(list.componentCounts.get("named-drink"), 1);
    mock.mock.restore();
  }
});

test("current detail retains tied purchases, direct prep batch prices and prior-version store choices without generating months", async (t) => {
  const oldLine = {
    id: "old",
    name: "Old ingredient",
    ingredientId: "old",
    quantity: "1",
    unit: "lb",
  };
  const childLine = {
    id: "in-prep",
    name: "Ingredient",
    ingredientId: "current",
    quantity: "1",
    unit: "lb",
  };
  const recipes = [
    {
      id: "menu",
      sourceId: "menu",
      kind: "menu",
      name: "Menu",
      components: [oldLine],
      versions: [
        {
          effectiveDate: "2025-10-01",
          baseline: false,
          name: "Menu",
          kind: "menu",
          components: [
            {
              id: "pour",
              name: "Prep",
              childId: "prep",
              quantity: "8",
              unit: "oz",
            },
          ],
        },
      ],
    },
    {
      id: "prep",
      sourceId: "prep",
      name: "Prep",
      kind: "prep",
      batchYieldOz: 16,
      components: [childLine],
    },
  ];
  const purchase = (
    date: string,
    ingredient: string,
    store: string,
    spend: string,
    cases: string,
  ) => ({
    ingredient_id: ingredient,
    product_id: ingredient,
    date,
    month: date.slice(0, 7),
    store_id: store,
    pack: "1 x 1 LB",
    spend,
    cases,
  });
  const older = purchase("2025-10-10", "current", "A", "2", "1");
  const latest = [
    purchase("2025-11-17", "current", "A", "10", "1"),
    purchase("2025-11-17", "current", "A", "50", "3"),
    purchase("2025-08-20", "old", "Former", "7", "1"),
  ];
  const asOf = "2025-11-30";
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    const roster = rosterFixture(sql, ["A", "Former", "No invoices"]);
    if (roster) return roster;
    if (sql.includes("WITH RECURSIVE")) {
      if (params[1] === asOf)
        return {
          rows: [
            { ...recipes[0], historyRoots: ["menu"] },
            { ...recipes[1], historyRoots: ["menu", "prep"] },
          ],
        };
      return { rows: params[1] === "prep" ? recipes.slice(1) : recipes };
    }
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "year",
            year: 2025,
            source_start: "2025-01-01",
            source_end: "2025-11-17",
          },
        ],
      };
    if (isMeasurementLookup(sql)) return { rows: [] };
    if (sql.includes("latest_rows AS MATERIALIZED")) {
      assert.match(
        sql,
        /dense_rank\(\) OVER \(PARTITION BY o.ingredient_id,o.product_id,o.store_id\s+ORDER BY o.purchase_date DESC/,
      );
      assert.match(sql, /ranked WHERE latest_date=1/);
      assert.match(
        sql,
        /scoped_cost_observations AS MATERIALIZED \(\s+SELECT o\.\*,links\.ingredient_id FROM cost_observations o\s+JOIN links ON links\.product_id=o\.product_id/,
      );
      assert.match(
        sql,
        /JOIN scoped_cost_observations o ON o\.id=latest\.observation_id AND o\.ingredient_id=latest\.ingredient_id/,
      );
      assert.equal(
        [...sql.matchAll(/scoped_link\.ingredient_id=ANY\(\$3::uuid\[\]\)/g)]
          .length,
        2,
      );
      assert.match(sql, /recipe_catalog\.itrade_case_quantity\(/);
      assert.match(sql, /AND o.status='eligible' AND o.order_uom='CS'/);
      assert.match(sql, /UNION ALL[\s\S]+AND o.status<>'eligible' AND/);
      assert.match(sql, /o.status='pack_unverified'/);
      assert.match(sql, /review.decision='bad'/);
      assert.match(sql, /o.id=latest.observation_id/);
      assert.match(sql, /link.ingredient_id=latest.ingredient_id/);
      return { rows: latest };
    }
    const ingredients = params[2] as string[];
    return {
      rows: [older, ...latest].filter((row) =>
        ingredients.includes(row.ingredient_id),
      ),
    };
  });
  const batch = await batchedHistories(asOf);
  for (const id of ["menu", "prep"])
    assert.deepEqual(
      batch.get(id),
      await getCatalogRecipeCostHistory("mooyah", id, undefined, asOf),
    );
  const current = (await getCatalogRecipeCurrentCost("mooyah", "menu", 2025))!;
  const history = (await getCatalogRecipeCostHistory("mooyah", "menu", 2025))!;
  assert.deepEqual(current.stores, ["A", "Former", "No invoices"]);
  assert.equal(
    current.histories.find((s) => s.storeId === "No invoices")?.summary.total,
    null,
  );
  assert.deepEqual(current.stores, history.stores);
  assert.deepEqual(
    current.histories,
    history.histories.map((scope) => ({ ...scope, months: [] })),
  );
  assert.equal(current.histories[0].summary.total, 7.5);
  assert.equal(current.histories.at(-1)?.summary.total, null);
  assert.deepEqual(
    current.childPrepCosts.map((child) => [child.recipeId, child.cost?.total]),
    [["prep", "15"]],
  );
  assert.ok(history.histories[0].months.length);
  const other = (await getCatalogRecipeCurrentCost(
    "mooyah",
    "menu",
    2025,
    "missing",
  ))!;
  assert.ok(!other.histories.some((scope) => scope.storeId === "missing"));
  assert.deepEqual(other.childPrepCosts, []);
});

test("latest prices before an import ends retain future-only store choices without using future prices", async (t) => {
  let mode: "current" | "measurements" = "current";
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: "menu",
            sourceId: "menu",
            kind: "menu",
            name: "Menu",
            components: [
              {
                id: "input",
                name: "Input",
                ingredientId: "ingredient",
                quantity: "1",
                unit: "lb",
              },
            ],
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "open",
            year: 2099,
            source_start: "2099-01-01",
            source_end: "2099-12-31",
          },
        ],
      };
    if (isMeasurementLookup(sql)) return { rows: [] };
    const queryDate = params[3];
    assert.match(String(queryDate), /^\d{4}-\d{2}-\d{2}$/);
    if (mode === "current") {
      assert.match(
        sql,
        /ORDER BY \(o.purchase_date <= \$4::date\) DESC, o.purchase_date DESC/,
      );
    } else {
      assert.equal(queryDate, "2025-11-03");
      assert.match(sql, /AND o.purchase_date <= \$4::date/);
    }
    return { rows: [] };
  });
  await loadRecipePriceContext("mooyah", undefined, undefined, undefined, {
    kind: "current",
  });
  mode = "measurements";
  await loadRecipePriceContext("mooyah", undefined, undefined, undefined, {
    kind: "measurements",
    date: "2025-11-03",
  });
});

const previewDate = "2026-06-15";

function unsavedContext(
  rawPortion = "1",
): Parameters<typeof contextAfterFlagAnswer>[0] {
  const rows: CostRecipeRow[] = [
    {
      id: "prep",
      sourceId: "18888",
      name: "Prep",
      kind: "prep",
      components: [
        {
          id: "raw-line",
          name: "Raw",
          ingredientId: "raw",
          childId: null,
          sourceQuantity: "10",
          quantity: "10",
          sourceUnit: "oz",
          unit: "oz",
        },
      ],
    },
    {
      id: "menu",
      sourceId: "18889",
      name: "Menu",
      kind: "menu",
      components: [
        {
          id: "prep-line",
          name: "Prep",
          ingredientId: null,
          childId: "prep",
          sourceQuantity: rawPortion,
          quantity: rawPortion,
          sourceUnit: "oz",
          unit: "oz",
        },
      ],
    },
  ];
  return {
    savedRows: rows,
    rows: costGraphAt("mooyah", rows, previewDate),
    purchases: ["A", "B"].map((store, i) => ({
      ingredient_id: "raw",
      product_id: "p",
      month: "2026-06",
      date: "2026-06-10",
      store_id: store,
      pack: "1 x 1 LB",
      spend: String(16 * (i + 1)),
      cases: "1",
    })),
    priceSource: {
      importId: "i",
      importIds: ["i"],
      sourceFile: null,
      sourceFiles: [],
      start: "2026-01-01",
      end: previewDate,
      year: 2026,
      sources: [],
    },
    definitionDate: previewDate,
    measurements: [],
    conversions: [],
    prepBatchMeasurements: [],
    throughDate: previewDate,
  };
}

test("unsaved flag cost propagates a batch yield to the parent at each store price without changing saved data", () => {
  const original = unsavedContext();
  const yieldFlag = {
    id: "prep_yield:prep",
    kind: "prep_yield",
    recipeId: "prep",
    allowedUnits: ["oz"],
  } as RecipeFlag;
  const answer = {
    quantity: 5,
    unit: "oz" as const,
    effectiveDate: previewDate,
  };
  const proposed = contextAfterFlagAnswer(original, [yieldFlag], answer, false);
  const total = (ctx: typeof original, store: string) =>
    currentRecipeSummary(ctx, "menu", store).histories.find(
      (h) => h.storeId === store,
    )?.summary.total;
  assert.equal(total(original, "A"), null);
  assert.equal(total(proposed, "A"), 2);
  assert.equal(total(proposed, "B"), 4);
  assert.equal(original.savedRows[0].versions, undefined);
  assert.throws(
    () =>
      contextAfterFlagAnswer(
        original,
        [yieldFlag],
        { ...answer, unit: "ea" },
        false,
      ),
    /Reopen/,
  );
});

test("proposed workbook portion uses each selected row's multiplier and rejects a stale component", () => {
  const ctx = unsavedContext("3");
  const flag = {
    id: "portion:menu:prep-line",
    kind: "portion",
    recipeId: "menu",
    componentId: "prep-line",
    position: 1,
    subRecipeId: "prep",
    ingredientId: null,
    allowedUnits: ["oz"],
    workbookLine: { quantity: "3" },
  } as RecipeFlag;
  const answer = {
    quantity: 2,
    unit: "oz" as const,
    effectiveDate: previewDate,
  };
  const result = contextAfterFlagAnswer(ctx, [flag], answer, true);
  assert.equal(
    result.rows.find((row) => row.id === "menu")?.components[0].quantity,
    "6",
  );
  assert.equal(ctx.savedRows[1].components[0].quantity, "3");
  assert.throws(
    () =>
      contextAfterFlagAnswer(
        ctx,
        [{ ...flag, componentId: "changed" }],
        answer,
        true,
      ),
    /Reopen/,
  );
});
