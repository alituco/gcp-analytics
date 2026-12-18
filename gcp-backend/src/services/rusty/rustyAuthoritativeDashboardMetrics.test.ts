import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import type { DbRustyAuthoritativeDailySalesTrafficRow } from "../../repositories/plumIngestion.repo";
import { adapterExecution } from "../accessV2/adapterTestSupport";
import { runWithAccessExecution } from "../accessV2/runtime";
import { withSharedSales } from "../sales/dashboardSources";
import {
  getRustyHourlySales,
  getRustyKpis,
  getRustyLeaderboard,
} from "./rusty.service";
import {
  aggregateRustyAuthoritativeRows,
  aggregateRustyAuthoritativeRowsByDate,
  aggregateRustyAuthoritativeRowsByStore,
  buildRustyDaypartCoverage,
  getValidRustyStoreIds,
  rustyHorizonDays,
} from "./rustyAuthoritativeDashboardMetrics";

function dailyRow(
  input: Partial<DbRustyAuthoritativeDailySalesTrafficRow> &
    Pick<
      DbRustyAuthoritativeDailySalesTrafficRow,
      "store_key" | "business_date" | "net_sales" | "trans_count"
    >,
): DbRustyAuthoritativeDailySalesTrafficRow {
  return {
    store_id: Number(input.store_key),
    gross_sales: input.net_sales,
    tax: "0.00",
    no_data: false,
    source: "plum_pos",
    net_sales_source: "plum_pos",
    scraped_at: new Date("2026-09-02T00:00:00Z"),
    traffic_source: "plum_pos",
    traffic_status: "complete",
    ...input,
  };
}

test("authoritative dashboard aggregates use resolved sales and traffic", () => {
  const rows = [
    dailyRow({
      store_key: "03848",
      business_date: "2026-08-30",
      net_sales: "100.01",
      trans_count: 12,
      net_sales_source: "historical_override",
      traffic_source: "serving_fact_store_day",
    }),
    dailyRow({
      store_key: "3959",
      business_date: "2026-08-30",
      net_sales: "80.25",
      trans_count: 8,
      source: "toast_pos",
      net_sales_source: "toast_pos",
      traffic_source: "toast_pos",
    }),
    dailyRow({
      store_key: "3959",
      business_date: "2026-08-31",
      net_sales: "99.99",
      trans_count: 9,
      no_data: true,
      traffic_status: "no_data",
    }),
  ];

  assert.deepEqual(rustyHorizonDays(rows), [
    { storeKey: "3848", date: "2026-08-30", netCents: 10001, checks: 12 },
    { storeKey: "3959", date: "2026-08-30", netCents: 8025, checks: 8 },
  ]);
  assert.deepEqual(aggregateRustyAuthoritativeRows(rows), {
    netSalesCents: 18026,
    checkCount: 20,
  });
  assert.deepEqual(
    aggregateRustyAuthoritativeRows(rows, { storeIds: [3959] }),
    { netSalesCents: 8025, checkCount: 8 },
  );
  assert.deepEqual(
    aggregateRustyAuthoritativeRowsByDate(rows).get("2026-08-30"),
    { netSalesCents: 18026, checkCount: 20 },
  );
  assert.equal(
    aggregateRustyAuthoritativeRowsByStore(rows).get("3848")?.netSalesCents,
    10001,
  );
  assert.deepEqual(
    [...getValidRustyStoreIds(rows, [3848, 3959])].sort(),
    [3848, 3959],
  );
});

test("daypart coverage distinguishes fully missing and partial hourly data", () => {
  const dailyRows = [
    dailyRow({
      store_key: "3959",
      business_date: "2026-08-11",
      net_sales: "125.00",
      trans_count: 10,
      source: "toast_pos",
      net_sales_source: "toast_pos",
      traffic_source: "toast_pos",
    }),
    dailyRow({
      store_key: "3959",
      business_date: "2026-08-12",
      net_sales: "150.00",
      trans_count: 12,
      source: "toast_pos",
      net_sales_source: "toast_pos",
      traffic_source: "toast_pos",
    }),
    dailyRow({
      store_key: "3848",
      business_date: "2026-08-11",
      net_sales: "75.00",
      trans_count: 6,
    }),
    dailyRow({
      store_key: "3858",
      business_date: "2026-08-11",
      net_sales: "0.00",
      trans_count: 0,
    }),
  ];

  const coverage = buildRustyDaypartCoverage({
    dailyRows,
    hourlyRows: [
      {
        storeId: "3959",
        businessDate: "2026-08-12",
        netSalesCents: 15000,
        checkCount: 12,
      },
      // A returned all-zero row does not establish usable hourly coverage for
      // a positive-sales daily row.
      {
        storeId: "3848",
        businessDate: "2026-08-11",
        netSalesCents: 0,
        checkCount: 0,
      },
    ],
    storeNames: new Map([
      ["3959", "Dulles IAD"],
      ["3848", "Beaumont, TX"],
    ]),
  });

  assert.equal(coverage.isComplete, false);
  assert.deepEqual(coverage.excludedStores, [
    {
      storeId: "3848",
      storeName: "Beaumont, TX",
      salesDays: 1,
      coveredDays: 0,
      missingCurrentDays: 1,
      firstMissingDate: "2026-08-11",
      lastMissingDate: "2026-08-11",
      reason: "no_hourly_data",
    },
    {
      storeId: "3959",
      storeName: "Dulles IAD",
      salesDays: 2,
      coveredDays: 1,
      missingCurrentDays: 1,
      firstMissingDate: "2026-08-11",
      lastMissingDate: "2026-08-11",
      reason: "partial_hourly_data",
    },
  ]);
});

