import assert from "node:assert/strict";
import test from "node:test";

import type {
  DbLaborReportDailySalesRow,
  DbPlumDailyLaborRow,
} from "../../repositories/plumIngestion.repo";
import { plumLaborReportTestUtils } from "./plumLaborReport.service";

function laborRow(
  overrides: Partial<DbPlumDailyLaborRow> = {},
): DbPlumDailyLaborRow {
  return {
    store_id: 10,
    store_key: "29",
    store_name: "Andover",
    business_date: "2026-08-31",
    labor_hours: "10",
    labor_cost: "250",
    labor_pct_net_sales: null,
    guest_per_labor_hour: "8",
    orders_per_labor_hour: "7.2",
    no_data: false,
    source: "plum_pos",
    scraped_at: new Date("2026-09-01T10:00:00.000Z"),
    ...overrides,
  };
}

function salesRow(
  overrides: Partial<DbLaborReportDailySalesRow> = {},
): DbLaborReportDailySalesRow {
  return {
    store_id: 10,
    store_key: "29",
    business_date: "2026-08-31",
    net_sales: "1000",
    gross_sales: "1100",
    tax: "80",
    trans_count: 72,
    no_data: false,
    source: "plum_daily_scrape",
    scraped_at: new Date("2026-09-01T10:00:00.000Z"),
    ...overrides,
  };
}

test("trend percentage uses the matching brand-authoritative sales row", () => {
  const points = plumLaborReportTestUtils.buildDailyTrendPoints(
    [laborRow()],
    [salesRow()],
  );

  assert.equal(points.length, 1);
  assert.equal(points[0]?.labor_pct_net_sales, 25);
  assert.equal(points[0]?.orders_per_labor_hour, 7.2);
});

test("trend matching includes internal store ID and keeps returned zeroes as gaps", () => {
  const points = plumLaborReportTestUtils.buildDailyTrendPoints(
    [
      laborRow({ labor_hours: "0", labor_cost: "0" }),
      laborRow({
        store_id: 11,
        store_key: "31",
        labor_cost: "120",
        labor_hours: "8",
      }),
    ],
    [
      // Same date, but only store 10 has sales. Store 11 must not borrow it.
      salesRow({ store_id: 10 }),
    ],
  );

  assert.deepEqual(points, []);
});

test("trend range includes the requested number of calendar days", () => {
  assert.equal(
    plumLaborReportTestUtils.shiftYmdDays("2026-08-31", -(180 - 1)),
    "2026-03-05",
  );
});

test("sales per labor hour uses authoritative net sales and valid labor hours", () => {
  assert.equal(
    plumLaborReportTestUtils.calculateSalesPerLaborHour(1000, 10),
    100,
  );
  assert.equal(plumLaborReportTestUtils.calculateSalesPerLaborHour(0, 10), 0);
  assert.equal(
    plumLaborReportTestUtils.calculateSalesPerLaborHour(null, 10),
    null,
  );
  assert.equal(
    plumLaborReportTestUtils.calculateSalesPerLaborHour(1000, null),
    null,
  );
  assert.equal(
    plumLaborReportTestUtils.calculateSalesPerLaborHour(1000, 0),
    null,
  );
});
