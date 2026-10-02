import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import {
  buildRustyPlumHybridDailyFlashData,
  buildRustyPlumHybridDailyTrafficFlashData,
} from "./rustyPlumDailyFlashHybrid.service";
import {
  DAILY_SALES_TRAFFIC_EXPORT_COLUMNS,
  buildRustyDailySalesTrafficCsv,
} from "../rusty/rustyDataExport.service";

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
  overrideTraffic?: number | null;
  netSalesOverridden?: boolean;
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
    override_trans_count: input.overrideTraffic ?? null,
    net_sales_overridden: input.netSalesOverridden ?? false,
    serving_check_count: input.servingTraffic,
    no_data: false,
    source: "plum_pos",
    scraped_at: new Date("2026-08-31T12:00:00Z"),
  };
}

function mockTrafficReportQueries(
  t: TestContext,
  queries: string[],
  customRows?: ReturnType<typeof dailyRow>[],
) {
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
        rows: customRows ?? [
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

    if (/FROM public\.pos_daily_store_sales_canonical d/.test(sql)) {
      return {
        rows: [
          {
            business_date: "2026-08-31",
            royalty_amount: "3.70",
            ad_fund_amount: "1.85",
          },
        ],
        rowCount: 1,
      };
    }

    throw new Error(`unexpected traffic report query: ${sql}`);
  });
}

test("Rusty traffic PDF ignores an anomaly outside the authorized System scope", async (t) => {
  const queries: string[] = [];
  mockTrafficReportQueries(t, queries);

  const report = await buildRustyPlumHybridDailyTrafficFlashData(
    "2026-08-31",
    [3848],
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
  assert.ok(
    queries.some((sql) =>
      /LEFT JOIN public\.rusty_daily_store_sales_overrides historical/.test(
        sql,
      ),
    ),
  );
});

test("Rusty sales PDF and obligations use effective historical sales", async (t) => {
  const queries: string[] = [];
  mockTrafficReportQueries(t, queries);

  const report = await buildRustyPlumHybridDailyFlashData("2026-08-31", [3848]);

  const beaumont = report.stores.find((store) => store.storeIdNum === 3848);
  assert.ok(beaumont);
  assert.equal(beaumont.days[0]?.sales, 123.45);
  assert.equal(beaumont.days[0]?.vsLY, 23.45);
  assert.equal(beaumont.wtd.sales, 123.45);
  assert.deepEqual(report.obligationRows, [
    {
      label: "Royalty",
      days: [3.7, null, null, null, null, null, null],
      wtd: 3.7,
    },
    {
      label: "Ad Fund",
      days: [1.85, null, null, null, null, null, null],
      wtd: 1.85,
    },
  ]);

  const obligationSql = queries.find((sql) =>
    /FROM public\.pos_daily_store_sales_canonical d/.test(sql),
  );
  assert.ok(obligationSql);
  assert.match(
    obligationSql,
    /COALESCE\(historical\.net_sales, d\.net_sales\)::numeric/,
  );
  assert.match(
    obligationSql,
    /LEFT JOIN public\.rusty_daily_store_sales_overrides historical/,
  );
});

test("Rusty sales report and CSV export agree on an effective override", async (t) => {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);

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
        const effectiveRow = dailyRow({
          businessDate: "2026-08-31",
          netSales: "2705.17",
          canonicalTraffic: 147,
          servingTraffic: 147,
          netSalesOverridden: true,
        });
        const isExportQuery = Array.isArray(values) && values.length === 4;
        return {
          rows: isExportQuery
            ? [effectiveRow]
            : [
                dailyRow({
                  businessDate: "2025-09-01",
                  netSales: "2000.00",
                  canonicalTraffic: 100,
                  servingTraffic: 100,
                }),
                effectiveRow,
              ],
          rowCount: isExportQuery ? 1 : 2,
        };
      }

      if (/FROM public\.pos_daily_store_sales_canonical d/.test(sql)) {
        return {
          rows: [
            {
              business_date: "2026-08-31",
              royalty_amount: "81.16",
              ad_fund_amount: "54.10",
            },
          ],
          rowCount: 1,
        };
      }

      throw new Error(`unexpected report/export comparison query: ${sql}`);
    },
  );

  const [report, exported] = await Promise.all([
    buildRustyPlumHybridDailyFlashData("2026-08-31", [3848]),
    buildRustyDailySalesTrafficCsv({
      startDate: "2026-08-31",
      endDate: "2026-08-31",
      storeIds: [3848],
      columns: [...DAILY_SALES_TRAFFIC_EXPORT_COLUMNS],
    }),
  ]);

  const reportSales = report.stores.find((store) => store.storeIdNum === 3848)
    ?.days[0]?.sales;
  const exportSales = Number(
    exported.csv.trim().split("\r\n")[1]?.split(",")[4],
  );

  assert.equal(reportSales, 2705.17);
  assert.equal(exportSales, reportSales);
});

