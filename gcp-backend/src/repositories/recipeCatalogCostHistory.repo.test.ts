import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import {
  getCatalogRecipeCostHistory,
  getCatalogLatestRecipeCosts,
  getCatalogMealRecipePrices,
} from "./recipeCatalogCostHistory.repo";
import tractor from "../services/recipeCatalog/rules/drinks/tractorServingEstimate.v1.json";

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

test("saved good product matches clear only mapping assumptions consistently across list, detail and sold-meal prices", async (t) => {
  let decision: "good" | "unsure" | null = null;
  t.mock.method(pool, "query", async (sql: string) => {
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

test("approved equivalent products retain independent density, drained-yield and recipe-portion assumptions", async (t) => {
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
                assumptionLabel:
                  "Assumption — Ops pending: estimated serving portion",
              },
            }
          : {}),
      },
    ],
  }));
  t.mock.method(pool, "query", async (sql: string) => {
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
        pack: "1 x 1 GAL",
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
    assert.equal(price.complete, true);
    assert.equal(list.costs.get(id)!.assumptionBased, true);
    assert.equal(price.assumptions.length, 1);
    assert.doesNotMatch(
      price.assumptions.join(" "),
      /Ingredient equivalents used/,
    );
    assert.deepEqual(price.opsConfirmations, []);
    assert.match(
      price.assumptions[0],
      id === "density"
        ? /density/
        : id === "drained"
          ? /drained usable weight/
          : /serving portion/,
    );
    assert.equal(price.total, 0.1);
  }
});
test("history restricts prices to active import and approved ingredient links, preserving monthly store totals", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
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
  t.mock.method(pool, "query", async () => {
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
    assert.deepEqual(params, ["mooyah", ["2026-import"], ["i"]]);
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
  t.mock.method(pool, "query", async (_sql: string, params: unknown[]) => {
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
  t.mock.method(pool, "query", async () => {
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

test("named Tractor detail histories load yield validation dependencies without charging the prep a second time", async (t) => {
  for (const rule of tractor.namedFlavorMenus) {
    const batch = tractor.batches.find(
      (entry) => entry.prepId === rule.prepId,
    )!;
    const mock = t.mock.method(
      pool,
      "query",
      async (sql: string, params: unknown[]) => {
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
        assert.deepEqual(params, ["mooyah", ["active"], ["concentrate"]]);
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
