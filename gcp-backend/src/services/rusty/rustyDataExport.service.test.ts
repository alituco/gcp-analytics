import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import {
  DAILY_SALES_TRAFFIC_EXPORT_COLUMNS,
  buildRustyDailySalesTrafficCsv,
} from "./rustyDataExport.service";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

function mockRustyExportQueries(
  t: TestContext,
  queries: string[],
  dailyRows: Record<string, unknown>[] = [
    {
      store_id: 101,
      store_key: "3848",
      business_date: "2025-01-01",
      net_sales: "123.45",
      gross_sales: "140.00",
      tax: "10.00",
      canonical_trans_count: 0,
      override_trans_count: null,
      net_sales_overridden: false,
      serving_check_count: 17,
      no_data: false,
      source: "plum_pos",
      scraped_at: new Date("2026-08-01T00:00:00Z"),
    },
    {
      store_id: 101,
      store_key: "3848",
      business_date: "2025-01-02",
      net_sales: "0.00",
      gross_sales: "0.00",
      tax: "0.00",
      canonical_trans_count: 0,
      override_trans_count: null,
      net_sales_overridden: false,
      serving_check_count: null,
      no_data: true,
      source: "plum_pos",
      scraped_at: new Date("2026-08-01T00:00:00Z"),
    },
  ],
) {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      queries.push(sql);

      if (/FROM public\.pos_daily_store_sales_canonical p/.test(sql)) {
        assert.deepEqual(values, [
          "rusty_taco",
          "2025-01-01",
          "2025-01-02",
          ["3848"],
        ]);
        return {
          rows: dailyRows,
          rowCount: dailyRows.length,
        };
      }

      if (/FROM stores s LEFT JOIN franchisees f/.test(sql)) {
        assert.deepEqual(values, ["rusty_taco"]);
        return {
          rows: [
            {
              store_key: "3848",
              display_name: "Beaumont",
              owner_franchisee_id: 501,
              franchisee_name: "Beaumont Franchisee",
              comp: true,
            },
          ],
          rowCount: 1,
        };
      }

      throw new Error(`unexpected Rusty export query: ${sql}`);
    },
  );
}

test("Rusty export uses authoritative fallback traffic for a sales-bearing day", async (t) => {
  const queries: string[] = [];
  mockRustyExportQueries(t, queries);

  const result = await buildRustyDailySalesTrafficCsv({
    startDate: "2025-01-01",
    endDate: "2025-01-02",
    storeIds: [3848],
    columns: [...DAILY_SALES_TRAFFIC_EXPORT_COLUMNS],
  });

  assert.equal(result.rowCount, 1);
  assert.equal(
    result.csv,
    [
      "Business Date,Store Number,Store Name,Franchisee Name,Daily Sales,Daily Traffic",
      "2025-01-01,3848,Beaumont,Beaumont Franchisee,123.45,17",
      "",
    ].join("\r\n"),
  );
  assert.ok(
    queries.some((sql) =>
      /FROM public\.pos_daily_store_sales_canonical p/.test(sql),
    ),
  );
  assert.ok(
    queries.some((sql) =>
      /LEFT JOIN serving\.fact_store_day serving/.test(sql),
    ),
  );
  assert.ok(
    queries.some((sql) =>
      /LEFT JOIN public\.rusty_daily_store_sales_overrides historical/.test(
        sql,
      ),
    ),
  );
  assert.ok(
    queries.every(
      (sql) => !/FROM (?:public\.)?plum_daily_store_sales p/.test(sql),
    ),
  );
});

test("Rusty export emits the per-metric historical override values", async (t) => {
  const queries: string[] = [];
  mockRustyExportQueries(t, queries, [
    {
      store_id: 101,
      store_key: "3848",
      business_date: "2025-01-01",
      net_sales: "222.22",
      gross_sales: "140.00",
      tax: "10.00",
      canonical_trans_count: 12,
      override_trans_count: 19,
      net_sales_overridden: true,
      serving_check_count: 17,
      no_data: false,
      source: "plum_pos",
      scraped_at: new Date("2026-08-01T00:00:00Z"),
    },
  ]);

  const result = await buildRustyDailySalesTrafficCsv({
    startDate: "2025-01-01",
    endDate: "2025-01-02",
    storeIds: [3848],
    columns: [...DAILY_SALES_TRAFFIC_EXPORT_COLUMNS],
  });

  assert.equal(result.rowCount, 1);
  assert.match(
    result.csv,
    /2025-01-01,3848,Beaumont,Beaumont Franchisee,222\.22,19/,
  );
});
