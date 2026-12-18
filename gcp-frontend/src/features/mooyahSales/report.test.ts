import assert from "node:assert/strict";
import test from "node:test";

import {
  dailyWidgets,
  directory,
  mooyahDayparts,
  mooyahRevenueCenters,
  shift,
} from "./sharedSales";
import { fetchWeeklyVisuals } from "../weeklySales/api/weeklySalesApi";
import type { SalesReport } from "./report";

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

test("shared Daily Sales uses Plum cents and the selected stores", () => {
  const all = dailyWidgets(report, undefined, "1D", "1W", "1W");
  assert.equal(all.kpis[0].value, 12.95);
  assert.equal(all.kpis[1].value, 2);
  assert.equal(all.kpis[0].changePercent, null);
  assert.equal(all.top[0].storeId, "101");
  assert.equal(directory(report).length, 2);
  const empty = dailyWidgets(report, [102], "1D", "1D", "1D");
  assert.equal(empty.trend.length, 0);
  assert.equal(empty.top.length, 0);
});

test("partial history compares the same stores while preserving the current sales total", () => {
  const priorDate = "2025-12-04";
  const north = report.days[0];
  const prior = { ...north, date: priorDate, netCents: 1000 };
  const south = { ...north, storeId: 67, netCents: 10000 };
  const expanded = {
    ...report,
    days: [north, south],
    comparison: {
      start: priorDate,
      end: priorDate,
      expected: [prior],
      days: [prior],
    },
  };
  const sales = dailyWidgets(expanded, undefined, "1D", "1D", "1D").kpis[0];
  assert.equal(sales.value, 112.95);
  assert.equal(sales.previousValue, 10);
  assert.equal(sales.changePercent?.toFixed(1), "29.5");
  assert.equal(sales.comparisonLabel, "vs LY · 1 matched store");
});

function compReport(): SalesReport {
  const stores = Array.from({ length: 13 }, (_, i) => ({
    id: i + 1,
    storeKey: String(i + 101),
    name: `Store ${i + 1}`,
    comp: i < 12,
  }));
  const prior = shift(date, -364);
  const expected = stores.map(({ id }) => ({ storeId: id, date }));
  const days = expected.map((day) => ({
    ...report.days[0],
    ...day,
    netCents: day.storeId === 13 ? 500000 : 11000,
  }));
  return {
    ...report,
    stores,
    expected,
    days,
    comparison: {
      start: prior,
      end: prior,
      expected: expected.map((d) => ({ ...d, date: prior })),
      days: days.map((d) => ({ ...d, date: prior, netCents: 10000 })),
    },
  };
}

function compCard(r: SalesReport, keys?: number[], range = "1D") {
  return dailyWidgets(r, keys, range, "1W", "1W").kpis.find(
    (kpi) => kpi.label === "Comp Sales",
  );
}

test("COMP sales keeps the full total and compares only the 9/10 matched stores in the filter", () => {
  const r = compReport();
  r.comparison!.days = r.comparison!.days.filter((d) => d.storeId !== 10);
  const card = compCard(
    r,
    [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 113],
  )!;
  assert.equal(card.value, 1100);
  assert.equal(card.previousValue, 900);
  assert.equal(card.changePercent, 10);
  assert.equal(card.hideComparison, false);
  assert.equal(card.comparisonLabel, "vs LY · 9/10 matched");
  assert.equal(compCard(r, [101, 102])?.comparisonLabel, "vs LY · 2/2 matched");
  assert.equal(compCard(r, [113]), undefined);
});

test("COMP denominator includes stores with no current sales report", () => {
  const r = compReport();
  r.days = r.days.filter((d) => d.storeId <= 9 || d.storeId === 13);
  const card = compCard(r)!;
  assert.equal(card.value, 990);
  assert.equal(card.previousValue, 900);
  assert.equal(card.changePercent, 10);
  assert.equal(card.comparisonLabel, "vs LY · 9/12 matched");
});

test("COMP distinguishes no match from a reported zero last year", () => {
  const r = compReport();
  const unmatched = compCard({ ...r, comparison: null })!;
  assert.equal(unmatched.changePercent, null);
  assert.equal(unmatched.hideComparison, true);
  assert.equal(unmatched.supportingText, "0/12 matched");
  r.comparison!.days[0].netCents = 0;
  const zero = compCard(r, [101])!;
  assert.equal(zero.comparisonLabel, "vs LY · 1/1 matched");
  assert.equal(zero.changePercent, null);
  assert.equal(zero.hideComparison, false);
});

test("legacy responses require complete weeks per COMP store", () => {
  const r = compReport();
  const prior = r.comparison!;
  for (let i = 1; i < 7; i++) {
    for (const id of [1, 2]) {
      const day = { ...r.days[id - 1], date: shift(date, -i) };
      r.expected.push(day);
      r.days.push(day);
      const lastYear = { ...day, date: shift(day.date, -364), netCents: 10000 };
      prior.expected.push(lastYear);
      if (id !== 2 || i !== 3) prior.days.push(lastYear);
    }
  }
  const card = compCard(r, [101, 102], "1W")!;
  assert.equal(card.value, 1540);
  assert.equal(card.previousValue, 700);
  assert.equal(card.changePercent, 10);
  assert.equal(card.comparisonLabel, "vs LY · 1/2 matched");
});