test("daypart coverage is complete when every sales-bearing day has hourly activity", () => {
  const coverage = buildRustyDaypartCoverage({
    dailyRows: [
      dailyRow({
        store_key: "3959",
        business_date: "2026-08-11",
        net_sales: "125.00",
        trans_count: 10,
        source: "toast_pos",
        net_sales_source: "toast_pos",
        traffic_source: "toast_pos",
      }),
    ],
    hourlyRows: [
      {
        storeId: "3959",
        businessDate: "2026-08-11",
        netSalesCents: 12500,
        checkCount: 10,
      },
    ],
    storeNames: new Map([["3959", "Dulles IAD"]]),
  });

  assert.deepEqual(coverage, { isComplete: true, excludedStores: [] });
});

test("hourly sales route each store-date to serving or Toast without overlap", async (t: TestContext) => {
  const executedSql: string[] = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      executedSql.push(
        (typeof query === "string" ? query : query.text)
          .replace(/\s+/g, " ")
          .trim(),
      );
      assert.deepEqual(values?.slice(0, 1), ["rusty_taco"]);
      return { rows: [], rowCount: 0 };
    },
  );

  await getRustyHourlySales({
    asOf: "2026-08-31",
    period: "WTD",
    allowedStoreIdNums: [3959],
    selectedStoreIdNum: null,
  });

  assert.equal(executedSql.length, 2);
  for (const sql of executedSql) {
    assert.match(sql, /FROM serving\.fact_store_hour h/);
    assert.match(sql, /FROM public\.toast_hourly_store_metrics h/);
    assert.match(sql, /FROM public\.pos_store_source_periods source_period/);
    assert.match(sql, /AND NOT EXISTS \(/);
    assert.match(sql, /AND EXISTS \(/);
    assert.match(sql, /source_period\.source_system = 'toast_pos'/);
  }
});

test("Rusty key metrics use the report/export authoritative daily resolver", async (t: TestContext) => {
  const authoritativeSql: string[] = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = (typeof query === "string" ? query : query.text)
        .replace(/\s+/g, " ")
        .trim();

      if (sql.includes("LEFT JOIN franchisees")) {
        return {
          rows: [
            {
              store_key: "3959",
              display_name: "Dulles IAD",
              owner_franchisee_id: 1,
              franchisee_name: "Dulles",
              comp: true,
            },
            {
              store_key: "3848",
              display_name: "Beaumont, TX",
              owner_franchisee_id: 2,
              franchisee_name: "Beaumont",
              comp: true,
            },
          ],
          rowCount: 2,
        };
      }

      if (sql.includes("FROM public.pos_daily_store_sales_canonical p")) {
        authoritativeSql.push(sql);
        const businessDate = String(values?.[1] ?? "");
        const current = businessDate === "2026-09-01";
        return {
          rows: [
            {
              store_id: 3959,
              store_key: "3959",
              business_date: businessDate,
              net_sales: current ? "100.00" : "80.00",
              gross_sales: current ? "110.00" : "88.00",
              tax: current ? "8.00" : "6.00",
              canonical_trans_count: current ? 10 : 8,
              override_trans_count: null,
              net_sales_overridden: false,
              serving_check_count: current ? 11 : 9,
              no_data: false,
              source: current ? "toast_pos" : "plum_pos",
              scraped_at: new Date("2026-09-02T00:00:00Z"),
            },
            ...(!current
              ? [
                  {
                    store_id: 3848,
                    store_key: "3848",
                    business_date: businessDate,
                    net_sales: "20.00",
                    gross_sales: "22.00",
                    tax: "1.50",
                    canonical_trans_count: 2,
                    override_trans_count: null,
                    net_sales_overridden: false,
                    serving_check_count: 2,
                    no_data: false,
                    source: "plum_pos",
                    scraped_at: new Date("2026-09-02T00:00:00Z"),
                  },
                ]
              : []),
          ],
          rowCount: current ? 1 : 2,
        };
      }

      assert.fail(`Unexpected query: ${sql}`);
    },
  );

  const kpis = await getRustyKpis(
    "2026-09-01",
    "1D",
    [3959, 3848],
    [3959, 3848],
    false,
  );

  assert.equal(authoritativeSql.length, 2);
  authoritativeSql.forEach((sql) => {
    assert.match(
      sql,
      /LEFT JOIN public\.rusty_daily_store_sales_overrides historical/,
    );
    assert.match(sql, /LEFT JOIN serving\.fact_store_day serving/);
  });
  assert.deepEqual(
    kpis.map(({ label, value, previousValue, changePercent }) => ({
      label,
      value,
      previousValue,
      changePercent,
    })),
    [
      {
        label: "Total System Sales",
        value: 100,
        previousValue: 100,
        changePercent: 0,
      },
      {
        label: "Total Checks (Comp)",
        value: 10,
        previousValue: 10,
        changePercent: 0,
      },
      {
        label: "Average Check",
        value: 10,
        previousValue: 10,
        changePercent: 0,
      },
      {
        label: "Comp Sales",
        value: 100,
        previousValue: 100,
        changePercent: 0,
      },
    ],
  );
});

