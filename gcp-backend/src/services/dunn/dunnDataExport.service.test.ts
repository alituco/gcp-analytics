import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { QueryConfig } from "pg";

import { pool } from "../../config/db";
import {
  DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS,
  buildDunnDailySalesTrafficCsv,
  dunnDataExportTestUtils,
} from "./dunnDataExport.service";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

function mockDunnReportQueries(t: TestContext, queries: string[]) {
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = queryText(query);
      queries.push(sql);

      if (/LEFT JOIN public\.dunn_daily_report_store_groups/.test(sql)) {
        return {
          rows: [
            {
              store_id: 101,
              store_id_num: 6,
              store_key: "006",
              display_name: "Freight House",
              is_active: true,
              comp: true,
              report_group: "corporate",
              display_order: 1,
              last_business_date: "2026-08-26",
            },
          ],
          rowCount: 1,
        };
      }

      if (/FROM stores s LEFT JOIN franchisees f/.test(sql)) {
        return {
          rows: [
            {
              store_key: "006",
              display_name: "Freight House",
              owner_franchisee_id: 501,
              franchisee_name: "Dunn Brothers Coffee",
              comp: true,
            },
          ],
          rowCount: 1,
        };
      }

      if (
        /FROM public\.dunn_daily_store_sales d JOIN public\.stores s/.test(sql)
      ) {
        assert.deepEqual(values, ["2026-08-26", "2026-08-26", [6]]);
        return {
          rows: [
            {
              store_id_num: 6,
              business_date: "2026-08-26",
              net_sales: "1234.5",
              trans_count: "98",
            },
          ],
          rowCount: 1,
        };
      }

      throw new Error(`unexpected Dunn export query: ${sql}`);
    },
  );
}

test("Dunn export reuses the authoritative daily report metrics", async (t) => {
  const queries: string[] = [];
  mockDunnReportQueries(t, queries);

  const result = await buildDunnDailySalesTrafficCsv({
    startDate: "2026-08-26",
    endDate: "2026-08-26",
    storeIds: [6],
    columns: [...DUNN_DAILY_SALES_TRAFFIC_EXPORT_COLUMNS],
  });

  assert.equal(result.rowCount, 1);
  assert.equal(
    result.csv,
    [
      "Business Date,Store Number,Store Name,Franchisee Name,Daily Sales,Daily Traffic",
      "2026-08-26,6,Freight House,Dunn Brothers Coffee,1234.50,98",
      "",
    ].join("\r\n"),
  );
  assert.ok(
    queries.some((sql) =>
      /FROM public\.dunn_daily_store_sales d JOIN public\.stores s/.test(sql),
    ),
  );
  assert.ok(queries.every((sql) => !/serving\.fact_store_day/.test(sql)));
});

test("Dunn export rows are ordered by date and store", () => {
  const rows = dunnDataExportTestUtils.buildExportRows(
    [
      {
        storeIdNum: 20,
        businessDate: "2026-08-26",
        netSales: 9,
        transactions: 2,
      },
      {
        storeIdNum: 6,
        businessDate: "2026-08-25",
        netSales: 12.345,
        transactions: 3,
      },
    ],
    new Map([
      [6, { storeName: "Freight House", franchiseeName: "Dunn Brothers" }],
      [20, { storeName: "Apple Valley", franchiseeName: "Dunn Brothers" }],
    ]),
  );

  assert.deepEqual(
    rows.map((row) => [
      row.businessDate,
      row.storeNumber,
      row.dailySales,
      row.dailyTraffic,
    ]),
    [
      ["2026-08-25", "6", "12.35", "3"],
      ["2026-08-26", "20", "9.00", "2"],
    ],
  );
});