test("monthly KPIs include holiday pairs, retain unmatched sales and count each COMP store once", () => {
  const r = compReport();
  const holiday = "2026-11-26";
  // Ten of twelve COMP stores report. Store 13 has no history and is non-COMP.
  r.days = r.days.filter((d) => d.storeId <= 10 || d.storeId === 13);
  r.dailyComparisons = r.days
    .filter((d) => d.storeId <= 10)
    .flatMap((d) => [
      { ...d, priorNetCents: 10000, priorChecks: 2 },
      {
        storeId: d.storeId,
        date: holiday,
        netCents: 0,
        checks: 0,
        priorNetCents: d.storeId === 1 ? 10000 : 0,
        priorChecks: d.storeId === 1 ? 2 : 0,
      },
    ]);
  // Store 1 also has a sale opposite a long gap. It is in the headline only.
  r.days.push({ ...r.days[0], date: "2026-11-25", netCents: 22000, checks: 4 });
  const month = dailyWidgets(r, undefined, "1M", "1M", "1M");
  const [sales, checks, average, comp] = month.kpis;
  assert.equal(sales.value, 6320);
  assert.equal(sales.previousValue, 1100);
  assert.equal(sales.changePercent, 0);
  assert.equal(sales.comparisonLabel, "vs LY · 10 matched stores");
  assert.equal(checks.value, 26);
  assert.equal(checks.previousValue, 22);
  assert.equal(checks.changePercent?.toFixed(1), "-9.1");
  assert.equal(average.value, 6320 / 26);
  assert.equal(average.previousValue, 50);
  assert.equal(average.changePercent, 10);
  assert.equal(comp.value, 1320);
  assert.equal(comp.comparisonLabel, "vs LY · 10/12 matched");
  assert.equal(comp.changePercent, 0);
  assert.equal(month.top[0].compSalesPercent, null);
  assert.equal(month.top[1].sales, 330);
  assert.equal(month.top[1].compSalesPercent, -45);
  const selected = dailyWidgets(r, [101], "1W", "1D", "3M");
  assert.equal(selected.kpis[3].comparisonLabel, "vs LY · 1/1 matched");
  assert.equal(selected.kpis[3].changePercent, 10);
  assert.equal(selected.top[0].compSalesPercent, -45);
  assert.equal(selected.trend.length, 1);
});

test("a fully closed current day still has sales and traffic comparisons", () => {
  const r = compReport();
  r.days = [];
  r.dailyComparisons = [
    {
      storeId: 1,
      date,
      netCents: 0,
      checks: 0,
      priorNetCents: 1500,
      priorChecks: 1,
    },
  ];
  const closed = dailyWidgets(r, [101], "1D", "1D", "1D");
  assert.deepEqual(
    closed.kpis.map((kpi) => kpi.value),
    [0, 0, 0, 0],
  );
  assert.deepEqual(
    closed.kpis.map((kpi) => kpi.changePercent),
    [-100, -100, null, -100],
  );
  assert.equal(closed.top[0].compSalesPercent, -100);
  assert.equal(compCard(r, [102]), undefined);
});

test("a server exclusion cannot fall back to raw prior sales and zero prior sales have no rate", () => {
  const r = compReport();
  r.dailyComparisons = [];
  assert.equal(compCard(r)?.supportingText, "0/12 matched");
  assert.equal(
    dailyWidgets(r, [101], "1D", "1D", "1D").top[0].compSalesPercent,
    null,
  );
  r.dailyComparisons = [{ ...r.days[0], priorNetCents: 0, priorChecks: 0 }];
  const cards = dailyWidgets(r, [101], "1D", "1D", "1D").kpis;
  assert.equal(cards[3].comparisonLabel, "vs LY · 1/1 matched");
  assert.ok(cards.every((card) => card.changePercent === null));
});

test("dayparts use native hourly totals and label sales coverage gaps", () => {
  const facts = {
    ...report,
    days: [...report.days, { ...report.days[0], storeId: 67 }],
    daypartProfile: [{ daypart: "Lunch", window: "10:00am - 2:00pm" }],
    dayparts: [
      { storeId: 41, date, part: 0, netCents: 1200, checks: 2 },
      { storeId: 41, date, part: null, netCents: 800, checks: 1 },
    ],
  };
  const result = mooyahDayparts(facts, undefined, "1D");
  assert.equal(result.data[0].sales, 12);
  assert.equal(result.data[0].traffic, 2);
  assert.equal(result.data[0].salesMixPercent, 100);
  assert.equal(result.data[0].salesChangePercent, null);
  assert.equal(result.coverage.excludedStores[0].storeId, "102");
});

