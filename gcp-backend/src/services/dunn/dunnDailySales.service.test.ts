import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import { adapterExecution } from "../accessV2/adapterTestSupport";
import { runWithAccessExecution } from "../accessV2/runtime";
import { withSharedSales } from "../sales/dashboardSources";
import { dunnDailySalesTestUtils, getDunnKpis } from "./dunnDailySales.service";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("Dunn daily-grain dashboard metrics use finalized scraped-first sales", () => {
  const dailyMetricQueries = [
    dunnDailySalesTestUtils.periodAggSql(),
    dunnDailySalesTestUtils.dailyAggSql(),
    dunnDailySalesTestUtils.storePeriodAggSql(),
  ];

  for (const sql of dailyMetricQueries) {
    assert.match(sql, /FROM public\.dunn_daily_store_sales d/);
    assert.match(sql, /SUM\(d\.net_sales\)/);
    assert.match(sql, /SUM\(d\.trans_count\)/);
    assert.doesNotMatch(sql, /serving\.fact_store_day\b/);
  }
  assert.match(
    dunnDailySalesTestUtils.periodAggSql(),
    /SUM\(d\.net_sales\) FILTER \(WHERE s\.comp = true\)/,
  );
});

test("Dunn KPI values come from finalized dollar rows with exact cents conversion", async (t: TestContext) => {
  const executed: Array<{ sql: string; values: unknown[] | undefined }> = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      executed.push({ sql, values });
      assert.match(sql, /FROM public\.dunn_daily_store_sales d/);
      assert.doesNotMatch(sql, /serving\.fact_store_day\b/);

      const isCurrent = values?.[1] === "2099-12-31";
      return {
        rows: [
          isCurrent
            ? {
                net_sales_cents: "123450",
                check_count: "98",
                comp_net_sales_cents: "123450",
                comp_check_count: "98",
              }
            : {
                net_sales_cents: "100000",
                check_count: "80",
                comp_net_sales_cents: "100000",
                comp_check_count: "80",
              },
        ],
        rowCount: 1,
      };
    },
  );

  const kpis = await getDunnKpis("2099-12-31", "1D", [6]);

  assert.equal(executed.length, 2);
  assert.deepEqual(executed[0]?.values?.[3], [6]);
  assert.deepEqual(kpis, [
    {
      label: "Total System Sales",
      value: 1234.5,
      previousValue: 1000,
      changePercent: 23.5,
      format: "currency",
    },
    {
      label: "Total Checks",
      value: 98,
      previousValue: 80,
      changePercent: 22.5,
      format: "number",
    },
    {
      label: "Average Check",
      value: 12.6,
      previousValue: 12.5,
      changePercent: 0.8,
      format: "currency",
    },
    {
      label: "Comp Sales",
      value: 1234.5,
      previousValue: 1000,
      changePercent: 23.5,
      format: "currency",
    },
  ]);
});

test("Dunn channel and hourly dimensions remain on serving-layer detail", () => {
  const channelSql = dunnDailySalesTestUtils.revCenterAggSql();
  const hourlySql = dunnDailySalesTestUtils.hourlyAggSql();

  assert.match(channelSql, /serving\.fact_store_day_channel/);
  assert.match(channelSql, /serving\.dunn_qu_store_hour_rev_center_v1/);
  assert.match(hourlySql, /FROM serving\.fact_store_hour h/);
  assert.doesNotMatch(hourlySql, /public\.dunn_daily_store_sales/);
});

test("Dunn daypart coverage compares sales-bearing finalized days to usable hourly days", () => {
  const sql = dunnDailySalesTestUtils.daypartCoverageSql();

  assert.match(sql, /FROM public\.dunn_daily_store_sales d/);
  assert.match(sql, /d\.net_sales > 0/);
  assert.match(sql, /FROM serving\.fact_store_hour h/);
  assert.match(sql, /SUM\(h\.net_sales_cents\)/);
  assert.match(sql, /SUM\(h\.check_count\)/);
  assert.match(sql, /FILTER \(WHERE h\.store_id IS NULL\)/);

  assert.deepEqual(
    dunnDailySalesTestUtils.mapDaypartCoverageRows([
      {
        store_id: "6",
        store_name: "Freight House",
        sales_days: "7",
        covered_days: "0",
        missing_current_days: "7",
        first_missing_date: "2026-08-25",
        last_missing_date: "2026-08-31",
      },
      {
        store_id: "20",
        store_name: "Apple Valley",
        sales_days: "7",
        covered_days: "5",
        missing_current_days: "2",
        first_missing_date: "2026-08-27",
        last_missing_date: "2026-08-30",
      },
    ]),
    {
      isComplete: false,
      excludedStores: [
        {
          storeId: "6",
          storeName: "Freight House",
          salesDays: 7,
          coveredDays: 0,
          missingCurrentDays: 7,
          firstMissingDate: "2026-08-25",
          lastMissingDate: "2026-08-31",
          reason: "no_hourly_data",
        },
        {
          storeId: "20",
          storeName: "Apple Valley",
          salesDays: 7,
          coveredDays: 5,
          missingCurrentDays: 2,
          firstMissingDate: "2026-08-27",
          lastMissingDate: "2026-08-30",
          reason: "partial_hourly_data",
        },
      ],
    },
  );

  assert.deepEqual(dunnDailySalesTestUtils.mapDaypartCoverageRows([]), {
    isComplete: true,
    excludedStores: [],
  });
});

test("Dunn daily metrics and dayparts use separate shared facts with store and date boundaries", () => {
  const brand = "dunn_brothers";
  runWithAccessExecution(adapterExecution(brand), () => {
    withSharedSales(brand, "daily", () => {
      for (const sql of [
        dunnDailySalesTestUtils.periodAggSql(),
        dunnDailySalesTestUtils.horizonDaysSql(),
        dunnDailySalesTestUtils.dailyAggSql(),
        dunnDailySalesTestUtils.storePeriodAggSql(),
        dunnDailySalesTestUtils.daypartCoverageSql(),
      ]) {
        assert.match(
          sql,
          /FROM sales_history\.sales_daily\s+WHERE brand_key = 'dunn_brothers'/,
        );
        assert.match(sql, /access_window\.store_id = d\.store_id/);
        assert.match(sql, /d\.business_date < access_window\.end_date/);
        assert.doesNotMatch(sql, /public\.dunn_daily_store_sales/);
      }
      for (const sql of [
        dunnDailySalesTestUtils.hourlyAggSql(),
        dunnDailySalesTestUtils.daypartCoverageSql(),
      ]) {
        assert.match(
          sql,
          /FROM sales_history\.sales_hourly\s+WHERE brand_key = 'dunn_brothers'/,
        );
        assert.match(sql, /access_window\.store_id = h\.store_id/);
        assert.match(sql, /h\.business_date < access_window\.end_date/);
      }
      assert.doesNotMatch(
        dunnDailySalesTestUtils.revCenterAggSql(),
        /sales_history/,
      );
    });
  });
});

test("Dunn hourly switch preserves weekday filtering and leaves daily totals alone", () => {
  withSharedSales("dunn_brothers", "hourly", () => {
    const sql = dunnDailySalesTestUtils.hourlyAggSql();
    assert.match(sql, /FROM sales_history\.sales_hourly/);
    assert.match(sql, /trans_count AS check_count/);
    assert.match(sql, /EXTRACT\(DOW FROM h\.business_date\) = \$5/);
    assert.doesNotMatch(sql, /sales_daily|fact_store_hour/);
    assert.match(
      dunnDailySalesTestUtils.periodAggSql(),
      /FROM public\.dunn_daily_store_sales d/,
    );
  });
});
