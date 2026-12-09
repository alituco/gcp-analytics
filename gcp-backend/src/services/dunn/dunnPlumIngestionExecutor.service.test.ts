import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../../config/db";

import type {
  PlumHourlyStoreLabor,
  PlumSessionPayload,
  PlumStoreNetSales,
} from "../plum/rustyPlumProxy.service";
import {
  dunnPlumIngestionTestUtils,
  executeDunnPlumIngestion,
} from "./dunnPlumIngestionExecutor.service";
import { rustyPlumIngestionObservationTestUtils } from "../rusty/plumIngestionExecutor.service";

function dailyStore(
  overrides: Partial<PlumStoreNetSales> = {},
): PlumStoreNetSales {
  return {
    ssPK: "6231",
    store_id: "6",
    org: "dunn",
    busiDate: "2026-08-24",
    status_code: "200",
    host_used: "dbcu1.plumpos.com",
    action_used: "EOSiteMain_posDashBoard",
    url_used: "https://dbcu1.plumpos.com/dashboard",
    net_sales: "100.00",
    gross_sales: "110.00",
    trans_count: "10",
    labor_hours: "2.0833",
    labor_cost: "42.50",
    labor_pct_net_sales: "42.5000",
    guest_per_labor_hour: "3.8400",
    orders_per_labor_hour: "4.8000",
    no_data: false,
    raw_plum_dsr: '{"laborMints":125}',
    net_sales_source_field: "",
    ...overrides,
  };
}

function hourlyRow(hourIndex: number): PlumHourlyStoreLabor {
  return {
    ssPK: "6231",
    store_id: "6",
    busiDate: "2026-08-24",
    hour_index: hourIndex,
    labor_minutes: hourIndex === 5 ? "60.00" : "0.00",
    labor_hours: hourIndex === 5 ? "1.0000" : "0.0000",
    labor_cost: hourIndex === 5 ? "15.00" : "0.00",
    sales_cents: hourIndex === 5 ? 2_500 : 0,
    gross_sales_cents: hourIndex === 5 ? 2_750 : 0,
    trans_count: hourIndex === 5 ? 2 : 0,
    guest_count: hourIndex === 5 ? 2 : 0,
    item_count: hourIndex === 5 ? 5 : 0,
    check_avg_cents: hourIndex === 5 ? "1250.00" : "0.00",
    ideal_minutes: "0.00",
    ideal_hours: "0.0000",
    splh: "0.0000",
    no_data: false,
    raw_plum_dsr: JSON.stringify({ index: hourIndex }),
  };
}

function payload(
  stores: PlumStoreNetSales[],
  hourlyLabor: PlumHourlyStoreLabor[],
): PlumSessionPayload {
  return {
    busiDate: "08/24/2026",
    generatedAt: "2026-08-25T12:00:00.000Z",
    stores,
    hourlyLabor,
  };
}

test("builds Dunn daily and hourly labor rows without false failures", () => {
  const result = dunnPlumIngestionTestUtils.buildLaborRows({
    payload: payload(
      [dailyStore()],
      Array.from({ length: 24 }, (_, hour) => hourlyRow(hour)),
    ),
    expectedByKey: new Map([["6", { store_id: 101, store_key: "6" }]]),
    allowedDates: new Set(["2026-08-24"]),
    targetBusiDate: "2026-08-24",
    scrapedAt: new Date("2026-08-25T12:00:00.000Z"),
  });

  assert.equal(result.dailyRows.length, 1);
  assert.equal(result.dailyRows[0].storeId, 101);
  assert.equal(result.dailyRows[0].laborHours, "2.0833");
  assert.equal(result.dailyRows[0].noData, false);
  assert.equal(result.hourlyRows.length, 24);
  assert.equal(result.hourlyRows[5].laborHours, "1.0000");
  assert.deepEqual(result.failures, []);
});

