import assert from "node:assert/strict";
import test from "node:test";

import { pool } from "../../config/db";
import { adapterExecution } from "../accessV2/adapterTestSupport";
import { runWithAccessExecution } from "../accessV2/runtime";
import { withSharedSales } from "../sales/dashboardSources";
import {
  dunnWeeklySalesTestUtils,
  getDunnWeeklyStores,
  getDunnWeeklySummary,
} from "./dunnWeeklySales.service";

test("weekly stores exclude activity without an assigned report region", () => {
  const baseRow = {
    curNetSalesCents: 0,
    lyNetSalesCents: 10_000,
    curCheckCount: 0,
    lyCheckCount: 5,
  };

  assert.equal(
    dunnWeeklySalesTestUtils.shouldIncludeWeeklyStore({
      ...baseRow,
      reportGroup: null,
    }),
    false,
  );
  assert.equal(
    dunnWeeklySalesTestUtils.shouldIncludeWeeklyStore({
      ...baseRow,
      reportGroup: "zone_1",
    }),
    true,
  );
});

test("weekly channel mix selects revenue centers and overlays historical QU", () => {
  const sql = dunnWeeklySalesTestUtils.weeklyChannelMixSql();

  assert.match(sql, /channel\.rev_center_id/);
  assert.match(sql, /serving\.dunn_qu_store_hour_rev_center_v1/);
  assert.match(sql, /NOT EXISTS/);
  assert.match(sql, /qu_web_take_out/);
  assert.doesNotMatch(sql, /GROUP BY[^;]*order_type/i);
});

test("weekly channel mix preserves revenue-center IDs and calculates mix", () => {
  const result = dunnWeeklySalesTestUtils.mapWeeklyChannelRows([
    { rev_center_id: "5", net_sales_cents: 7_500, check_count: 3 },
    { rev_center_id: "1", net_sales_cents: 2_500, check_count: 1 },
  ]);

  assert.deepEqual(result, [
    {
      revCenterId: "5",
      channel: "5",
      netSales: 75,
      checkCount: 3,
      pct: 75,
    },
    {
      revCenterId: "1",
      channel: "1",
      netSales: 25,
      checkCount: 1,
      pct: 25,
    },
  ]);
});

test("Dunn weekly switch reads latest date, summary and store detail from scoped daily facts", async (t) => {
  const brand = "dunn_brothers";
  const asOf = "2026-11-06";
  const queries: string[] = [];
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    queries.push(sql);
    assert.equal(values[0], brand);
    assert.match(
      sql,
      /FROM sales_history\.sales_daily\s+WHERE brand_key = 'dunn_brothers'/,
    );
    assert.match(sql, /access_window\.store_id = d\.store_id/);
    assert.match(sql, /d\.business_date < access_window\.end_date/);
    assert.doesNotMatch(sql, /sales_hourly|public\.dunn_daily_store_sales/);
    return {
      rows: sql.includes("max(d.business_date)") ? [{ as_of: asOf }] : [],
    };
  });
  await runWithAccessExecution(adapterExecution(brand), () =>
    withSharedSales(brand, "weekly", async () => {
      await getDunnWeeklySummary({ weeks: 1, storeIds: [1] });
      await getDunnWeeklyStores({ asOf, storeIds: [1] });
    }),
  );
  assert.equal(queries.length, 3);
  assert.match(queries[2], /LEFT JOIN public\.dunn_daily_report_store_groups/);
});
