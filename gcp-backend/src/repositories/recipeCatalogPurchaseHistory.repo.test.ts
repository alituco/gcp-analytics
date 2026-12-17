import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../config/db";
import {
  getCatalogPurchaseHistory,
  getLinkedIngredientPurchaseHistory,
} from "./recipeCatalogPurchaseHistory.repo";

test("ingredient and product requests share two history slots and release them on failure", async (t) => {
  let active = 0;
  let peak = 0;
  let sources = 0;
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("FROM recipe_catalog.product_match_reviews"))
      return { rows: [] };
    assert.match(sql, /FROM recipe_catalog.purchase_imports/);
    const call = ++sources;
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    if (call === 1) throw new Error("read failed");
    return { rows: [] };
  });
  const products = Array.from({ length: 5 }, (_, index) => ({
    productId: String(index),
    sku: String(index),
    mappingStatus: "accepted" as const,
  }));
  const ingredient = () =>
    getLinkedIngredientPurchaseHistory(
      "mooyah",
      [{ ingredientId: "input", name: "Input" }],
      new Map([["input", products]]),
    );
  const [failed, first, second] = await Promise.allSettled([
    getCatalogPurchaseHistory("mooyah", "standalone"),
    ingredient(),
    ingredient(),
  ]);
  assert.equal(failed.status, "rejected");
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "fulfilled");
  assert.equal(sources, 11);
  assert.equal(peak, 2);
  assert.equal(active, 0);
  peak = 0;
  await ingredient();
  assert.equal(peak, 2, "a failed query must not leak a slot");
});

test("an aborted ingredient drops queued work without canceling in-flight SQL or leaking slots", async (t) => {
  let finishReads!: () => void;
  const barrier = new Promise<void>((resolve) => {
    finishReads = resolve;
  });
  let reads = 0;
  const active = new AbortController();
  const queued = new AbortController();
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("FROM recipe_catalog.product_match_reviews"))
      return { rows: [] };
    assert.match(sql, /FROM recipe_catalog.purchase_imports/);
    reads++;
    await barrier;
    return { rows: [] };
  });
  const products = Array.from({ length: 18 }, (_, i) => ({
    productId: String(i),
    sku: String(i),
    mappingStatus: "accepted" as const,
  }));
  const history = getLinkedIngredientPurchaseHistory(
    "mooyah",
    [{ ingredientId: "input", name: "Input" }],
    new Map([["input", products]]),
    undefined,
    { signal: active.signal },
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reads, 2);
  const pending = getCatalogPurchaseHistory(
    "mooyah",
    "queued",
    undefined,
    queued.signal,
  );
  queued.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(
    getCatalogPurchaseHistory(
      "mooyah",
      "already-aborted",
      undefined,
      queued.signal,
    ),
    { name: "AbortError" },
  );
  active.abort();
  const next = getCatalogPurchaseHistory("mooyah", "new");
  assert.equal(reads, 2);
  finishReads();
  await assert.rejects(history, { name: "AbortError" });
  await next;
  assert.equal(reads, 3);
});

test("canceling while status counts run skips the following store totals query", async (t) => {
  const controller = new AbortController();
  const query = t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "a",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    assert.match(sql, /GROUP BY o.status/);
    controller.abort();
    return { rows: [] };
  });
  await assert.rejects(
    getCatalogPurchaseHistory("mooyah", "p", undefined, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(query.mock.callCount(), 2);
});

