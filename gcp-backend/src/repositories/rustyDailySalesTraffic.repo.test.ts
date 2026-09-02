import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../config/db";
import {
  assertRustySalesRowsHaveTraffic,
  getRustyAuthoritativeDailySalesTrafficForDates,
  resolveRustyDailyTraffic,
} from "./plumIngestion.repo";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("sales-bearing day uses serving traffic when canonical traffic is zero", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3848",
    businessDate: "2025-01-01",
    netSales: "123.45",
    canonicalTraffic: 0,
    servingTraffic: 17,
    canonicalSource: "plum_pos",
    noData: false,
  });

  assert.equal(resolved.traffic, 17);
  assert.ok(resolved.traffic > 0);
  assert.equal(resolved.trafficSource, "serving_fact_store_day");
  assert.equal(resolved.trafficStatus, "complete");
});

test("canonical traffic wins when both traffic sources are populated", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3848",
    businessDate: "2025-07-29",
    netSales: "456.78",
    canonicalTraffic: 22,
    servingTraffic: 30,
    canonicalSource: "plum_pos",
    noData: false,
  });

  assert.deepEqual(resolved, {
    traffic: 22,
    trafficSource: "plum_pos",
    trafficStatus: "complete",
  });
});

test("historical traffic override wins over canonical and serving traffic", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3848",
    businessDate: "2025-01-01",
    netSales: "456.78",
    overrideTraffic: 31,
    canonicalTraffic: 22,
    servingTraffic: 30,
    canonicalSource: "plum_pos",
    noData: false,
  });

  assert.deepEqual(resolved, {
    traffic: 31,
    trafficSource: "historical_override",
    trafficStatus: "complete",
  });
});

test("serving traffic does not replace a legitimate zero-sales day", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3848",
    businessDate: "2025-07-28",
    netSales: "0.00",
    canonicalTraffic: 0,
    servingTraffic: 12,
    canonicalSource: "plum_pos",
    noData: false,
  });

  assert.deepEqual(resolved, {
    traffic: 0,
    trafficSource: "plum_pos",
    trafficStatus: "complete",
  });
});

test("no-data row remains unavailable even when serving has traffic", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3848",
    businessDate: "2025-01-21",
    netSales: "0.00",
    canonicalTraffic: 0,
    servingTraffic: 12,
    canonicalSource: "plum_pos",
    noData: true,
  });

  assert.deepEqual(resolved, {
    traffic: 0,
    trafficSource: "plum_pos",
    trafficStatus: "no_data",
  });
});

test("serving fallback cannot overwrite a different canonical POS source", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3959",
    businessDate: "2026-08-31",
    netSales: "123.45",
    canonicalTraffic: 0,
    servingTraffic: 12,
    canonicalSource: "toast_pos",
    noData: false,
  });

  assert.deepEqual(resolved, {
    traffic: 0,
    trafficSource: "toast_pos",
    trafficStatus: "missing",
  });
});

test("consumer guard prevents publishing sales without traffic", () => {
  const resolved = resolveRustyDailyTraffic({
    storeKey: "3848",
    businessDate: "2025-01-01",
    netSales: "123.45",
    canonicalTraffic: 0,
    servingTraffic: null,
    canonicalSource: "plum_pos",
    noData: false,
  });
  assert.deepEqual(resolved, {
    traffic: 0,
    trafficSource: "plum_pos",
    trafficStatus: "missing",
  });

  assert.throws(
    () =>
      assertRustySalesRowsHaveTraffic([
        {
          store_key: "3848",
          business_date: "2025-01-01",
          net_sales: "123.45",
          trans_count: resolved.traffic,
          no_data: false,
        },
      ]),
    /Rusty store 3848 has sales but no traffic on 2025-01-01/,
  );
});

test("authoritative Rusty query applies nullable overrides per metric", async (t: TestContext) => {
  let executedSql = "";
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      executedSql = queryText(query);
      assert.deepEqual(values, [
        "rusty_taco",
        "2025-01-01",
        "2025-01-03",
        ["3848"],
      ]);
      return {
        rows: [
          {
            store_id: 101,
            store_key: "3848",
            business_date: "2025-01-01",
            net_sales: "222.22",
            gross_sales: "140.00",
            tax: "10.00",
            canonical_trans_count: 22,
            override_trans_count: null,
            net_sales_overridden: true,
            serving_check_count: 17,
            no_data: false,
            source: "plum_pos",
            scraped_at: new Date("2026-08-01T00:00:00Z"),
          },
          {
            store_id: 101,
            store_key: "3848",
            business_date: "2025-01-02",
            net_sales: "456.78",
            gross_sales: "500.00",
            tax: "30.00",
            canonical_trans_count: 23,
            override_trans_count: 31,
            net_sales_overridden: false,
            serving_check_count: 29,
            no_data: false,
            source: "plum_pos",
            scraped_at: new Date("2026-08-01T00:00:00Z"),
          },
        ],
        rowCount: 2,
      };
    },
  );

  const rows = await getRustyAuthoritativeDailySalesTrafficForDates(
    "2025-01-01",
    "2025-01-03",
    [3848],
  );

  assert.equal(rows[0]?.net_sales, "222.22");
  assert.equal(rows[0]?.net_sales_source, "historical_override");
  assert.equal(rows[0]?.trans_count, 22);
  assert.equal(rows[0]?.traffic_source, "plum_pos");
  assert.equal(rows[0]?.traffic_status, "complete");
  assert.equal(rows[1]?.net_sales, "456.78");
  assert.equal(rows[1]?.net_sales_source, "plum_pos");
  assert.equal(rows[1]?.trans_count, 31);
  assert.equal(rows[1]?.traffic_source, "historical_override");
  assert.equal(rows[1]?.traffic_status, "complete");
  assert.match(executedSql, /FROM public\.pos_daily_store_sales_canonical p/);
  assert.match(
    executedSql,
    /LEFT JOIN public\.rusty_daily_store_sales_overrides historical/,
  );
  assert.match(
    executedSql,
    /COALESCE\(historical\.net_sales, p\.net_sales\)::text AS net_sales/,
  );
  assert.match(executedSql, /historical\.active = true/);
  assert.match(executedSql, /LEFT JOIN serving\.fact_store_day serving/);
  assert.match(executedSql, /serving\.business_date = p\.business_date/);
});
