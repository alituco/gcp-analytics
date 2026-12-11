import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPlumHostServiceUrls,
  formatPlumError,
  PlumProxyError,
  runRustyPlumDailyFlashReport,
  runDunnPlumItemMixReport,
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

for (const [error, statusCode] of [
  [
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(), { code: "UND_ERR_HEADERS_TIMEOUT" }),
    }),
    504,
  ],
  [
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(), { code: "ECONNRESET" }),
    }),
    502,
  ],
  [new DOMException("deadline", "TimeoutError"), 504],
  [new TypeError("fetch failed"), 502],
] as const) {
  const detail = error.cause
    ? (error.cause as NodeJS.ErrnoException).code
    : error.name;
  test(`does not resubmit a flash report after ${detail}`, async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => {
      throw error;
    });
    await assert.rejects(
      runRustyPlumDailyFlashReport("2026-12-04", [2621]),
      (err) =>
        err instanceof PlumProxyError &&
        err.statusCode === statusCode &&
        err.detail?.includes(String(detail)) === true,
    );
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test("tries the next host after a connection refusal and retries an explicit busy response there", async (t) => {
  const urls = buildPlumHostServiceUrls("/rusty_plum_daily_flash_report");
  const attempts: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    attempts.push(url);
    if (attempts.length === 1) {
      const cause = new AggregateError([
        Object.assign(new Error(), { code: "ECONNREFUSED" }),
      ]);
      throw new TypeError("fetch failed", { cause });
    }
    if (attempts.length === 2) return new Response("busy", { status: 409 });
    return Response.json({ stores: [], reportType: "daily_flash" });
  });
  const report = await runRustyPlumDailyFlashReport("2026-12-04", [2621]);
  assert.equal(report.reportType, "daily_flash");
  assert.deepEqual(attempts, [urls[0], urls[1], urls[1]]);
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

test("requests Dunn product codes for the ingestion date and rejects a mismatched report", async (t) => {
  const date = "2026-12-08";
  const rows = [
    { code: "7001", name: "TNS Biscuit", quantity: 1, netSales: 2.4 },
  ];
  const report = {
    brandKey: "dunn_brothers",
    startDate: date,
    endDate: date,
    rows,
  };
  const responses = [
    report,
    { ...report, startDate: "2026-12-07" },
    { ...report, brandKey: "rusty_taco" },
    { ...report, rows: [{ ...rows[0], netSales: null }] },
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, "/dunn_plum_item_mix_report");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), { busi_date: date });
    return Response.json(responses.shift());
  });
  assert.deepEqual(await runDunnPlumItemMixReport(date), rows);
  for (let i = 0; i < 3; i++)
    await assert.rejects(runDunnPlumItemMixReport(date), PlumProxyError);
});