test("wrong ingredient/product pairs are excluded without hiding the product from another ingredient", async (t) => {
  const queried: string[] = [];
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM recipe_catalog.product_match_reviews")) {
      assert.match(sql, /decision='bad'/);
      assert.deepEqual(values, [
        "mooyah",
        ["cheese", "other"],
        ["wrong", "good"],
      ]);
      return { rows: [{ ingredient_id: "cheese", product_id: "wrong" }] };
    }
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_file: "purchases.csv",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    const product = String(values[1]);
    if (sql.includes("GROUP BY o.status")) {
      queried.push(product);
      return { rows: [{ status: "eligible", count: "1" }] };
    }
    return {
      rows: [
        {
          supplier: "Sysco",
          dc: "SYSCO",
          pack: "4 x 5 LB",
          pack_key: "4x5 LB",
          date: "2026-02-01",
          price: "40",
          total_spend: "40",
          total_cases: "1",
          store_count: "1",
          observation_count: "1",
        },
      ],
    };
  });
  const products = new Map([
    [
      "cheese",
      [
        {
          productId: "wrong",
          sku: "001",
          mappingStatus: "accepted" as const,
          matchKind: "ingredient_equivalent",
        },
        {
          productId: "good",
          sku: "002",
          mappingStatus: "accepted" as const,
          matchKind: "ingredient_equivalent",
          reviewDecision: "good" as const,
        },
      ],
    ],
    [
      "other",
      [{ productId: "wrong", sku: "001", mappingStatus: "accepted" as const }],
    ],
  ]);
  const result = await getLinkedIngredientPurchaseHistory(
    "mooyah",
    [
      { ingredientId: "cheese", name: "Cheese" },
      { ingredientId: "other", name: "Other" },
    ],
    products,
  );
  assert.deepEqual(
    result.priceHistory.map((row) => [row.ingredientId, row.productId]),
    [
      ["cheese", "good"],
      ["other", "wrong"],
    ],
  );
  assert.deepEqual(queried.sort(), ["good", "wrong"]);
  assert.equal(result.priceHistory[0].reviewDecision, "good");
  assert.equal(
    result.priceHistory[0].matchKind,
    "ingredient_equivalent",
    "review does not erase original matching evidence",
  );
  assert.equal(
    products.get("cheese")?.length,
    2,
    "links remain visible for evidence and review",
  );
});

test("rejecting every linked product leaves ingredient history empty instead of borrowing the rejected product's purchases", async (t) => {
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM recipe_catalog.product_match_reviews"))
      return { rows: [{ ingredient_id: "ingredient", product_id: "wrong" }] };
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_file: "purchases.csv",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    assert.equal(
      values[1],
      null,
      "no excluded product may be loaded as fallback",
    );
    return { rows: [] };
  });
  const result = await getLinkedIngredientPurchaseHistory(
    "mooyah",
    [{ ingredientId: "ingredient", name: "Input" }],
    new Map([
      [
        "ingredient",
        [
          {
            productId: "wrong",
            sku: "001",
            mappingStatus: "accepted" as const,
          },
        ],
      ],
    ]),
  );
  assert.deepEqual(result.priceHistory, []);
});

test("explicit source-product inspection retains purchasing history after its only ingredient match is rejected", async (t) => {
  let reviewQueries = 0;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM recipe_catalog.product_match_reviews")) {
      reviewQueries++;
      return { rows: [{ ingredient_id: "ingredient", product_id: "wrong" }] };
    }
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "active",
            year: 2026,
            source_file: "purchases.csv",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    if (values[1] === null) return { rows: [] };
    assert.equal(values[1], "wrong");
    if (sql.includes("GROUP BY o.status"))
      return { rows: [{ status: "eligible", count: "1" }] };
    return {
      rows: [
        {
          supplier: "Sysco",
          dc: "SYSCO",
          pack: "4 x 5 LB",
          pack_key: "4x5 LB",
          date: "2026-02-01",
          price: "40",
          total_spend: "40",
          total_cases: "1",
          store_count: "1",
          observation_count: "1",
        },
      ],
    };
  });
  const ingredients = [{ ingredientId: "ingredient", name: "Input" }];
  const products = new Map([
    [
      "ingredient",
      [{ productId: "wrong", sku: "001", mappingStatus: "accepted" as const }],
    ],
  ]);
  const ingredientCostHistory = await getLinkedIngredientPurchaseHistory(
    "mooyah",
    ingredients,
    products,
  );
  const sourceInspection = await getLinkedIngredientPurchaseHistory(
    "mooyah",
    ingredients,
    products,
    undefined,
    { includeRejected: true },
  );
  assert.deepEqual(ingredientCostHistory.priceHistory, []);
  assert.equal(sourceInspection.priceHistory.length, 1);
  assert.equal(sourceInspection.priceHistory[0].productId, "wrong");
  assert.equal(sourceInspection.priceHistory[0].points[0].price, "40");
  assert.equal(
    reviewQueries,
    1,
    "source inspection must explicitly bypass ingredient-cost exclusion",
  );
});

