import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import type { DbRustyAuthoritativeDailySalesTrafficRow } from "../../repositories/plumIngestion.repo";
import { getRustyHourlySales, getRustyKpis } from "./rusty.service";
import {
  aggregateRustyAuthoritativeRows,
  aggregateRustyAuthoritativeRowsByDate,
  aggregateRustyAuthoritativeRowsByStore,
  buildRustyDaypartCoverage,
  getValidRustyStoreIds,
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
