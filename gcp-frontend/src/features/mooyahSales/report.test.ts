import assert from "node:assert/strict";
import test from "node:test";

import { fetchWeeklySummary } from "../weeklySales/api/weeklySalesApi";
import { fetchDashboard } from "../hourlySales/api/hourlySalesApi";
import { fetchSalesReport, reportFigures, type SalesReport } from "./report";

const date = "2026-12-03";
const report: SalesReport = {
  date,
  start: date,
  end: date,
  stores: [
    { id: 41, storeKey: "101", name: "North" },
    { id: 67, storeKey: "102", name: "South" },
  ],
  expected: [
    { storeId: 41, date },
    { storeId: 67, date },
  ],
  days: [
    {
      storeId: 41,
      date,
      netCents: 1295,
      grossCents: 1395,
      taxCents: 100,
      checks: 2,
    },
  ],
  hourly: [],
  history: [],
  comparison: null,
};

test("partial weekly coverage retains missing and explicit zero store-days", () => {
  const next = "2026-12-04";
  const figures = reportFigures(
    {
      ...report,
      expected: [...report.expected, { storeId: 41, date: next }],
      days: [
        ...report.days,
        {
          storeId: 41,
          date: next,
          netCents: 0,
          grossCents: 0,
          taxCents: 0,
          checks: 0,
        },
      ],
    },
    "weekly",
  );
  assert.equal(figures.reported, 2);
  assert.equal(figures.expected, 3);
  assert.deepEqual(figures.totals, { netCents: 1295, checks: 2 });
  assert.equal(figures.stores[1].reported, 0);
  assert.equal(figures.series[1].present, true);
  assert.equal(figures.series[1].checks, 0);
});

test("native intervals can disagree with daily, omit hours and extend beyond 23", () => {
  assert.deepEqual(reportFigures(report, "hourly").series, []);
  const hourly = [
    { storeId: 41, date, hour: 13, netCents: 850, checks: 1 },
    { storeId: 41, date, hour: 14, netCents: 0, checks: 0 },
    { storeId: 67, date, hour: 13, netCents: 1490, checks: 2 },
    { storeId: 67, date, hour: 27, netCents: 35, checks: 1 },
  ];
  const figures = reportFigures({ ...report, hourly }, "hourly");
  assert.deepEqual(figures.totals, { netCents: 2375, checks: 4 });
  assert.deepEqual(
    figures.series.map((row) => [row.label, row.netCents, row.coverage]),
    [
      ["1 PM", 2340, "2 of 2 store-days"],
      ["2 PM", 0, "1 of 2 store-days"],
      ["Plum interval 27", 35, "1 of 2 store-days"],
    ],
  );
  assert.equal(figures.stores[0].checks, 1); // its Daily row contains 2
  const single = reportFigures(
    { ...report, hourly: hourly.slice(0, 2) },
    "hourly",
  );
  assert.equal(single.stores[1].reported, 0);
});
test("all MOOYAH reports use explicit brand paths and optional scoped filters", async (t) => {
  const requests: string[] = [];
  const signal = new AbortController().signal;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      requests.push(url);
      assert.equal(options.credentials, "include");
      assert.equal(options.signal, signal);
      return Response.json(report);
    },
  );
  await fetchSalesReport("daily", "", "", signal);
  await fetchSalesReport("weekly", date, "41", signal);
  await fetchSalesReport("hourly", date, "41", signal);
  assert.throws(() => fetchWeeklySummary("mooyah"));
  await assert.rejects(
    fetchDashboard({
      brand: "mooyah",
      asOf: date,
      period: "DAY",
      weekday: "ALL",
      store: "ALL",
    }),
  );
  assert.deepEqual(requests, [
    "/api/mooyah/sales/daily",
    "/api/mooyah/sales/weekly?date=2026-12-03&storeId=41",
    "/api/mooyah/sales/hourly?date=2026-12-03&storeId=41",
  ]);
});

test("prior-year net uses the same authorized stores and weekdays; a missing pair suppresses the comparison", () => {
  const date = "2025-12-04";
  const past = { ...report.days[0], date, netCents: 1000 };
  const previous = {
    start: date,
    end: date,
    expected: [{ storeId: 41, date }],
    days: [past],
  };
  const current = { ...report, comparison: previous };
  assert.equal(reportFigures(current, "weekly").comparison, null);
  const onlyNorth = { ...current, expected: [current.expected[0]] };
  assert.deepEqual(reportFigures(onlyNorth, "daily").comparison, {
    priorCents: 1000,
    priorGrossCents: 1395,
    priorChecks: 2,
    deltaCents: 295,
    percent: 29.5,
  });
  const zero = { ...previous, days: [{ ...past, netCents: 0 }] };
  assert.deepEqual(
    reportFigures({ ...onlyNorth, comparison: zero }, "daily").comparison,
    {
      priorCents: 0,
      priorGrossCents: 1395,
      priorChecks: 2,
      deltaCents: 1295,
      percent: undefined,
    },
  );
  assert.equal(
    reportFigures(
      { ...onlyNorth, comparison: { ...previous, expected: [] } },
      "daily",
    ).comparison,
    null,
  );
});

test("hourly averages require every eligible store on a date, and divide by days, not stores", () => {
  const next = "2026-12-04";
  const allBins = (storeId: number, date: string, cents: number) =>
    Array.from({ length: 24 }, (_, hour) => ({
      storeId,
      date,
      hour,
      netCents: hour === 9 ? cents : 0,
      checks: hour === 9 ? 1 : 0,
    }));
  const r = {
    ...report,
    expected: [
      ...report.expected,
      { storeId: 41, date: next },
      { storeId: 67, date: next },
    ],
    hourly: [
      ...allBins(41, date, 1100),
      ...allBins(67, date, 900),
      ...allBins(41, next, 400),
    ],
  };
  const avg = reportFigures(r, "hourly", true);
  assert.equal(avg.series[9].coverage, "1 of 2 days");
  assert.equal(avg.series[9].netCents, 2000);
  assert.equal(avg.series[9].checks, 2);
});

test("a missing native interval stays out of that hour's average denominator", () => {
  const next = "2026-12-04";
  const expected = [
    { storeId: 41, date },
    { storeId: 41, date: next },
  ];
  const hourly = [
    { storeId: 41, date, hour: 9, netCents: 1000, checks: 1 },
    { storeId: 41, date: next, hour: 11, netCents: 0, checks: 0 },
  ];
  const r = reportFigures({ ...report, hourly, expected }, "hourly", true);
  assert.deepEqual(
    r.series.map((row) => [row.label, row.netCents, row.coverage]),
    [
      ["9 AM", 1000, "1 of 2 days"],
      ["11 AM", 0, "1 of 2 days"],
    ],
  );
});