function closedStoreRows() {
  return [
    dailyRow({
      businessDate: "2026-08-31",
      netSales: "123.45",
      canonicalTraffic: 17,
      servingTraffic: 17,
    }),
    dailyRow({
      businessDate: "2025-09-01",
      netSales: "100.00",
      canonicalTraffic: 10,
      servingTraffic: 10,
    }),
    // Beavercreek has earlier YTD sales but no current-week sales and no
    // active roster metadata. Unchecking it must preserve that revenue.
    dailyRow({
      storeKey: "3856",
      businessDate: "2026-01-05",
      netSales: "500.00",
      canonicalTraffic: 50,
      servingTraffic: 50,
    }),
    dailyRow({
      storeKey: "3856",
      businessDate: "2025-01-06",
      netSales: "400.00",
      canonicalTraffic: 40,
      servingTraffic: 40,
    }),
    // Rockford still has valid sales during the selected week.
    dailyRow({
      storeKey: "3972",
      businessDate: "2026-08-31",
      netSales: "50.00",
      canonicalTraffic: 5,
      servingTraffic: 5,
    }),
    dailyRow({
      storeKey: "3972",
      businessDate: "2025-09-01",
      netSales: "25.00",
      canonicalTraffic: 5,
      servingTraffic: 5,
    }),
    {
      ...dailyRow({
        storeKey: "9999",
        businessDate: "2026-08-31",
        netSales: "99999.00",
        canonicalTraffic: 100,
        servingTraffic: 100,
      }),
      no_data: true,
    },
  ];
}

test("System retains unchecked stores' valid sales and traffic without adding comp or detail rows", async (t) => {
  mockTrafficReportQueries(t, [], closedStoreRows());
  const sales = await buildRustyPlumHybridDailyFlashData("2026-08-31", [3848]);
  const traffic = await buildRustyPlumHybridDailyTrafficFlashData(
    "2026-08-31",
    [3848],
  );
  const total = sales.summary.find((row) => row.label === "Total")!;
  assert.equal(total.days[0]?.sales, 173.45);
  assert.equal(total.days[0]?.vsLY, 38.76);
  for (const period of ["wtd", "ptd", "qtd"] as const)
    assert.equal(total[period].sales, 173.45);
  assert.equal(total.ytd.sales, 673.45);
  assert.equal(total.ytd.vsLY, 28.2762);
  const trafficTotal = traffic.summary.find((row) => row.label === "Total")!;
  assert.equal(trafficTotal.days[0]?.sales, 22);
  assert.equal(trafficTotal.ytd.sales, 72);
  assert.deepEqual(
    sales.stores.map((row) => row.storeIdNum),
    [3848],
  );
  assert.deepEqual(
    traffic.stores.map((row) => row.storeIdNum),
    [3848],
  );
  assert.equal(
    sales.compSummary.find((row) => row.label === "Total")?.ytd.sales,
    123.45,
  );
  assert.equal(
    traffic.compSummary.find((row) => row.label === "Total")?.ytd.sales,
    17,
  );
});

test("explicit System scope constrains both years and an empty scope does not expand", async (t) => {
  mockTrafficReportQueries(t, [], closedStoreRows());
  const filtered = await buildRustyPlumHybridDailyFlashData(
    "2026-08-31",
    [3848],
    [3848],
  );
  const total = filtered.summary.find((row) => row.label === "Total")!;
  assert.equal(total.ytd.sales, 123.45);
  assert.equal(total.ytd.vsLY, 23.45);
  const empty = await buildRustyPlumHybridDailyFlashData(
    "2026-08-31",
    [3848],
    [],
  );
  assert.equal(
    empty.summary.find((row) => row.label === "Total")?.ytd.sales,
    0,
  );
  assert.equal(
    empty.summary.find((row) => row.label === "Total")?.ytd.vsLY,
    null,
  );
});

test("System data cannot bypass the selected checklist's current-week readiness guard", async (t) => {
  mockTrafficReportQueries(t, [], closedStoreRows());
  await assert.rejects(
    buildRustyPlumHybridDailyFlashData("2026-08-31", [3856]),
    /current week in the selected store checklist/,
  );
});

test("traffic report validates unchecked stores when they contribute to System totals", async (t) => {
  mockTrafficReportQueries(t, []);
  await assert.rejects(
    buildRustyPlumHybridDailyTrafficFlashData("2026-08-31", [3848]),
    /traffic/i,
  );
});

test("traffic outside displayed current and LY periods cannot block System reporting", async (t) => {
  mockTrafficReportQueries(
    t,
    [],
    [
      ...closedStoreRows(),
      dailyRow({
        storeKey: "3856",
        businessDate: "2025-12-01",
        netSales: "50.00",
        canonicalTraffic: 0,
        servingTraffic: null,
      }),
    ],
  );
  const report = await buildRustyPlumHybridDailyTrafficFlashData(
    "2026-08-31",
    [3848],
  );
  assert.equal(
    report.summary.find((row) => row.label === "Total")?.ytd.sales,
    72,
  );
});