test("System KPIs include removed stores in both years while comp stays on the checklist", async (t) => {
  const scopes: unknown[] = [];
  const currentSales = new Map([
    [536, [100, 10]],
    [3848, [200, 10]],
    [3856, [60, 2]],
    [3972, [30, 3]],
  ]);
  const priorSales = new Map([
    [536, [80, 10]],
    [3848, [160, 8]],
    [3856, [50, 2]],
    [3972, [30, 3]],
  ]);
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof query === "string" ? query : query.text;
      if (sql.includes("LEFT JOIN franchisees")) {
        return {
          rows: [...currentSales.keys()].map((storeId) => ({
            store_key: String(storeId),
            display_name: `Store ${storeId}`,
            owner_franchisee_id: 1,
            franchisee_name: "Owner",
            comp: true,
          })),
        };
      }
      if (sql.includes("FROM public.pos_daily_store_sales_canonical p")) {
        const storeIds = (values?.[3] as string[]).map(Number);
        scopes.push(storeIds);
        const businessDate = String(values?.[1]);
        const sales = businessDate === "2026-09-01" ? currentSales : priorSales;
        return {
          rows: storeIds.map((storeId) => {
            const [netSales, checks] = sales.get(storeId)!;
            return {
              store_id: storeId,
              store_key: String(storeId),
              business_date: businessDate,
              net_sales: String(netSales),
              gross_sales: String(netSales),
              tax: "0",
              canonical_trans_count: checks,
              override_trans_count: null,
              net_sales_overridden: false,
              serving_check_count: checks,
              no_data: false,
              source: "plum_pos",
              scraped_at: new Date("2026-09-02T00:00:00Z"),
            };
          }),
        };
      }
      assert.fail(`Unexpected query: ${sql}`);
    },
  );

  const kpis = await getRustyKpis(
    "2026-09-01",
    "1D",
    [536, 3848],
    [536, 3848, 3856, 3972],
  );
  assert.deepEqual(scopes, [
    [536, 3848, 3856, 3972],
    [536, 3848, 3856, 3972],
  ]);
  const values = new Map(
    kpis.map((kpi) => [kpi.label, [kpi.value, kpi.previousValue]]),
  );
  assert.deepEqual(values.get("Total System Sales"), [390, 320]);
  // All four stores are marked comp in metadata. Removing a store from the
  // checklist must still exclude it from comp without deleting its System sales.
  assert.deepEqual(values.get("Comp Sales"), [300, 240]);
  assert.deepEqual(values.get("Total Checks (Comp)"), [20, 18]);
  assert.deepEqual(values.get("Average Check"), [15.6, 13.91]);

  scopes.length = 0;
  const filtered = await getRustyKpis("2026-09-01", "1D", [3848], [3848]);
  assert.deepEqual(scopes, [[3848], [3848]]);
  assert.deepEqual([filtered[0].value, filtered[0].previousValue], [200, 160]);

  scopes.length = 0;
  const empty = await getRustyKpis("2026-09-01", "1D", [], []);
  assert.deepEqual(scopes, []);
  assert.ok(empty.every((kpi) => kpi.value === 0 && kpi.previousValue === 0));
});