test("ingredient history follows explicit supplier links, keeps tentative mappings separate and counts each product once", async (t) => {
  const queried: string[] = [];
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    assert.equal(values[0], "mooyah");
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "import",
            source_file: "source.csv",
            source_start: "2025-01-01",
            source_end: "2025-12-31",
          },
        ],
      };
    const product = String(values[1]);
    if (sql.includes("GROUP BY o.status")) {
      queried.push(product);
      return { rows: [{ status: "eligible", count: "1" }] };
    }
    return {
      rows: [
        {
          supplier: product,
          dc: product,
          pack: "2 x 5 LB",
          pack_key: "2x5 LB",
          date: "2025-02-11",
          price: "40",
          total_spend: "80",
          total_cases: "2",
          store_count: "1",
          observation_count: "1",
        },
      ],
    };
  });
  const products = new Map([
    [
      "chicken",
      [
        {
          productId: "bek",
          sku: "001",
          mappingStatus: "accepted" as const,
          costingPack: "1 x 10 LB",
          conversionReason: "Assumption — Ops pending: saved density",
        },
        {
          productId: "gordon",
          sku: "002",
          mappingStatus: "needs_review" as const,
        },
      ],
    ],
    [
      "other",
      [{ productId: "bek", sku: "001", mappingStatus: "accepted" as const }],
    ],
  ]);
  const result = await getLinkedIngredientPurchaseHistory(
    "mooyah",
    [
      { ingredientId: "chicken", name: "Chicken" },
      { ingredientId: "other", name: "Other", mappingStatus: "needs_review" },
    ],
    products,
    2025,
  );
  assert.deepEqual(queried.sort(), ["bek", "gordon"]);
  assert.equal(result.priceHistoryMetadata.matchedObservationCount, 2);
  assert.equal(result.priceHistory.length, 3);
  assert.deepEqual(
    result.priceHistory.map((s) => [
      s.ingredientId,
      s.productId,
      s.mappingStatus,
    ]),
    [
      ["chicken", "bek", "accepted"],
      ["chicken", "gordon", "needs_review"],
      ["other", "bek", "needs_review"],
    ],
  );
  assert.equal(new Set(result.priceHistory.map((s) => s.id)).size, 3);
  assert.equal(
    result.priceHistory[0].conversionReason,
    "Assumption — Ops pending: saved density",
  );
  assert.equal(result.priceHistory[0].costingPack, "1 x 10 LB");
  assert.equal(result.priceHistory[0].pack, "2 x 5 LB");
  assert.equal(result.priceHistory[2].conversionReason, undefined);
});

