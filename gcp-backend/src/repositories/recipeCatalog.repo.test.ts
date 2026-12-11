import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import {
  getCatalogProducts,
  getCatalogProduct,
  getCatalogIngredient,
  getCatalogRecipe,
  listCatalogRecipeIndex,
  listCatalogRecipes,
} from "./recipeCatalog.repo";
import { getUserRecipeCatalogBrands } from "./recipeCatalogAccess.repo";
import { getRecipeWorkbook } from "./recipeFlags.repo";
import tractor from "../services/recipeCatalog/rules/drinks/tractorServingEstimate.v1.json";
import { getCatalogRecipeCostHistory } from "./recipeCatalogCostHistory.repo";
import type { HistoryRecipe } from "../services/recipeCatalog/costing/recipeCostHistory";

const recipeId = "b911cc4c-4c28-4db4-b44a-6e05f3b1cb5c";
const row = {
  id: recipeId,
  source_id: "110",
  name: "Apple Sauce",
  kind: "menu",
  category: null,
  component_count: 1,
  source_system: "mooyah_workbook",
  source_files: [{ filename: "recipes.xlsx" }],
  completed_at: new Date("2026-10-15T00:00:00Z"),
  portion_cost_amount: "0.52",
  source_data: { private: "must not reach API" },
};

test("workbook groups every worksheet row under its original master and preserves literal cells", async (t) => {
  const prepId = "15ad780f-7000-48ba-aa06-c2f3715b0682";
  const file = "recipes.xlsx";
  function record(
    id: string,
    name: string,
    rowNumber: number,
    childId: string,
    kind: string,
  ) {
    return {
      recipeId: id,
      name,
      childId,
      kind,
      workbookRecord: {
        "Master Item Name": name,
        Quantity: "1.00",
        "Recipe Unit": "SCOOP ",
        _source_row: String(rowNumber),
        _source_sheet: "in",
        _source_file: file,
      },
      workbookFile: file,
    };
  }
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    assert.deepEqual(params, ["mooyah", recipeId.toUpperCase()]);
    assert.match(sql, /source_snapshot->'metadata'->'sourceRecipeRows'/);
    assert.doesNotMatch(sql, /recipe_version|recipe_cost/);
    return {
      rows: [
        record(prepId, "Shake base", 89, "mix", "ingredient"),
        ...Array.from({ length: 24 }, (_, i) =>
          record(recipeId, "Shake", 466 + i, prepId, "prep"),
        ),
      ],
    };
  });
  const result = await getRecipeWorkbook("mooyah", recipeId.toUpperCase());
  assert.ok(result);
  assert.deepEqual(
    result.rows.map((line) => line.row),
    Array.from({ length: 24 }, (_, i) => String(466 + i)),
  );
  assert.equal(result.rows[0]?.id, prepId);
  assert.equal(result.rows[0]?.kind, "prep");
  assert.equal(result.preps.length, 1);
  const prep = result.preps[0]!;
  assert.equal(prep.id, prepId);
  assert.equal(prep.name, "Shake base");
  assert.deepEqual(
    prep.rows.map((line) => [
      line.row,
      line.id,
      line.kind,
      line.file,
      line.sheet,
    ]),
    [["89", "mix", "ingredient", file, "in"]],
  );
  assert.deepEqual(prep.rows[0]?.cells?.slice(5, 7), [
    { column: "Quantity", value: "1.00" },
    { column: "Recipe Unit", value: "SCOOP " },
  ]);
});

test("purchasing links retain supplier SKU strings and omit price metadata", async (t) => {
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.match(sql, /product.brand_key = link.brand_key/);
    assert.match(sql, /link.brand_key = \$1/);
    assert.deepEqual(values, ["mooyah", [recipeId]]);
    return {
      rows: [
        {
          ingredient_id: recipeId,
          id: "product-id",
          supplier: "Sysco",
          sku: "0377384",
          name: "Juice Apple Box",
          pack: "4 x 8 CT",
          mapping_status: "accepted",
          costing_pack: "32 x 1 EA",
          conversion_reason:
            "Source package contains 32 individual boxes; no inferred yield",
          price: "99.00",
          source_data: { private: true },
        },
      ],
    };
  });
  const links = await getCatalogProducts("mooyah", [recipeId, recipeId]);
  assert.deepEqual(links.get(recipeId), [
    {
      productId: "product-id",
      supplier: "Sysco",
      sku: "0377384",
      name: "Juice Apple Box",
      pack: "4 x 8 CT",
      mappingStatus: "accepted",
      costingPack: "32 x 1 EA",
      conversionReason:
        "Source package contains 32 individual boxes; no inferred yield",
    },
  ]);
  assert.equal(JSON.stringify([...links.values()]).includes("99.00"), false);
});

