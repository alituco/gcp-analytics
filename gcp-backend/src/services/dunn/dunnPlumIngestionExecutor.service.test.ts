import assert from "node:assert/strict";
import test from "node:test";

import type {
  PlumHourlyStoreLabor,
  PlumSessionPayload,
  PlumStoreNetSales,
} from "../plum/rustyPlumProxy.service";
import { dunnPlumIngestionTestUtils } from "./dunnPlumIngestionExecutor.service";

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