test("preserves unavailable Dunn labor and flags absent hourly buckets", () => {
  const result = dunnPlumIngestionTestUtils.buildLaborRows({
    payload: payload(
      [
        dailyStore({
          status_code: "no_data",
          labor_hours: "0.0000",
          labor_cost: "0.00",
          no_data: true,
        }),
      ],
      [],
    ),
    expectedByKey: new Map([["6", { store_id: 101, store_key: "6" }]]),
    allowedDates: new Set(["2026-08-24"]),
    targetBusiDate: "2026-08-24",
    scrapedAt: new Date("2026-08-25T12:00:00.000Z"),
  });

  assert.equal(result.dailyRows[0].noData, true);
  assert.equal(result.dailyRows[0].laborPctNetSales, null);
  assert.deepEqual(result.failures, [
    {
      storeKey: "6",
      reason: "labor_2026-08-24:hourly_bucket_count_0",
    },
  ]);
});

test("separates labor issues from sales alert failures", () => {
  const result = dunnPlumIngestionTestUtils.partitionFailures([
    { storeKey: "6", reason: "2026-08-24:missing_row" },
    {
      storeKey: "7",
      reason: "labor_2026-08-24:hourly_bucket_count_0",
    },
    {
      storeKey: "all",
      reason: "labor_2026-08-24:scrape_failed:host unavailable",
    },
  ]);

  assert.deepEqual(result.salesFailures, [
    { storeKey: "6", reason: "2026-08-24:missing_row" },
  ]);
  assert.equal(result.laborFailures.length, 2);
  assert.equal(
    dunnPlumIngestionTestUtils.partialRunSummary(0, 2),
    "2 Dunn labor issue(s) were detected; sales ingestion completed",
  );
});

test("classifies Dunn labor observations as data, source no-data, or failed", () => {
  const built = dunnPlumIngestionTestUtils.buildLaborRows({
    payload: payload(
      [
        dailyStore(),
        dailyStore({
          ssPK: "6232",
          store_id: "7",
          status_code: "no_data",
          labor_hours: "0.0000",
          labor_cost: "0.00",
          no_data: true,
        }),
      ],
      [],
    ),
    expectedByKey: new Map([
      ["6", { store_id: 101, store_key: "6" }],
      ["7", { store_id: 102, store_key: "7" }],
      ["8", { store_id: 103, store_key: "8" }],
    ]),
    allowedDates: new Set(["2026-08-24"]),
    targetBusiDate: "2026-08-24",
    scrapedAt: new Date("2026-08-25T12:00:00.000Z"),
  });

  const observations =
    dunnPlumIngestionTestUtils.buildLaborObservationCandidates({
      expectedStores: [
        { store_id: 101, store_key: "6" },
        { store_id: 102, store_key: "7" },
        { store_id: 103, store_key: "8" },
      ],
      businessDates: ["2026-08-24"],
      rows: built.dailyRows,
      failures: built.failures,
      upsertedKeys: new Set(["101|2026-08-24", "102|2026-08-24"]),
    });

  assert.deepEqual(
    observations.map((row) => ({
      storeKey: row.storeKey,
      outcome: row.outcome,
      received: row.recordsReceived,
      upserted: row.recordsUpserted,
    })),
    [
      { storeKey: "6", outcome: "success_data", received: 1, upserted: 1 },
      {
        storeKey: "7",
        outcome: "source_no_data",
        received: 1,
        upserted: 1,
      },
      { storeKey: "8", outcome: "failed", received: 0, upserted: 0 },
    ],
  );
});