test("prep-only recipes do not query or invent supplier products", async (t) => {
  t.mock.method(pool, "query", () => {
    throw new Error("No ingredient product lookup expected");
  });
  assert.equal((await getCatalogProducts("mooyah", [])).size, 0);
});

test("product detail preserves source identity and active ingredient links without invented prices", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM recipe_catalog.purchase_imports")) {
      assert.deepEqual(values, ["mooyah", 2025]);
      return { rows: [] };
    }
    if (sql.includes("link.ingredient_id = ANY")) {
      assert.deepEqual(values, ["mooyah", ["ingredient-uuid"]]);
      return { rows: [] };
    }
    assert.deepEqual(values, ["mooyah", recipeId]);
    if (++calls === 1) {
      assert.match(sql, /product.brand_key = \$1 AND product.id = \$2/);
      return {
        rows: [
          {
            id: recipeId,
            supplier: "Sysco",
            sku: "0377384",
            name: "Juice Apple Box",
            pack: "4 x 8 CT",
            source_data: { private: true },
          },
        ],
      };
    }
    assert.match(sql, /link.brand_key = \$1 AND link.product_id = \$2/);
    assert.match(sql, /imported.status = 'active'/);
    assert.match(sql, /mapping.source_system = imported.source_system/);
    return {
      rows: [
        {
          ingredient_id: "ingredient-uuid",
          source_id: "1050",
          name: "Apple juice",
          mapping_status: "needs_review",
        },
      ],
    };
  });
  const result = await getCatalogProduct("mooyah", recipeId, 2025);
  assert.deepEqual(result, {
    brandKey: "mooyah",
    product: {
      productId: recipeId,
      supplier: "Sysco",
      sku: "0377384",
      name: "Juice Apple Box",
      pack: "4 x 8 CT",
      ingredients: [
        {
          ingredientId: "ingredient-uuid",
          sourceId: "1050",
          name: "Apple juice",
          mappingStatus: "needs_review",
        },
      ],
      priceHistory: [],
      priceHistoryMetadata: {
        year: 2025,
        scope: "all_stores",
        aggregation: "case_weighted_daily_average",
        sourceFile: null,
        sourceFiles: [],
        sourceStart: null,
        sourceEnd: null,
        appliedPackRecoveryObservationCount: 0,
        appliedIdentityRecoveryObservationCount: 0,
        approvedIdentityRecoverySources: [],
        matchedObservationCount: 0,
        excludedObservationCount: 0,
        exclusions: {},
      },
    },
  });
  assert.equal(calls, 2);
});

test("recipe index returns searchable metadata without querying costs", async (t) => {
  const query = t.mock.method(
    pool,
    "query",
    async (sql: string, params: unknown[]) => {
      assert.deepEqual(params, ["mooyah"]);
      assert.match(sql, /r\.scheduled_date IS NULL/);
      assert.doesNotMatch(sql, /purchase_observations|recipe_costs/);
      return { rows: [row] };
    },
  );
  const result = await listCatalogRecipeIndex("mooyah");
  assert.equal(query.mock.callCount(), 1);
  assert.deepEqual(result.recipes, [
    {
      recipeId,
      sourceId: "110",
      name: row.name,
      recipeType: "menu",
      category: null,
      componentCount: 1,
    },
  ]);
});

test("only active cup-only fountain candidates wait for their validated count", async (t) => {
  const rows = [
    { ...row, id: "drink", source_id: "112" },
    { ...row, id: "other" },
    { ...row, id: "copy", origin_recipe_id: "drink" },
    { ...row, id: "other-copy", origin_recipe_id: "other" },
    { ...row, id: "already-expanded", source_id: "115", component_count: 2 },
    {
      ...row,
      id: "scheduled-copy",
      origin_recipe_id: "drink",
      effective_from: "2030-01-01",
    },
  ];
  t.mock.method(pool, "query", async () => ({ rows }));
  const index = await listCatalogRecipeIndex("mooyah", undefined, true);
  assert.deepEqual(
    index.recipes.filter((r) => r.componentCountPending).map((r) => r.recipeId),
    ["drink", "copy"],
  );
});

