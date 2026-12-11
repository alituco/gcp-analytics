import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { hourlyDashboard } from "./sharedSales";
import type { SalesReport } from "./report";

const today = "2026-12-09";
const lastYear = "2025-12-10";
const thisMonday = "2026-12-07";
const priorMonday = "2025-12-08";
const bucket = (
  storeId: number,
  date: string,
  netCents: number,
  hour = 12,
) => ({
  storeId,
  date,
  hour,
  netCents,
  checks: Number(netCents > 0),
});
function servePlum(
  t: TestContext,
  current: SalesReport["hourly"],
  prior: SalesReport["hourly"],
) {
  const stores = [
    { id: 41, storeKey: "204", name: "Alliance" },
    { id: 67, storeKey: "351", name: "Hollyhock" },
  ];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    const date = url.searchParams.get("date");
    const span = Number(url.searchParams.get("lookback"));
    assert.equal(url.pathname, "/api/mooyah/sales/hourly");
    assert.ok(date === today || date === lastYear);
    const hourly = (date === today ? current : prior).filter(
      (row) => span > 1 || row.date === date,
    );
    return Response.json({ stores, hourly });
  });
}

test("MOOYAH single day compares matched stores and preserves the full current total", async (t) => {
  servePlum(
    t,
    [bucket(41, today, 179347), bucket(67, today, 683751)],
    [bucket(67, lastYear, 736816)],
  );
  const report = await hourlyDashboard("ALL", "DAY", today, "ALL");
  assert.equal(report.current.hourly[0]?.net_sales, 8630.98);
  assert.equal(report.comparison?.current[0]?.net_sales, 6837.51);
  assert.equal(report.last_year.hourly[0]?.net_sales, 7368.16);
  assert.equal(report.comparison?.storeDays, 1);
  assert.equal(report.comparison.partial, true);
});

test("MOOYAH matches store and weekday per day and retains explicit zero reports", async (t) => {
  servePlum(
    t,
    [bucket(41, thisMonday, 280), bucket(67, today, 0, 27)],
    [bucket(67, priorMonday, 490), bucket(67, lastYear, 100, 27)],
  );
  const week = await hourlyDashboard("ALL", "WTD", today, "ALL");
  assert.equal(week.range.days, 2);
  assert.equal(week.range.lastYearDays, 1);
  assert.deepEqual(week.comparison, {
    current: [{ hour: 27, net_sales: 0, orders_count: 0 }],
    days: 1,
    storeDays: 1,
    partial: true,
  });
  assert.deepEqual(week.last_year.hourly, [
    { hour: 27, net_sales: 1, orders_count: 1 },
  ]);

  const mondays = await hourlyDashboard("ALL", "WTD", today, "1");
  assert.equal(mondays.current.hourly[0]?.net_sales, 2.8);
  assert.equal(mondays.comparison?.days, 0);
  assert.deepEqual(mondays.last_year.hourly, []);
});