test("product history uses positive CS weighted daily prices in separate DC/pack series", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    calls++;
    if (calls === 1) {
      assert.deepEqual(values, ["mooyah", 2025]);
      return {
        rows: [
          {
            id: "import",
            source_file: "source.csv",
            source_start: "2025-01-01",
            source_end: "2025-12-31",
          },
        ],
      };
    }
    assert.deepEqual(values, ["mooyah", "product", ["import"]]);
    if (calls === 2)
      return {
        rows: [
          { status: "eligible", count: "5" },
          { status: "credit", count: "1" },
          { status: "unsupported_billing_unit", count: "1" },
        ],
      };
    assert.match(sql, /sum\(spend\)\/NULLIF\(sum\(cases\),0\)/);
    assert.match(sql, /o.order_uom = 'CS' AND o.spend > 0 AND o.cases > 0/);
    assert.match(sql, /GROUP BY supplier,dc,pack_key,purchase_date/);
    assert.doesNotMatch(sql, /avg\(/i);
    assert.match(
      sql,
      /GROUP BY o.supplier,o.dc,o.pack_key,o.purchase_date,viewer.store_key/,
    );
    assert.match(sql, /jsonb_agg\(jsonb_build_object/);
    return {
      rows: [
        {
          supplier: "Ben E. Keith",
          dc: "PLANT CITY",
          pack: "1 x 15 LB",
          pack_key: "1x15 LB",
          date: "2025-02-11",
          price: "50.471111",
          stores: [
            {
              storeId: "141",
              totalSpend: "200",
              totalCases: "4",
              observationCount: 1,
            },
            {
              storeId: "164",
              totalSpend: "150",
              totalCases: "3",
              observationCount: 1,
            },
            {
              storeId: "200",
              totalSpend: "104.24",
              totalCases: "2",
              observationCount: 1,
            },
          ],
          total_spend: "454.24",
          total_cases: "9",
          store_count: "3",
          observation_count: "3",
        },
        {
          supplier: "Ben E. Keith",
          dc: "PLANT CITY",
          pack: "1 x 15 LB",
          pack_key: "1x15 LB",
          date: "2025-02-12",
          price: "50.000000",
          total_spend: "100",
          total_cases: "2",
          store_count: "1",
          observation_count: "1",
        },
        {
          supplier: "Ben E. Keith",
          dc: "DALLAS",
          pack: "1 x 15 LB",
          pack_key: "1x15 LB",
          date: "2025-02-11",
          price: "48",
          total_spend: "48",
          total_cases: "1",
          store_count: "1",
          observation_count: "1",
        },
      ],
    };
  });
  const result = await getCatalogPurchaseHistory("mooyah", "product", 2025);
  assert.equal(result.priceHistory.length, 2);
  assert.equal(result.priceHistory[0]?.points[0]?.price, "50.471111");
  assert.equal(result.priceHistory[0]?.unit, "USD / case");
  assert.equal(result.priceHistory[0]?.scope, "all_stores");
  assert.equal(result.priceHistory[0]?.dc, "PLANT CITY");
  assert.deepEqual(
    result.priceHistory[0].points[0].stores.map((s) => s.storeId),
    ["141", "164", "200"],
  );
  assert.equal(
    result.priceHistory[0].points[0].stores.reduce(
      (n, s) => n + Number(s.totalCases),
      0,
    ),
    9,
  );
  assert.equal(result.priceHistoryMetadata.matchedObservationCount, 7);
  assert.equal(result.priceHistoryMetadata.excludedObservationCount, 2);
  assert.deepEqual(result.priceHistoryMetadata.exclusions, {
    credit: 1,
    unsupported_billing_unit: 1,
  });
});
test("unmatched products return no substituted prices while retaining source coverage metadata", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => ({
    rows: sql.includes("FROM recipe_catalog.purchase_imports")
      ? [
          {
            id: "import",
            source_file: "source.csv",
            source_start: "2025-01-01",
            source_end: "2025-12-31",
          },
        ]
      : [],
  }));
  const result = await getCatalogPurchaseHistory("mooyah", "unmatched", 2025);
  assert.deepEqual(result.priceHistory, []);
  assert.equal(result.priceHistoryMetadata.matchedObservationCount, 0);
  assert.equal(result.priceHistoryMetadata.sourceStart, "2025-01-01");
});
test("missing optional migration leaves product identity usable; other database failures surface", async (t) => {
  const mock = t.mock.method(pool, "query", async () => {
    throw Object.assign(new Error("no table"), { code: "42P01" });
  });
  assert.deepEqual(
    (await getCatalogPurchaseHistory("mooyah", "product", 2025)).priceHistory,
    [],
  );
  mock.mock.mockImplementation(async () => {
    throw new Error("connection failed");
  });
  await assert.rejects(
    () => getCatalogPurchaseHistory("mooyah", "product", 2025),
    /connection failed/,
  );
});