test("catalog responses exclude saved price snapshots and raw import records", async (t) => {
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("JOIN public.mooyah_plum_franchisees"))
      return { rows: [] };
    if (sql.includes("FROM recipe_catalog.purchase_store_aliases"))
      return { rows: [] };
    assert.match(sql, /brand_key\s*=\s*\$1/);
    assert.deepEqual(values, ["mooyah"]);
    return { rows: sql.includes("WITH RECURSIVE") ? [] : [row] };
  });
  const result = await listCatalogRecipes("mooyah");
  assert.deepEqual(Object.keys(result.recipes[0]).sort(), [
    "category",
    "componentCount",
    "cost",
    "name",
    "recipeId",
    "recipeType",
    "sourceId",
  ]);
  assert.equal(JSON.stringify(result).includes("0.52"), false);
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("the admin list shows the next change separately from a new recipe's first effective date", async (t) => {
  const nextDate = "2027-01-06";
  t.mock.method(pool, "query", async (sql: string) => {
    if (!sql.includes("AS component_count")) return { rows: [] };
    assert.match(sql, /min\(f\.effective_date\)/);
    assert.match(
      sql,
      /r\.scheduled_date IS NULL AND f\.brand_key = r\.brand_key AND f\.recipe_id = r\.id/,
    );
    assert.match(
      sql,
      /f\.effective_date > \(CURRENT_TIMESTAMP AT TIME ZONE 'America\/Chicago'\)::date/,
    );
    assert.doesNotMatch(
      sql,
      /FROM catalog_entries r\s+WHERE r\.brand_key = \$1 AND r\.scheduled_date IS NULL/,
    );
    return {
      rows: [
        { ...row, next_effective_date: nextDate },
        {
          ...row,
          id: "new-recipe",
          name: "New recipe",
          effective_from: nextDate,
        },
      ],
    };
  });
  const { recipes } = await listCatalogRecipes(
    "mooyah",
    undefined,
    undefined,
    true,
  );
  assert.equal(recipes[0].name, row.name);
  assert.equal(recipes[0].nextEffectiveDate, nextDate);
  assert.equal(recipes[0].effectiveFrom, undefined);
  assert.equal(recipes[1].effectiveFrom, nextDate);
  assert.equal(recipes[1].nextEffectiveDate, undefined);
});

test("viewer and historical lists select current definitions without upcoming edits", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    if (!sql.includes("AS component_count")) return { rows: [] };
    assert.match(
      sql,
      /FROM catalog_entries r\s+WHERE r\.brand_key = \$1 AND r\.scheduled_date IS NULL/,
    );
    assert.doesNotMatch(sql, /next_effective_date/);
    return { rows: [row] };
  });
  const lists = [
    await listCatalogRecipes("mooyah"),
    await listCatalogRecipes("mooyah", undefined, 2025, true),
    await listCatalogRecipes("mooyah", undefined, 2026, true),
  ];
  for (const list of lists) {
    assert.equal(list.recipes[0].recipeId, recipeId);
    assert.equal("nextEffectiveDate" in list.recipes[0], false);
    assert.equal("effectiveFrom" in list.recipes[0], false);
  }
});

test("direct detail exposes the next effective change only for an eligible admin", async (t) => {
  const asOf = "2026-12-03";
  const nextDate = "2027-01-06";
  let expectSchedule = false;
  t.mock.method(pool, "query", async (sql: string) => {
    if (!sql.includes("AS component_count")) return { rows: [] };
    assert.equal(sql.includes("AS next_effective_date"), expectSchedule);
    if (expectSchedule) assert.match(sql, /f\.effective_date > \$3::date/);
    return { rows: [{ ...row, next_effective_date: nextDate }] };
  });
  const viewer = await getCatalogRecipe(
    "mooyah",
    recipeId,
    undefined,
    undefined,
    asOf,
    false,
  );
  assert.equal(viewer?.recipe.nextEffectiveDate, undefined);
  expectSchedule = true;
  const admin = await getCatalogRecipe(
    "mooyah",
    recipeId,
    undefined,
    undefined,
    asOf,
    true,
  );
  assert.equal(admin?.recipe.nextEffectiveDate, nextDate);
});