test("Rusty keeps system totals, COMP traffic and corporate eligibility on the shared daily reader", async (t) => {
  const day = (store: number, date: string, sales: number, checks: number) => ({
    id: String(store),
    store_key: String(store),
    comp: store === 3856,
    day: date,
    cents: String(sales * 100),
    checks,
  });
  const facts = [
    // The corporate store is closed for a day. It still counts for COMP.
    day(536, "2025-11-25", 50, 5),
    day(536, "2025-11-27", 50, 5),
    day(536, "2024-11-27", 50, 5),
    // This store started recently. Its sales are in the headline only.
    day(3848, "2025-11-26", 70, 4),
    // Eligible for System, outside the current checklist.
    day(3856, "2025-11-26", 50, 5),
    day(3856, "2024-11-27", 25, 5),
  ];
  const scopes: unknown[] = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof query === "string" ? query : query.text;
      if (sql.includes("LEFT JOIN franchisees")) return { rows: facts };
      assert.match(sql, /sales_history\.sales_daily/);
      if (sql.includes("AS cents")) {
        scopes.push(values?.[3]);
        return { rows: facts };
      }
      assert.equal(values?.[1], "2025-11-26", "No second unpaired LY read");
      return {
        rows: facts
          .filter((r) => r.day === "2025-11-26")
          .map((r) => ({
            store_key: r.store_key,
            business_date: r.day,
            net_sales: String(Number(r.cents) / 100),
            trans_count: r.checks,
            no_data: false,
          })),
      };
    },
  );
  const cards = await withSharedSales("rusty_taco", "daily", () =>
    getRustyKpis("2025-11-26", "1D", [536, 3848], [536, 3848, 3856]),
  );
  assert.deepEqual(scopes, [["536", "3848", "3856"]]);
  assert.deepEqual(
    cards.map((k) => [k.label, k.value, k.previousValue, k.changePercent]),
    [
      ["Total System Sales", 120, 75, -33.3],
      ["Total Checks (Comp)", 0, 5, -100],
      ["Average Check", 13.33, 7.5, 33.3],
      ["Comp Sales", 0, 50, -100],
    ],
  );
});

test("Rusty Average Check stays unavailable when eligible checks are zero", async (t) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = typeof query === "string" ? query : query.text;
    const store = { id: "3900", store_key: "3900", comp: true };
    if (sql.includes("LEFT JOIN franchisees")) return { rows: [store] };
    assert.match(sql, /sales_history\.sales_daily/);
    if (sql.includes("AS cents"))
      return {
        rows: [
          { ...store, day: "2025-11-26", cents: "0", checks: 0 },
          { ...store, day: "2024-11-27", cents: "5000", checks: 5 },
        ],
      };
    return { rows: [] };
  });
  const cards = await withSharedSales("rusty_taco", "daily", () =>
    getRustyKpis("2025-11-26", "1D", [3900]),
  );
  assert.equal(cards[2].value, 0);
  assert.equal(cards[2].previousValue, 10);
  assert.equal(cards[2].changePercent, null);
});

test("Rusty monthly cards and ranking both exclude the edge of a long gap", async (t) => {
  const store = { id: "11", store_key: "1", comp: true };
  const access = adapterExecution("rusty_taco", [
    { storeId: 11, startDate: "2024-10-20", endDateExclusive: null },
  ]);
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = typeof query === "string" ? query : query.text;
    if (sql.includes("FROM public.stores s LEFT JOIN public.franchisees"))
      return { rows: [store] };
    assert.match(sql, /sales_history\.sales_daily/);
    assert.match(sql, /access_window\.store_id = d\.store_id/);
    if (sql.includes("AS cents"))
      return {
        rows: [
          { ...store, day: "2025-11-01", cents: "2000", checks: 2 },
          { ...store, day: "2025-11-02", cents: "1000", checks: 1 },
          // The first LY day (Nov 2) is missing, along with all six preceding dates.
          { ...store, day: "2024-11-03", cents: "800", checks: 1 },
        ],
      };
    return {
      rows: [
        {
          ...store,
          business_date: "2025-11-01",
          net_sales: "20",
          trans_count: 2,
          no_data: false,
        },
        {
          ...store,
          business_date: "2025-11-02",
          net_sales: "10",
          trans_count: 1,
          no_data: false,
        },
      ],
    };
  });
  await runWithAccessExecution(access, () =>
    withSharedSales("rusty_taco", "daily", async () => {
      const cards = await getRustyKpis("2025-11-30", "1M", [1]);
      const { topPerformers } = await getRustyLeaderboard(
        "2025-11-30",
        "1M",
        [1],
      );
      assert.equal(cards[3].changePercent, 25);
      assert.equal(topPerformers[0].compSalesPercent, 25);
      assert.equal(topPerformers[0].sales, 30);
      assert.equal(topPerformers[0].customerServiceRating, null);
    }),
  );
});