test("revenue center cards use scoped Plum names under the shared drilldown groups", () => {
  const facts = {
    ...report,
    revenue_centers: [
      {
        storeId: 41,
        date,
        centers: [
          { name: "Dine In", netCents: 1000, checks: 2 },
          { name: "Call In", netCents: 500, checks: 1 },
          { name: "FUNDRAISER", netCents: 1000, checks: 2 },
          { name: "Fundraiser  ToGo", netCents: 2000, checks: 3 },
          { name: "Kiosk Any", netCents: 100, checks: 1 },
        ],
      },
      {
        storeId: 67,
        date,
        centers: [{ name: "Drive Thru", netCents: 4000, checks: 4 }],
      },
    ],
  };
  const model = mooyahRevenueCenters(facts, [101], "1D");
  assert.deepEqual(
    model.channels.map((row) => row.channel),
    ["Dine In", "Call In"],
  );
  assert.deepEqual(
    model.segments.map((row) => row.revCenterId),
    ["Dine In", "Call In"],
  );
  assert.deepEqual(
    model.hierarchy.rootNodes.map((group) => [
      group.label,
      group.childIds?.filter((id) =>
        model.channels.some((row) => row.revCenterId === id),
      ),
    ]),
    [
      ["On-Premise", ["Dine In"]],
      ["Off-Premise", ["Call In"]],
      ["Catering", []],
    ],
  );
  assert.equal(model.segments[0].avgCheck, 5);
  assert.equal(model.segments[0].traffic, 2);
  assert.equal(
    model.channels.reduce((total, row) => total + row.value, 0),
    100,
  );
});

test("MOOYAH Weekly Sales gets trend and scoped Channel Mix from one weekly request", async (t) => {
  const scope = new AbortController();
  const earlier = "2026-11-03";
  const missing = "2026-11-19";
  const closed = "2026-11-20";
  const facts = {
    ...report,
    days: [
      report.days[0],
      { ...report.days[0], date: missing },
      {
        storeId: 41,
        date: closed,
        netCents: 0,
        grossCents: 0,
        taxCents: 0,
        checks: 0,
      },
      { ...report.days[0], storeId: 67 },
    ],
    revenue_centers: [
      {
        storeId: 41,
        date,
        centers: [
          { name: "Dine In", netCents: 1000, checks: 2 },
          { name: "Kiosk Any", netCents: 9000, checks: 5 },
        ],
      },
      {
        storeId: 41,
        date: earlier,
        centers: [{ name: "To Go", netCents: 2500, checks: 5 }],
      },
      {
        storeId: 67,
        date,
        centers: [{ name: "Catering", netCents: 9000, checks: 3 }],
      },
    ],
  };
  const request = t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: RequestInit) => {
      assert.match(
        url,
        /\/api\/mooyah\/sales\/weekly\?lookback=28&date=2026-12-03&includeRevenueCenters=1$/,
      );
      assert.equal(init.signal, scope.signal);
      return Response.json(facts);
    },
  );
  const { summary, channelMix } = await fetchWeeklyVisuals(
    "mooyah",
    4,
    date,
    [101],
    scope.signal,
  );
  assert.equal(request.mock.callCount(), 1);
  assert.equal(summary.asOf, date);
  assert.ok(summary.weeklyData.length > 0);
  assert.equal(channelMix.start, "2026-11-06");
  assert.equal(channelMix.missingStoreDays, 1);
  assert.deepEqual(channelMix.channels, [
    {
      channel: "Dine In",
      revCenterId: "Dine In",
      netSales: 10,
      checkCount: 2,
      pct: 100,
    },
  ]);
});

test("time horizon store filters combine matched cents and retain all reported totals", () => {
  const facts = {
    ...report,
    days: [report.days[0], { ...report.days[0], storeId: 67, netCents: 295 }],
    fiscal: { YTD: "2026-01-05" },
    horizonComparisons: [
      {
        storeId: 41,
        horizon: "YTD" as const,
        netCents: 1295,
        checks: 2,
        matchedNetCents: 1000,
        priorNetCents: 500,
        coverage: {
          eligibleDays: 3,
          matchedDays: 2,
          excludedDays: 4,
          comparisonStart: "2026-01-09",
          storeCount: 1,
        },
      },
      {
        storeId: 67,
        horizon: "YTD" as const,
        netCents: 295,
        checks: 2,
        matchedNetCents: 200,
        priorNetCents: 1000,
        coverage: {
          eligibleDays: 7,
          matchedDays: 2,
          excludedDays: 0,
          comparisonStart: "2026-01-05",
          storeCount: 1,
        },
      },
    ],
  };
  const selected = (keys?: number[]) =>
    dailyWidgets(facts, keys, "1D", "1D", "1D").horizons;
  assert.deepEqual(selected(), [
    {
      horizon: "YTD",
      sales: 15.9,
      trafficCount: 4,
      varianceToLY: -20,
      coverage: {
        eligibleDays: 10,
        matchedDays: 4,
        excludedDays: 4,
        comparisonStart: null,
        storeCount: 2,
      },
    },
  ]);
  assert.deepEqual(selected([101]), [
    {
      horizon: "YTD",
      sales: 12.95,
      trafficCount: 2,
      varianceToLY: 100,
      coverage: facts.horizonComparisons[0].coverage,
    },
  ]);
  assert.deepEqual(selected([999]), []);
});
