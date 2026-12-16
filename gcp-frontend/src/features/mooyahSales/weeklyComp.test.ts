import assert from "node:assert/strict";
import test from "node:test";
import type { SalesReport } from "./report";
import { shift, weeklyData } from "./sharedSales";
import { weeklyTotals } from "../weeklySales/weeklyTotals";

const weekEnd = "2026-12-06";
const days = Array.from({ length: 7 }, (_, index) => shift(weekEnd, index - 6));
function storeDays(
  storeId: number,
  dates: string[],
  netCents: number,
  checks: number,
) {
  return dates.map((date) => ({
    storeId,
    date,
    netCents,
    grossCents: netCents,
    taxCents: 0,
    checks,
  }));
}

test("MOOYAH weekly comps honor each configured store flag and require seven paired days", async (t) => {
  const prior = days.map((date) => shift(date, -364));
  const expected = [
    ...storeDays(1, days, 2000, 3),
    ...storeDays(2, days, 8000, 9),
    ...storeDays(3, days, 90000, 90),
    ...storeDays(4, days, 3000, 6),
    ...storeDays(5, days.slice(1), 3000, 6),
  ];
  const priorDays = [
    ...storeDays(1, prior, 1000, 2),
    ...storeDays(2, prior, 9000, 8),
    ...storeDays(3, prior, 1000, 1),
    ...storeDays(4, prior.slice(1), 2000, 3),
    ...storeDays(5, prior.slice(1), 2000, 3),
  ];
  const report: SalesReport = {
    date: weekEnd,
    start: days[0],
    end: weekEnd,
    stores: [
      { id: 1, storeKey: "351", name: "Hollyhock", comp: true },
      { id: 2, storeKey: "353", name: "Fort Worth", comp: true },
      { id: 3, storeKey: "356", name: "Rockwall", comp: false },
      { id: 4, storeKey: "204", name: "Alliance", comp: true },
      { id: 5, storeKey: "309", name: "O’Fallon", comp: true },
    ],
    days: expected,
    expected,
    hourly: [],
    history: [],
    comparison: {
      start: prior[0],
      end: prior[6],
      days: priorDays,
      expected: priorDays,
    },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(report));

  const { stores, weeklyData: trend } = await weeklyData(1, weekEnd);
  assert.deepEqual(
    stores.map(({ isComp }) => isComp),
    [true, true, false, true, true],
  );
  assert.deepEqual(
    stores.map(({ weeklySales }) => weeklySales),
    [140, 560, 6300, 210, 180],
  );
  assert.deepEqual(
    stores.map(({ lastYearWeeklySales }) => lastYearWeeklySales),
    [70, 630, undefined, undefined, undefined],
  );
  assert.equal(stores[0].salesChangePercent, 100);
  assert.ok(Number.isNaN(stores[2].salesChangePercent));
  assert.ok(Number.isNaN(stores[3].trafficChangePercent));
  assert.ok(Number.isNaN(stores[4].salesChangePercent));

  const totals = weeklyTotals(stores, true);
  assert.equal(totals.totalSales, 7390);
  assert.equal(totals.totalTraffic, 792);
  assert.equal(totals.salesChangePercent, 0);
  assert.equal(totals.trafficChangePercent, 20);
  assert.equal(totals.matchedCompStores, 2);
  assert.equal(trend[0].sales, 7390);
  assert.equal(trend[0].salesGrowthPercent, 0);
});

test("MOOYAH group totals retain sales when no comp comparison is available", () => {
  const totals = weeklyTotals(
    [
      {
        isComp: false,
        weeklySales: 120,
        weeklyTraffic: 7,
        salesChangePercent: 12,
        trafficChangePercent: 5,
      },
    ],
    true,
  );
  assert.equal(totals.totalSales, 120);
  assert.equal(totals.totalTraffic, 7);
  assert.equal(totals.matchedCompStores, 0);
  assert.ok(Number.isNaN(totals.salesChangePercent));
  assert.ok(Number.isNaN(totals.trafficChangePercent));
});

test("MOOYAH sales remain available when a historical day has no tax breakdown", async (t) => {
  const current = storeDays(1, days, 1234, 2);
  const prior = storeDays(
    1,
    days.map((day) => shift(day, -7)),
    2345,
    4,
  );
  const allDays = [...prior, ...current];
  const report: SalesReport = {
    date: weekEnd,
    start: prior[0].date,
    end: weekEnd,
    stores: [{ id: 1, storeKey: "257", name: "Transition" }],
    days: allDays.map((day, i) => (i === 0 ? { ...day, taxCents: null } : day)),
    expected: allDays,
    hourly: [],
    history: [],
    comparison: null,
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(report));
  const { stores, weeklyData: trend } = await weeklyData(2, weekEnd);
  for (const weeks of [trend, stores[0].weeklyHistory]) {
    assert.equal(weeks[0].sales, 164.15);
    assert.equal(weeks[0].traffic, 28);
    assert.equal(weeks[0].tax, null);
    assert.equal(weeks[1].tax, 0);
  }
});
