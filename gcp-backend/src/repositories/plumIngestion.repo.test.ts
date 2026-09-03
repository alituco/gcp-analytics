import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  getLaborReportDailySalesForDates,
  getPosCanonicalDailySalesForDates,
  getPlumDailyLaborForDates,
  getPlumDailySalesForDates,
} from "./plumIngestion.repo";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("daily labor and sales normalize PostgreSQL bigint store IDs", async (t: TestContext) => {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    if (sql.includes("FROM plum_daily_store_labor")) {
      return {
        rows: [
          {
            store_id: "4",
            store_key: "3858",
            store_name: "Gilbert, AZ",
            business_date: "2026-08-30",
            labor_hours: "47.2100",
            labor_cost: "776.33",
            labor_pct_net_sales: "43.3228",
            guest_per_labor_hour: "1.4616",
            orders_per_labor_hour: "1.4616",
            no_data: false,
            source: "plum_pos",
            scraped_at: new Date("2026-09-01T10:00:55.494Z"),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes("FROM plum_daily_store_sales")) {
      return {
        rows: [
          {
            store_id: "4",
            store_key: "3858",
            business_date: "2026-08-30",
            net_sales: "1791.96",
            gross_sales: "1939.96",
            tax: "139.72",
            trans_count: 69,
            no_data: false,
            source: "plum_pos",
            scraped_at: new Date("2026-09-01T10:00:55.494Z"),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes("FROM public.pos_daily_store_sales_canonical")) {
      return {
        rows: [
          {
            store_id: "4",
            store_key: "3858",
            business_date: "2026-08-30",
            net_sales: "1791.96",
            gross_sales: "1939.96",
            tax: "139.72",
            trans_count: 69,
            no_data: false,
            source: "plum_pos",
            scraped_at: new Date("2026-09-01T10:00:55.494Z"),
          },
        ],
        rowCount: 1,
      };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  const [laborRows, salesRows, canonicalSalesRows] = await Promise.all([
    getPlumDailyLaborForDates("rusty_taco", "2026-08-30", "2026-08-30", [3858]),
    getPlumDailySalesForDates("rusty_taco", "2026-08-30", "2026-08-30", [3858]),
    getPosCanonicalDailySalesForDates(
      "rusty_taco",
      "2026-08-30",
      "2026-08-30",
      [3858],
    ),
  ]);

  assert.equal(laborRows[0]?.store_id, 4);
  assert.equal(typeof laborRows[0]?.store_id, "number");
  assert.equal(salesRows[0]?.store_id, 4);
  assert.equal(typeof salesRows[0]?.store_id, "number");
  assert.equal(canonicalSalesRows[0]?.store_id, 4);
  assert.equal(typeof canonicalSalesRows[0]?.store_id, "number");

  const laborByStoreId = new Map(laborRows.map((row) => [row.store_id, row]));
  const salesByStoreId = new Map(salesRows.map((row) => [row.store_id, row]));
  assert.equal(laborByStoreId.get(4)?.labor_hours, "47.2100");
  assert.equal(salesByStoreId.get(4)?.net_sales, "1791.96");
});

test("Dunn labor-report sales use the curated Dunn daily serving table", async (t: TestContext) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, params?: unknown[]) => {
      const sql = queryText(query);
      assert.match(sql, /FROM public\.dunn_daily_store_sales sales/);
      assert.match(sql, /sales\.net_sales_source AS source/);
      assert.match(sql, /false AS no_data/);
      assert.doesNotMatch(sql, /FROM plum_daily_store_sales p/);
      assert.deepEqual(params, ["2026-08-31", "2026-08-31", ["29"]]);
      return {
        rows: [
          {
            store_id: "99",
            store_key: "29",
            business_date: "2026-08-31",
            net_sales: "1250.00",
            gross_sales: "1300.00",
            tax: "80.00",
            trans_count: 72,
            no_data: false,
            source: "legacy_checks",
            scraped_at: new Date("2026-09-01T10:00:00.000Z"),
          },
        ],
        rowCount: 1,
      };
    },
  );

  const rows = await getLaborReportDailySalesForDates(
    "dunn_brothers",
    "2026-08-31",
    "2026-08-31",
    [29],
  );

  assert.equal(rows[0]?.store_id, 99);
  assert.equal(rows[0]?.source, "legacy_checks");
  assert.equal(rows[0]?.no_data, false);
});
