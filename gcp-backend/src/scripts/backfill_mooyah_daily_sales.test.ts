import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDailyBackfillArgs,
  historicalDailyRows,
  runDailyBackfill,
} from "./backfill_mooyah_daily_sales";
import { pool } from "../config/db";
import { upsertPlumDailyStoreSales } from "../repositories/plumIngestion.repo";
import type {
  PlumSessionPayload,
  PlumStoreNetSales,
} from "../services/plum/rustyPlumProxy.service";
const dates = ["2025-12-01", "2025-12-02"],
  scope = [{ store_id: 42, store_key: "351", missing_dates: dates }];
const base: PlumStoreNetSales = {
  ssPK: "402",
  store_id: "0351",
  org: "mooyah",
  busiDate: dates[0],
  status_code: "200",
  host_used: "host",
  action_used: "Weekly",
  url_used: "",
  net_sales: "40.00",
  gross_sales: "50.00",
  tax: "2.00",
  trans_count: "5",
  net_sales_source_field: "sales",
};
const report = (rows: PlumStoreNetSales[]): PlumSessionPayload => ({
  reportType: "mooyah_daily_sales",
  busiDate: "12/02/2025",
  windowStart: dates[0],
  windowEnd: dates[1],
  expectedStoreKeys: ["351"],
  discoveredStores: [
    { storeKey: "351", storeName: "Store 351", siteIds: ["402"] },
  ],
  generatedAt: "2026-12-10T10:00:00Z",
  stores: rows,
});
test("range imports default to a read-only plan and reject unsupported bounds", () => {
  assert.equal(
    parseDailyBackfillArgs(["--from", dates[0], "--to", dates[1]]).mode,
    "plan",
  );
  for (const args of [
    ["--apply", "--probe"],
    ["--window-days", "36"],
    ["--max-windows", "0"],
    ["--hourly-only", "--revenue-centers-only"],
  ])
    assert.throws(() =>
      parseDailyBackfillArgs(["--from", dates[0], "--to", dates[1], ...args]),
    );
  assert.throws(() =>
    parseDailyBackfillArgs(["--from", "2025-02-30", "--to", dates[1]]),
  );
});

test("missing-only persistence admits a verified closed day in the same batch as sales", async (t) => {
  const closed = {
    ...base,
    busiDate: dates[1],
    action_used: "EOSiteCSGroup_weeklyCashReportData",
    status_code: "no_data",
    net_sales: "0",
    gross_sales: "0",
    tax: "0",
    trans_count: "0",
  };
  const rows = historicalDailyRows(report([base, closed]), dates, scope);
  const db = t.mock.method(
    pool,
    "query",
    async (sql: string, values: unknown[]) => {
      assert.match(sql, /JOIN public\.mooyah_sales_reporting_stores/);
      assert.deepEqual(values.slice(10, 21), [
        "mooyah",
        42,
        dates[1],
        0,
        "0.00",
        "0.00",
        "0.00",
        rows[1].scrapedAt,
        true,
        "plum_pos",
        42,
      ]);
      return { rows: [] };
    },
  );
  assert.equal(rows.length, 2);
  await upsertPlumDailyStoreSales(rows, 42, "mooyah_missing");
  await assert.rejects(
    upsertPlumDailyStoreSales(
      [{ ...rows[1], observedZeroCashRollup: false }],
      42,
      "mooyah_missing",
    ),
  );
  await assert.rejects(
    upsertPlumDailyStoreSales(
      [{ ...rows[1], transCount: 1 }],
      42,
      "mooyah_missing",
    ),
  );
  assert.equal(db.mock.callCount(), 1);
});

