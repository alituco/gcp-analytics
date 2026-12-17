import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPlumHostServiceUrls,
  fetchDunnHourlyReports,
  fetchRustyHourlyReports,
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

const first = { storeKey: "3769", businessDate: "2026-04-12" };
const second = { storeKey: "3770", businessDate: "2026-12-14" };
const zero = { hour: 0, checks: 0, netCents: 0 };
const refund = { hour: 26, checks: 1, netCents: -1234 };
const firstReport = { ...first, siteId: 5734, hours: [refund, zero] };
const secondError = { ...second, reason: "no_data" };
const hourlyPayload = {
  reportType: "rusty_hourly_sales",
  generatedAt: "2026-12-15T01:02:03.456789+00:00",
  hourlyReports: [firstReport],
  hourlyErrors: [secondError],
};

test("requests only the exact Rusty store-days and preserves zeroes, signed overnight sales and missing days separately", async (t) => {
  const requests = [first, second];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, "/rusty_plum_hourly_sales_report");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), { requests });
    return Response.json({
      ...hourlyPayload,
      hourlyErrors: [{ ...secondError, detail: "private diagnostics" }],
    });
  });
  const withExtraFields = { ...first, internalStoreId: 123 };
  assert.deepEqual(await fetchRustyHourlyReports([withExtraFields, second]), {
    generatedAt: hourlyPayload.generatedAt,
    hourlyReports: [{ ...firstReport, hours: [zero, refund] }],
    hourlyErrors: [secondError],
  });
});

test("rejects malformed or excessive hourly requests before enqueuing a scrape", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected request"),
  );
  for (const requests of [
    [],
    [first, first],
    [{ ...first, storeKey: "003769" }],
    [{ ...first, storeKey: "1234567890" }],
    [{ ...first, businessDate: "0000-01-01" }],
    [{ ...first, businessDate: "2026-02-29" }],
    Array.from({ length: 31 }, (_, i) => ({
      ...first,
      storeKey: String(1000 + i),
    })),
  ])
    await assert.rejects(fetchRustyHourlyReports(requests), PlumProxyError);
  assert.equal(fetch.mock.callCount(), 0);
});

test("rejects malformed, incomplete, duplicate or crossed Plum hourly results", async (t) => {
  const badHours = [
    [],
    [zero, zero],
    [null],
    [{ ...zero, netCents: "100" }],
    [{ ...zero, netCents: 1.5 }],
    [{ ...zero, checks: -1 }],
    [{ ...zero, hour: -2 }],
    [{ ...zero, hour: 2147483648 }],
  ];
  const invalid = [
    { reportType: "mooyah_daily_sales" },
    { generatedAt: "2026-02-29T01:02:03Z" },
    { generatedAt: "2026-01-01T10:00:00" },
    { hourlyReports: null },
    { hourlyReports: [null] },
    { hourlyReports: [{ ...firstReport, siteId: 0 }] },
    { hourlyReports: [{ ...firstReport, storeKey: "9999" }] },
    { hourlyReports: [{ ...firstReport, businessDate: second.businessDate }] },
    { hourlyReports: [firstReport, firstReport] },
    {
      hourlyReports: [firstReport, { ...firstReport, ...second }],
      hourlyErrors: [],
    },
    ...badHours.map((hours) => ({
      hourlyReports: [{ ...firstReport, hours }],
    })),
    { hourlyErrors: [] },
    { hourlyErrors: [{ ...first, reason: "request_failed" }] },
    { hourlyErrors: [{ ...second, reason: "private diagnostics" }] },
  ];
  let payload: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  for (const overrides of invalid) {
    payload = { ...hourlyPayload, ...overrides };
    await assert.rejects(
      fetchRustyHourlyReports([first, second]),
      (e) =>
        e instanceof PlumProxyError &&
        !formatPlumError(e).includes("private diagnostics"),
    );
  }
});

test("hides Rusty hourly host diagnostics without replaying failed scrapes", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("private diagnostics", { status: 500 }),
  );
  await assert.rejects(
    fetchRustyHourlyReports([first]),
    (e) => e instanceof PlumProxyError && e.statusCode === 500 && !e.detail,
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("gives hourly reports the full scrape budget at the Docker gateway after a refused connection", async (t) => {
  const timeouts: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  let attempt = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++attempt === 1)
      throw new TypeError("connection refused", {
        cause: Object.assign(new Error(), { code: "ECONNREFUSED" }),
      });
    return Response.json(hourlyPayload);
  });
  await fetchRustyHourlyReports([first, second]);
  assert.equal(timeouts.length, 2);
  assert.ok(timeouts[1] > timeouts[0] - 1000);
});

test("Dunn sends only to its own host route and validates full store-days across site changes", async (t) => {
  const current = { storeKey: "6", businessDate: "2026-12-15" };
  const older = { ...current, businessDate: "2025-09-01" };
  const requests = [current, older];
  const hours = Array.from({ length: 25 }, (_, hour) => ({
    hour,
    checks: hour === 8 ? 2 : 0,
    netCents: hour === 24 ? -10 : 0,
  }));
  const payload = {
    ...hourlyPayload,
    reportType: "dunn_hourly_sales",
    hourlyReports: [
      { ...current, siteId: 510, hours },
      { ...older, siteId: 511, hours },
    ],
    hourlyErrors: [],
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, "/dunn_plum_hourly_sales_report");
    assert.deepEqual(JSON.parse(String(init.body)), { requests });
    return Response.json(payload);
  });
  const result = await fetchDunnHourlyReports(requests);
  assert.deepEqual(result.hourlyReports, payload.hourlyReports);
  payload.hourlyReports[0].hours = hours.filter((h) => h.hour !== 12);
  await assert.rejects(fetchDunnHourlyReports(requests), PlumProxyError);
  payload.hourlyReports[0].hours = hours;
  payload.reportType = "rusty_hourly_sales";
  await assert.rejects(fetchDunnHourlyReports(requests), PlumProxyError);
});