test("recipe detail scopes root and every component lookup to the brand", async (t) => {
  let count = 0;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.match(sql, /brand_key\s*=\s*\$1/);
    assert.deepEqual(
      values,
      sql.includes("WITH latest_run") ? ["mooyah"] : ["mooyah", recipeId],
    );
    if (!sql.includes("WITH latest_run"))
      assert.match(sql, /c.retired_at IS NULL/);
    count++;
    return { rows: count === 1 ? [row] : [] };
  });
  const result = await getCatalogRecipe("mooyah", recipeId, undefined, 2025);
  assert.equal(result?.recipe.source.fileName, "recipes.xlsx");
  assert.equal(count, 4);
  assert.equal(JSON.stringify(result).includes("portion_cost_amount"), false);
});
test("cross-brand and missing entities do not issue descendant queries", async (t) => {
  let count = 0;
  t.mock.method(pool, "query", async (_sql: string, values: unknown[]) => {
    assert.deepEqual(values, ["dunn_brothers", recipeId]);
    count++;
    return { rows: [] };
  });
  assert.equal(await getCatalogRecipe("dunn_brothers", recipeId), null);
  assert.equal(await getCatalogIngredient("dunn_brothers", recipeId), null);
  assert.equal(await getCatalogProduct("dunn_brothers", recipeId), null);
  assert.equal(count, 3);
});
test("catalog grants require an active admin or viewer and never consult store ownership", async (t) => {
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.match(sql, /account.is_active = true/);
    assert.match(sql, /lower\(account.role\) IN \('admin', 'viewer'\)/);
    assert.doesNotMatch(sql, /\bFROM stores\b|INSERT|UPDATE/);
    assert.deepEqual(values, [1]);
    return { rows: [{ brand_key: "mooyah" }] };
  });
  assert.deepEqual(await getUserRecipeCatalogBrands(1), ["mooyah"]);
});

test("recipe detail replaces every saved monetary field with 2025 prices and keeps missing inputs incomplete", async (t) => {
  const components = ["priced", "missing"].map((name, position) => ({
    id: `${name}-component`,
    position,
    quantity_raw: "16",
    unit_raw: "oz",
    ingredient_id: name,
    sub_recipe_id: null,
    target_source_id: name,
    target_name: name,
    target_kind: null,
    target_category: null,
    base_unit: "oz",
  }));
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("JOIN public.mooyah_plum_franchisees"))
      return {
        rows: [{ storeKey: "141", displayName: "141", included: true }],
      };
    if (sql.includes("FROM recipe_catalog.purchase_store_aliases"))
      return { rows: [] };
    assert.equal(values[0], "mooyah");
    if (sql.includes("WITH RECURSIVE"))
      return {
        rows: [
          {
            id: recipeId,
            sourceId: "10",
            name: "Test burger",
            kind: "menu",
            components: components.map((c) => ({
              id: c.id,
              name: c.target_name,
              quantity: c.quantity_raw,
              unit: c.unit_raw,
              ingredientId: c.ingredient_id,
              childId: null,
            })),
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "2025-import",
            source_start: "2025-01-01",
            source_end: "2025-12-31",
          },
        ],
      };
    if (sql.includes("FROM recipe_catalog.purchase_observations"))
      return {
        rows: [
          {
            ingredient_id: "priced",
            month: "2025-01",
            store_id: "141",
            pack: "1 x 10 LB",
            spend: "40",
            cases: "1",
          },
        ],
      };
    if (sql.includes("WITH latest_run"))
      return {
        rows: [
          { run_id: "old-2026-run", location_id: "141", location_name: "141" },
        ],
      };
    if (sql.includes("SELECT cost.id"))
      return {
        rows: [
          {
            id: "old-cost",
            run_id: "old-2026-run",
            recipe_id: recipeId,
            location_id: "141",
            status: "supported",
            basis: "menu_definition",
            total_cost: "999.00",
            known_subtotal: "999.00",
            purchase_start: "2026-09-21",
            purchase_end: "2026-09-27",
            assumptions: [],
            issues: [],
            operations_approval: "Pending",
          },
        ],
      };
    if (sql.includes("SELECT line.component_id"))
      return {
        rows: components.map((c) => ({
          component_id: c.id,
          source_position: c.position,
          description: c.target_name,
          quantity: c.quantity_raw,
          unit: c.unit_raw,
          cost: "499.50",
          known_subtotal: "499.50",
          supplier: null,
          product_skus: [],
          product_name: null,
          source_id: c.target_source_id,
          product_names: [],
          assumptions: [
            "Ingredient equivalents used; Operations review pending",
          ],
          assumption_based: true,
          issues: [],
          products: [],
        })),
      };
    if (sql.includes("product.brand_key = link.brand_key")) return { rows: [] };
    if (sql.includes("SELECT c.id, c.position")) return { rows: components };
    return { rows: [row] };
  });
  const result = await getCatalogRecipe("mooyah", recipeId, undefined, 2025);
  const cost = result!.recipe.cost!;
  assert.equal(cost.year, 2025);
  assert.equal(cost.runId, "2025-import");
  assert.equal(cost.purchaseStart, "2025-01-01");
  assert.equal(cost.total, null);
  assert.equal(cost.complete, false);
  assert.equal(cost.knownSubtotal, "4");
  assert.equal(cost.lines[0].cost, "4");
  assert.equal(
    cost.lines[0].assumptionBased,
    false,
    "stale saved mapping flags must follow the current calculation",
  );
  assert.deepEqual(cost.lines[0].assumptions, []);
  assert.equal(cost.lines[1].cost, null);
  assert.equal(cost.lines[1].knownSubtotal, null);
  assert.doesNotMatch(JSON.stringify(cost), /999\.00|499\.50|2026-09/);
  const current = result!.recipe.currentCosts!;
  const chart = (await getCatalogRecipeCostHistory("mooyah", recipeId, 2025))!;
  assert.deepEqual(current.stores, chart.stores);
  assert.deepEqual(
    current.histories,
    chart.histories.map(({ storeId, summary }) => ({
      storeId,
      summary,
      months: [],
    })),
  );
  assert.ok(chart.histories.every((scope) => scope.months.length === 12));
});