test("channel history probe verifies the stored cash, ignores outside stores, and only selects missing breakdowns", async (t) => {
  t.mock.method(pool, "query", async (sql: string) => {
    assert.match(sql, /^SELECT/);
    assert.match(sql, /public\.mooyah_plum_franchisees/);
    assert.match(sql, /breakdown\.store_id IS NULL/);
    return {
      rows: [
        {
          ...scope[0],
          missing_dates: [],
          revenue_center_dates: dates,
          revenue_center_cash: Object.fromEntries(
            dates.map((day) => [
              day,
              {
                netSales: "40.00",
                grossSales: "50.00",
                tax: "2.00",
                transCount: 5,
              },
            ]),
          ),
        },
      ],
    };
  });
  const args = parseDailyBackfillArgs([
    "--from",
    dates[0],
    "--to",
    dates[1],
    "--probe",
    "--revenue-centers-only",
  ]);
  const week = {
    ...base,
    action_used: "EOSiteCSGroup_weeklyCashReportData",
    revenueCenters: [{ name: "Dine In", netCents: 4000, checks: 5 }],
  };
  const result = await runDailyBackfill(args, async (_end, stores) => {
    assert.equal(stores, undefined);
    return {
      ...report([
        week,
        { ...week, busiDate: dates[1], net_sales: "20.00" },
        { ...week, store_id: "353", ssPK: "223" },
      ]),
      expectedStoreKeys: ["351", "353"],
      discoveredStores: [
        { storeKey: "351", storeName: "Store 351", siteIds: ["402"] },
        { storeKey: "353", storeName: "Store 353", siteIds: ["223"] },
      ],
    };
  });
  assert.equal(result.revenueCenterNeeded, 2);
  assert.equal(result.revenueCenterFound, 1);
  assert.equal(result.revenueCenterStillMissing, 1);
  assert.equal(result.verifiedOrSaved, 0);
});
test("source scope and regular cash evidence govern every historical observation", () => {
  const other = { ...base, busiDate: dates[1] };
  const both = report([base, other]);
  assert.equal(historicalDailyRows(both, dates, scope).length, 2);
  assert.equal(
    historicalDailyRows(both, dates, [
      { ...scope[0], missing_dates: [dates[1]] },
    ]).length,
    1,
  );
  assert.throws(() =>
    historicalDailyRows(
      { ...both, expectedStoreKeys: ["351", "353"] },
      dates,
      scope,
    ),
  );
  assert.throws(() =>
    historicalDailyRows({ ...both, windowEnd: dates[0] }, dates, scope),
  );
  assert.equal(
    historicalDailyRows(
      report([base, base, { ...other, ssPK: "999" }]),
      dates,
      scope,
    ).length,
    0,
  );
  const reportedZero = {
    ...base,
    status_code: "no_data",
    action_used: "EOSiteMain_posDashBoard",
    net_sales: "0",
    gross_sales: "0",
    tax: "0",
    trans_count: "0",
  };
  assert.equal(
    historicalDailyRows(report([reportedZero]), dates, scope).length,
    1,
  );
  assert.equal(historicalDailyRows(report([]), dates, scope).length, 0);
  for (const zero of [
    { ...base, status_code: "no_data" },
    { ...base, net_sales: "0", gross_sales: "0", tax: "0", trans_count: "0" },
    { ...base, tax: undefined },
  ])
    assert.equal(historicalDailyRows(report([zero]), dates, scope).length, 0);
});
test("plan skips completed windows without a host request; probe is read-only and bounded", async (t) => {
  const queries: string[] = [];
  t.mock.method(pool, "query", async (sql: string, [ds]: [string[]]) => {
    queries.push(sql);
    return {
      rows: [{ ...scope[0], missing_dates: ds[0] === dates[0] ? [] : ds }],
    };
  });
  const args = parseDailyBackfillArgs([
    "--from",
    dates[0],
    "--to",
    "2025-12-06",
    "--window-days",
    "2",
    "--max-windows",
    "1",
  ]);
  let requests = 0;
  const fetchReport = async (
    end: string,
    stores?: number[],
    opts?: { lookbackDays?: number },
  ) => {
    requests++;
    assert.deepEqual(stores, [351]);
    assert.equal(opts?.lookbackDays, 2);
    return {
      ...report([{ ...base, busiDate: "2025-12-03" }]),
      windowStart: "2025-12-03",
      windowEnd: end,
    };
  };
  assert.equal(
    (await runDailyBackfill(args, fetchReport)).nextFrom,
    "2025-12-05",
  );
  assert.equal(requests, 0);
  const probe = await runDailyBackfill({ ...args, mode: "probe" }, fetchReport);
  assert.equal(probe.verifiedOrSaved, 1);
  assert.equal(probe.stillMissing, 1);
  assert.equal(requests, 1);
  assert.ok(queries.every((s) => s.trim().startsWith("SELECT")));
});