test("explicit 2026 purchase history uses the selected import with bounded observation dates", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (++calls === 1) {
      assert.deepEqual(values, ["mooyah", 2026]);
      assert.match(sql, /year = \$2/);
      return {
        rows: [
          {
            id: "2026-import",
            source_file: "daily-2026.csv",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    }
    assert.deepEqual(values, ["mooyah", "product", ["2026-import"]]);
    assert.match(
      sql,
      /purchase_date >= GREATEST\(imported.source_start,make_date\(imported.year,1,1\)\)/,
    );
    return { rows: [] };
  });
  const result = await getCatalogPurchaseHistory("mooyah", "product", 2026);
  assert.equal(calls, 3);
  assert.equal(result.priceHistoryMetadata.year, 2026);
  assert.equal(result.priceHistoryMetadata.sourceEnd, "2026-10-22");
});

test("default product history spans all active imports and bounds each observation by its own import year and source dates", async (t) => {
  let calls = 0;
  t.mock.method(pool, "query", async (sql: string, params: unknown[]) => {
    if (++calls === 1) {
      assert.deepEqual(params, ["mooyah"]);
      assert.match(sql, /status = 'active'/);
      assert.doesNotMatch(sql, /AND year =/);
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
      "product",
      ["2025-import", "2026-import"],
    ]);
    assert.equal(
      sql.match(
        /o\.brand_key=\$1 AND o\.product_id=\$2 AND o\.import_id=ANY\(\$3::uuid\[\]\)/g,
      )?.length,
      2,
      "filter both individual reviews and iTrade formats before costing",
    );
    assert.match(sql, /recipe_catalog\.itrade_case_quantity\(/);
    assert.doesNotMatch(
      sql,
      /recipe_catalog\.itrade_format_prices|scoped_link/,
    );
    assert.match(sql, /o.import_id = ANY\(\$3::uuid\[\]\)/);
    assert.match(sql, /imported.status='active'/);
    assert.match(
      sql,
      /purchase_date >= GREATEST\(imported.source_start,make_date\(imported.year,1,1\)\)/,
    );
    assert.match(
      sql,
      /purchase_date <= LEAST\(imported.source_end,make_date\(imported.year,12,31\)\)/,
    );
    if (calls === 2) return { rows: [{ status: "eligible", count: "2" }] };
    return {
      rows: ["2025-12-20", "2026-10-22"].map((date) => ({
        supplier: "Vendor",
        dc: "Depot",
        pack: "1 x 10 LB",
        pack_key: "1x10LB",
        date,
        price: "20",
        total_spend: "20",
        total_cases: "1",
        store_count: "1",
        observation_count: "1",
      })),
    };
  });
  const result = await getCatalogPurchaseHistory("mooyah", "product");
  assert.equal(result.priceHistoryMetadata.year, null);
  assert.equal(result.priceHistoryMetadata.sourceStart, "2025-01-01");
  assert.equal(result.priceHistoryMetadata.sourceEnd, "2026-10-22");
  assert.deepEqual(result.priceHistoryMetadata.sourceFiles, [
    "2025.csv",
    "2026.csv",
  ]);
  assert.equal(result.priceHistory.length, 1);
  assert.deepEqual(
    result.priceHistory[0].points.map((point) => point.date),
    ["2025-12-20", "2026-10-22"],
  );
});

