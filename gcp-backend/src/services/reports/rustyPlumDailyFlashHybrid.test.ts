import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import { buildRustyPlumHybridDailyTrafficFlashData } from "./rustyPlumDailyFlashHybrid.service";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

function dailyRow(input: {
  storeKey?: string;
  businessDate: string;
  netSales: string;
  canonicalTraffic: number;
  servingTraffic: number | null;
}) {
  const storeKey = input.storeKey ?? "3848";
  return {
    store_id: storeKey === "3848" ? 101 : 999,
    store_key: storeKey,
    business_date: input.businessDate,
    net_sales: input.netSales,
    gross_sales: input.netSales,
    tax: "0.00",
    canonical_trans_count: input.canonicalTraffic,
    serving_check_count: input.servingTraffic,
    no_data: false,
    source: "plum_pos",
    scraped_at: new Date("2026-08-31T12:00:00Z"),
  };
}

function mockTrafficReportQueries(t: TestContext, queries: string[]) {
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    const sql = queryText(query);
    queries.push(sql);

    if (/AND \$2::date BETWEEN start_date AND end_date/.test(sql)) {
      return {
        rows: [
          {
            fiscal_year: 2026,
            period_number: 9,
            quarter_number: 3,
            start_date: "2026-08-17",
            end_date: "2026-09-13",
          },
        ],
        rowCount: 1,
      };
    }

    if (/AND fiscal_year = \$2/.test(sql)) {
      return {
        rows: [
          {
            fiscal_year: 2026,
            period_number: 1,
            quarter_number: 1,
            start_date: "2026-01-05",
            end_date: "2026-02-01",
          },
          {
            fiscal_year: 2026,
            period_number: 7,
            quarter_number: 3,
            start_date: "2026-06-22",
            end_date: "2026-07-19",
          },
          {
            fiscal_year: 2026,
            period_number: 9,
            quarter_number: 3,
            start_date: "2026-08-17",
            end_date: "2026-09-13",
          },
        ],
        rowCount: 3,
      };
    }

    if (/FROM stores s LEFT JOIN franchisees f/.test(sql)) {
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

    if (/FROM public\.pos_daily_store_sales_canonical p/.test(sql)) {
      return {
        rows: [
          dailyRow({
            businessDate: "2025-09-01",
            netSales: "100.00",
            canonicalTraffic: 10,
            servingTraffic: 10,
          }),
          dailyRow({
            businessDate: "2026-08-31",
            netSales: "123.45",
            canonicalTraffic: 0,
            servingTraffic: 17,
          }),
          dailyRow({
            storeKey: "9999",
            businessDate: "2026-08-31",
            netSales: "50.00",
            canonicalTraffic: 0,
            servingTraffic: null,
          }),
        ],
        rowCount: 3,
      };
    }

    throw new Error(`unexpected traffic report query: ${sql}`);
  });
}

test("Rusty traffic PDF uses the shared fallback without failing on an unselected anomaly", async (t) => {
  const queries: string[] = [];
  mockTrafficReportQueries(t, queries);

  const report = await buildRustyPlumHybridDailyTrafficFlashData(
    "2026-08-31",
    [3848],
  );

  const beaumont = report.stores.find((store) => store.storeIdNum === 3848);
  assert.ok(beaumont);
  assert.equal(beaumont.days[0]?.sales, 17);
  assert.equal(beaumont.wtd.sales, 17);
  assert.equal(beaumont.days[0]?.vsLY, 70);
  assert.ok(
    queries.some((sql) =>
      /LEFT JOIN serving\.fact_store_day serving/.test(sql),
    ),
  );
});
