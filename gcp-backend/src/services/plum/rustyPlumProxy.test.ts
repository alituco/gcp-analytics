import assert from "node:assert/strict";
import test from "node:test";

import {
  formatPlumError,
  PlumProxyError,
  rustyPlumProxyTestUtils,
} from "./rustyPlumProxy.service";

test("formats the host status and response body for Plum proxy errors", () => {
  const error = new PlumProxyError(
    "plum host service request failed",
    500,
    'url=http://127.0.0.1:8787 status=500 body={"error":"script_failed","detail":"session helper timed out"}',
  );

  assert.equal(
    formatPlumError(error),
    'plum host service request failed | status=500 | url=http://127.0.0.1:8787 status=500 body={"error":"script_failed","detail":"session helper timed out"}',
  );
});

test("formats ordinary errors without adding proxy metadata", () => {
  assert.equal(
    formatPlumError(new Error("database unavailable")),
    "database unavailable",
  );
});

test("bounds stored Plum error details", () => {
  const error = new PlumProxyError("failed", 500, "x".repeat(100));
  assert.equal(formatPlumError(error, 40).length, 40);
});

test("retains normalized Dunn hourly labor rows from the host payload", () => {
  const payload = rustyPlumProxyTestUtils.parsePayload({
    busiDate: "08/24/2026",
    generatedAt: "2026-08-25T12:00:00.000Z",
    stores: [],
    hourlyLabor: [
      {
        ssPK: 6231,
        store_id: 6,
        busiDate: "2026-08-24",
        hour_index: "5",
        labor_minutes: 60,
        labor_hours: 1,
        labor_cost: 15,
        sales_cents: "2500",
        gross_sales_cents: "2750",
        trans_count: "2",
        guest_count: 2,
        item_count: 5,
        no_data: false,
      },
    ],
  });

  assert.equal(payload.hourlyLabor?.length, 1);
  assert.deepEqual(payload.hourlyLabor?.[0], {
    ssPK: "6231",
    store_id: "6",
    busiDate: "2026-08-24",
    hour_index: 5,
    labor_minutes: "60",
    labor_hours: "1",
    labor_cost: "15",
    sales_cents: 2500,
    gross_sales_cents: 2750,
    trans_count: 2,
    guest_count: 2,
    item_count: 5,
    check_avg_cents: null,
    ideal_minutes: null,
    ideal_hours: null,
    splh: null,
    no_data: false,
    raw_plum_dsr: undefined,
  });
});