test("preserves partial fact persistence when a Dunn labor attempt fails", () => {
  const observations =
    dunnPlumIngestionTestUtils.buildLaborObservationCandidates({
      expectedStores: [{ store_id: 101, store_key: "6" }],
      businessDates: ["2026-08-24"],
      rows: [
        {
          brandKey: "dunn_brothers",
          storeId: 101,
          businessDate: "2026-08-24",
          laborHours: "2.0000",
          laborCost: "40.00",
          laborPctNetSales: "20.0000",
          guestPerLaborHour: null,
          ordersPerLaborHour: null,
          scrapedAt: new Date("2026-08-25T12:00:00.000Z"),
          noData: false,
          source: "plum_pos",
          rawPayload: null,
        },
      ],
      failures: [],
      upsertedKeys: new Set(["101|2026-08-24"]),
      sourceFailure: "later batch failed",
    });

  assert.equal(observations[0].outcome, "failed");
  assert.equal(observations[0].recordsReceived, 1);
  assert.equal(observations[0].recordsUpserted, 1);
  assert.equal(observations[0].errorDetail, "later batch failed");
});

test("classifies Rusty labor data and no-data observations after fact upsert", () => {
  const base = {
    brandKey: "rusty_taco",
    businessDate: "2026-08-24",
    laborHours: "2.0000",
    laborCost: "40.00",
    laborPctNetSales: "20.0000",
    guestPerLaborHour: null,
    ordersPerLaborHour: null,
    scrapedAt: new Date("2026-08-25T12:00:00.000Z"),
    source: "plum_pos" as const,
    rawPayload: null,
  };
  const observations =
    rustyPlumIngestionObservationTestUtils.buildLaborObservationCandidates({
      expectedStores: [
        { storeKey: "3958", storeId: 201 },
        { storeKey: "3971", storeId: 202 },
      ],
      businessDate: "2026-08-24",
      rows: [
        { ...base, storeKey: "3958", storeId: 201, noData: false },
        { ...base, storeKey: "3971", storeId: 202, noData: true },
      ],
      failedStores: [],
      upsertedStoreIds: new Set([201, 202]),
    });

  assert.deepEqual(
    observations.map((row) => row.outcome),
    ["success_data", "source_no_data"],
  );
});

test("a failed item mix report records a mapping failure and leaves the sales run successful", async (t) => {
  const date = "2026-08-24";
  const reports: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url).pathname;
    reports.push(path);
    if (path === "/dunn_plum_item_mix_report") {
      return Response.json({ error: "PMix unavailable" }, { status: 500 });
    }
    return Response.json(
      payload(
        [dailyStore()],
        Array.from({ length: 24 }, (_, hour) => hourlyRow(hour)),
      ),
    );
  });

  const writes: { sql: string; values: unknown[] }[] = [];
  const saved = { store_id: 101, business_date: date };
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM public.plum_ingestion_store_configs"))
      return { rows: [{ store_id: 101, store_key: "6" }] };
    if (sql.includes("INSERT INTO plum_daily_store_"))
      return { rows: [saved], rowCount: 1 };
    if (sql.includes("INSERT INTO plum_hourly_store_labor"))
      return { rows: Array(24).fill(saved), rowCount: 24 };
    if (sql.trimStart().startsWith("UPDATE")) writes.push({ sql, values });
    return { rows: [], rowCount: 1 };
  });
  // The daily serving-table refresh uses its own SQL transaction.
  t.mock.method(pool, "connect", async () => ({
    query: async () => ({ rows: [], rowCount: 1 }),
    release() {},
  }));

  await executeDunnPlumIngestion(12, date, {
    lookbackDays: 1,
    alertRecipients: [],
  });
  assert.deepEqual(reports, [
    "/dunn_plum_daily_sales_report",
    "/dunn_plum_daily_labor_report",
    "/dunn_plum_item_mix_report",
  ]);
  const mapping = writes.find((w) =>
    w.sql.includes("UPDATE serving.dunn_item_mapping_runs"),
  );
  assert.match(mapping?.sql ?? "", /status='failed'/);
  assert.equal(mapping?.values[0], 12);
  assert.match(String(mapping?.values[2]), /PMix unavailable/);
  const sales = writes.find((w) => /status\s*=\s*'succeeded'/.test(w.sql));
  assert.deepEqual(sales?.values.slice(0, 4), [12, 1, 1, 0]);
});