test("ingredient and linked product price histories convert only observed approved five-gallon pails", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "i",
            year: 2026,
            source_file: "2026.csv",
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    if (sql.includes("GROUP BY o.status"))
      return { rows: [{ status: "eligible", count: "2" }] };
    return {
      rows: ["1 x 5 GAL", "4 x 1 GAL"].map((pack) => ({
        supplier: "Sysco",
        dc: "Depot",
        pack,
        pack_key: pack,
        date: "2026-10-22",
        price: "55",
        total_spend: "55",
        total_cases: "1",
        store_count: "1",
        observation_count: "1",
        stores: [
          {
            storeId: "A",
            totalSpend: "55",
            totalCases: "1",
            observationCount: 1,
          },
        ],
      })),
    };
  });
  const result = await getLinkedIngredientPurchaseHistory(
    "mooyah",
    [{ ingredientId: "pickle", name: "Pickles" }],
    new Map([
      [
        "pickle",
        [
          {
            productId: "p",
            ingredientSourceId: "1090",
            supplier: "Sysco",
            sku: "1537711",
            mappingStatus: "accepted",
          },
        ],
      ],
    ]),
  );
  const pail = result.priceHistory.find((s) => s.pack === "1 x 5 GAL")!;
  const gallons = result.priceHistory.find((s) => s.pack === "4 x 1 GAL")!;
  assert.equal(pail.costingPack, "1 x 22 LB");
  assert.match(pail.conversionReason!, /^Ops confirmed/);
  assert.equal(gallons.costingPack, undefined);
  assert.equal(pail.points[0].totalSpend, "55");
  assert.equal(pail.points[0].stores[0].totalCases, "1");
});

test("approved held-pack recovery is counted separately while raw credit and identity holds stay excluded", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "i",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    assert.match(sql, /o.reported_case_price>0/);
    assert.match(sql, /o.status='pack_unverified'/);
    if (sql.includes("GROUP BY o.status"))
      return {
        rows: [
          { status: "pack_unverified", count: "3", recovered_count: "2" },
          { status: "credit", count: "1", recovered_count: "0" },
        ],
      };
    return { rows: [] };
  });
  const result = await getCatalogPurchaseHistory("mooyah", "p");
  assert.equal(result.priceHistoryMetadata.matchedObservationCount, 4);
  assert.equal(
    result.priceHistoryMetadata.appliedPackRecoveryObservationCount,
    2,
  );
  assert.equal(result.priceHistoryMetadata.excludedObservationCount, 2);
  assert.deepEqual(result.priceHistoryMetadata.exclusions, {
    pack_unverified: 1,
    credit: 1,
  });
});

test("known identity recovery has separate provenance and never removes unrelated source holds", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    if (sql.includes("FROM recipe_catalog.purchase_imports"))
      return {
        rows: [
          {
            id: "i",
            year: 2026,
            source_start: "2026-01-01",
            source_end: "2026-10-22",
          },
        ],
      };
    if (sql.includes("GROUP BY o.status"))
      return {
        rows: [
          { status: "identity_conflict", count: "577", recovered_count: "576" },
          { status: "credit", count: "6", recovered_count: "0" },
          {
            status: "unsupported_billing_unit",
            count: "52",
            recovered_count: "0",
          },
        ],
      };
    return { rows: [] };
  });
  const result = await getCatalogPurchaseHistory("mooyah", "p");
  assert.equal(
    result.priceHistoryMetadata.appliedPackRecoveryObservationCount,
    0,
  );
  assert.equal(
    result.priceHistoryMetadata.appliedIdentityRecoveryObservationCount,
    576,
  );
  assert.equal(result.priceHistoryMetadata.exclusions.identity_conflict, 1);
  assert.equal(result.priceHistoryMetadata.exclusions.credit, 6);
  assert.equal(
    result.priceHistoryMetadata.exclusions.unsupported_billing_unit,
    52,
  );
  assert.ok(
    result.priceHistoryMetadata.approvedIdentityRecoverySources.some((source) =>
      source.endsWith("purchases.json"),
    ),
  );
});
