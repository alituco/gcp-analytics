import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import { adapterExecution } from "../accessV2/adapterTestSupport";
import { runWithAccessExecution } from "../accessV2/runtime";
import { withSharedSales } from "../sales/dashboardSources";
import { dailyComparisonReader } from "../sales/dailyKpi";
import {
  dunnDailySalesTestUtils,
  getDunnKpis,
  getDunnLeaderboard,
} from "./dunnDailySales.service";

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

test("Dunn cards and store ranking use the same paired days while keeping all headline sales", async (t) => {
  const day = (store: number, date: string, sales: number, checks: number) => ({
    id: String(100 + store),
    store_key: String(store).padStart(3, "0"),
    comp: store !== 7,
    day: date,
    cents: String(sales * 100),
    checks,
  });
  const facts = [
    // First day has no prior history. The missing 26th counts as zero.
    day(6, "2025-11-24", 20, 2),
    day(6, "2025-11-25", 40, 4),
    day(6, "2025-11-27", 30, 3),
    day(6, "2024-11-26", 50, 5),
    day(6, "2024-11-27", 20, 2),
    day(6, "2024-11-28", 30, 3),
    // Store 7 is not COMP. Store 8 is outside the checklist.
    day(7, "2025-11-25", 60, 3),
    day(7, "2024-11-26", 30, 3),
    day(8, "2025-11-25", 30, 3),
    day(8, "2024-11-26", 30, 3),
  ];
  const scopes: unknown[] = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      assert.match(sql, /sales_history\.sales_daily/);
      if (sql.includes("AS cents")) {
        scopes.push(values?.[3]);
        return { rows: facts };
      }
      assert.equal(values?.[1], "2025-11-24", "No second unpaired LY read");
      if (sql.includes("AS store_id_num"))
        return {
          rows: [{ store_id: "6", store_id_num: 6, net_sales_cents: "9000" }],
        };
      const system = (values?.[3] as number[]).includes(8);
      return {
        rows: [
          {
            net_sales_cents: system ? "18000" : "15000",
            check_count: system ? "15" : "12",
            comp_net_sales_cents: system ? "12000" : "9000",
            comp_check_count: system ? "12" : "9",
          },
        ],
      };
    },
  );

  await withSharedSales("dunn_brothers", "daily", async () => {
    const cards = await getDunnKpis("2025-11-30", "1W", [6, 7], [6, 7, 8]);
    assert.deepEqual(scopes, [["6", "7", "8"]]);
    assert.deepEqual(
      cards.map((k) => [k.value, k.previousValue, k.changePercent]),
      [
        [180, 160, 0],
        [15, 16, -18.7],
        [12, 10, 23.1],
        [90, 100, -30],
      ],
    );
    assert.equal(cards[0].comparisonLabel, "vs LY · 3 matched stores");
    assert.equal(cards[3].comparisonLabel, "vs LY · 1 matched store");
    const { topPerformers } = await getDunnLeaderboard(
      "2025-11-30",
      "1W",
      [6, 7],
    );
    assert.equal(topPerformers[0].sales, 90);
    assert.equal(topPerformers[0].compSalesPercent, cards[3].changePercent);
  });
});

test("daily cards and leaderboard share comparison reads only in the same request", async (t) => {
  const query = t.mock.method(pool, "query", async () => ({ rows: [] }));
  await withSharedSales("dunn_brothers", "daily", async () => {
    const read = dailyComparisonReader("dunn_brothers", [6]);
    await Promise.all([
      read("2025-11-01", "2025-11-30"),
      read("2025-11-01", "2025-11-30"),
    ]);
    assert.equal(query.mock.callCount(), 1);
    const next = dailyComparisonReader("dunn_brothers", [6]);
    await next("2025-11-01", "2025-11-30");
    assert.equal(query.mock.callCount(), 2);
  });
});
