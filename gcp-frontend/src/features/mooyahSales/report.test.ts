import assert from "node:assert/strict";
import test from "node:test";

import { dailyWidgets, directory } from "./sharedSales";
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