test("cup-only drinks expose the same reviewed beverage row, count and price in list, detail and history without writes", async (t) => {
  for (const [sourceId, cupSourceId, childSourceId] of [
    ["112", "1149", "2030"],
    ["115", "1033", "2031"],
  ]) {
    const parentId = `drink-${sourceId}`;
    const definition = tractor.fountainDefinitions.find(
      (entry) => entry.prepId === childSourceId,
    )!;
    const sourceCup = {
      id: "source-cup",
      position: 1,
      quantity_raw: "1",
      unit_raw: "ea",
      ingredient_id: "cup",
      sub_recipe_id: null,
      target_source_id: cupSourceId,
      target_name: "Cup",
      target_kind: null,
      target_category: null,
      base_unit: "ea",
    };
    const graph: HistoryRecipe[] = [
      {
        id: parentId,
        sourceId,
        name: "Drink",
        kind: "menu",
        components: [
          {
            id: sourceCup.id,
            name: "Cup",
            quantity: "1",
            unit: "ea",
            ingredientId: "cup",
            ingredientSourceId: cupSourceId,
            childId: null,
            sourceQuantity: "1",
            sourceUnit: "ea",
          },
        ],
      },
      {
        id: childSourceId,
        sourceId: childSourceId,
        name: "Weighted fountain",
        kind: "prep",
        components: definition.expectedInputs.map((input, index) => ({
          id: `drink-input-${index}`,
          name: input.sourceId,
          quantity: input.quantity,
          unit: input.unit,
          sourceQuantity: input.quantity,
          sourceUnit: input.unit,
          ingredientId:
            input.targetKind === "ingredient" ? input.sourceId : null,
          ingredientSourceId:
            input.targetKind === "ingredient" ? input.sourceId : null,
          childId: input.targetKind === "recipe" ? input.sourceId : null,
        })),
      },
      ...tractor.batches.map((batch) => ({
        id: batch.prepId,
        sourceId: batch.prepId,
        name: batch.prepId,
        kind: "prep",
        components: batch.expectedPrepInputs.map((input) => ({
          id: `concentrate-${input.ingredientSourceId}`,
          workbookUnitConfirmed: input.ingredientSourceId === "1042",
          name: input.ingredientSourceId,
          quantity: input.quantity,
          unit: "effectiveUnit" in input ? input.effectiveUnit : input.unit,
          sourceQuantity: input.quantity,
          sourceUnit: input.unit,
          ingredientId: input.ingredientSourceId,
          ingredientSourceId: input.ingredientSourceId,
          childId: null,
        })),
      })),
    ];
    const ingredientIds = [
      ...new Set(
        graph.flatMap((entry) =>
          entry.components.flatMap((line) =>
            line.ingredientId ? [line.ingredientId] : [],
          ),
        ),
      ),
    ];
    const mock = t.mock.method(
      pool,
      "query",
      async (sql: string, params: unknown[]) => {
        if (sql.includes("JOIN public.mooyah_plum_franchisees"))
          return {
            rows: [{ storeKey: "A", displayName: "A", included: true }],
          };
        if (sql.includes("FROM recipe_catalog.purchase_store_aliases"))
          return { rows: [] };
        assert.equal(params[0], "mooyah");
        assert.doesNotMatch(sql, /\bINSERT\b|\bUPDATE\b|\bDELETE\b/);
        if (sql.includes("WITH RECURSIVE")) {
          assert.match(
            sql,
            /runtime_drink_links\(parent_source_id,child_source_id\)/,
          );
          assert.match(sql, /\('112','2030'\),\('115','2031'\)/);
          assert.match(sql, /\('734','2058'\)/);
          assert.match(sql, /\('736','2036'\)/);
          assert.match(sql, /\('738','2035'\)/);
          assert.match(sql, /SELECT edge.sub_recipe_id FROM graph g/);
          assert.match(sql, /edge.recipe_id=g.id/);
          return { rows: structuredClone(graph) };
        }
        if (sql.includes("FROM recipe_catalog.purchase_imports"))
          return {
            rows: [
              {
                id: "active-2026",
                year: 2026,
                source_start: "2026-01-01",
                source_end: "2026-10-22",
              },
            ],
          };
        if (sql.includes("FROM recipe_catalog.purchase_observations"))
          return {
            rows: ingredientIds.map((ingredient_id) => ({
              ingredient_id,
              product_id: ingredient_id,
              month: "2026-10",
              date: "2026-10-22",
              store_id: "A",
              pack: ingredient_id === "cup" ? "1 x 1 EA" : "1 x 1 FO",
              spend: "2",
              cases: "1",
            })),
          };
        if (
          sql.includes("WITH latest_run") ||
          sql.includes("product.brand_key = link.brand_key")
        )
          return { rows: [] };
        if (sql.includes("SELECT c.id, c.position"))
          return { rows: [structuredClone(sourceCup)] };
        return {
          rows: [
            {
              ...row,
              id: parentId,
              source_id: sourceId,
              name: "Drink",
              component_count: 1,
            },
          ],
        };
      },
    );
    const list = await listCatalogRecipes("mooyah");
    const detail = await getCatalogRecipe("mooyah", parentId);
    const history = await getCatalogRecipeCostHistory("mooyah", parentId);
    assert.equal(list.recipes[0].componentCount, 2);
    assert.ok(!("componentCountPending" in list.recipes[0]));
    assert.equal(detail?.recipe.componentCount, 2);
    assert.equal(detail?.recipe.components[0].componentId, sourceCup.id);
    const cup = detail!.recipe.components[0];
    assert.equal(
      "ingredient" in cup ? cup.ingredient.sourceId : null,
      cupSourceId,
    );
    const beverage = detail!.recipe.components[1];
    assert.equal(
      "recipe" in beverage ? beverage.recipe.sourceId : null,
      childSourceId,
    );
    assert.equal(beverage.quantity, "1");
    assert.equal(
      beverage.componentId,
      history!.runtimeComponents[0].componentId,
    );
    assert.equal(
      detail?.recipe.cost?.complete,
      true,
      JSON.stringify(history?.histories[0].summary.missing),
    );
    assert.equal(detail?.recipe.cost?.lines.length, 2);
    assert.equal(detail?.recipe.cost?.total, list.recipes[0].cost?.total);
    assert.equal(
      Number(detail?.recipe.cost?.total),
      history?.histories[0].summary.total,
    );
    assert.equal(
      detail?.recipe.cost?.lines[1].componentId,
      beverage.componentId,
    );
    assert.ok(detail!.recipe.cost!.lines[1].assumptions.length > 0);
    mock.mock.restore();
  }
});
