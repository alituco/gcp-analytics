import test from "node:test";
import assert from "node:assert/strict";
import {
  splitAmounts,
  splitCategories,
  weeklyTooltip,
  financialPercent,
  orderedCategories,
  chartAmounts,
  displayedTotal,
} from "./feeTooltip";
import type { Totals } from "./types";
const totals: Totals = {
  orders: 2,
  payments: 1,
  sales: 293.95,
  netEarnings: 211.13,
  cashPaid: 211.13,
  fees: 89.42,
  advertising: -12,
  unexplained: 0,
  breakdown: [
    { label: "Food Total", amount: 263.95 },
    { label: "Delivery Fee", amount: 30 },
    { label: "Commission", amount: -39.08 },
    { label: "Sales Tax", amount: 18.48 },
    { label: "Sales Tax Remitted by ezCater", amount: -18.48 },
    { label: "Tip", amount: 6.6 },
    { label: "Payment Transaction Fee", amount: -9.34 },
    { label: "Misc Fees", amount: -30 },
    { label: "Rewards", amount: -11 },
  ],
};
test("store proceeds replace gross components; deductions remain separate and signed", () => {
  assert.deepEqual(
    splitAmounts(totals),
    [211.13, 0, -39.08, -18.48, -9.34, 0, 0, -30, 0, -11],
  );
  assert.equal(
    splitCategories.some((c) => String(c.label) === "Caterer Total Due"),
    false,
  );
  const html = weeklyTooltip(totals);
  for (const c of splitCategories) {
    assert.ok(html.includes(c.label));
    assert.ok(html.includes(c.color));
  }
  assert.ok(html.includes("$211.13"));
  assert.ok(html.includes("$39.08"));
  assert.doesNotMatch(
    html.replace(/<[^>]*>/g, ""),
    /Customer paid|Unreconciled|Statement marketing|Payment processing/,
  );
});
test("bar and hover use the same displayed total as percentage denominator", () => {
  assert.equal(displayedTotal(totals), 319.03);
  assert.equal(financialPercent(211.13, totals), "66.2%");
  assert.equal(financialPercent(39.08, totals), "12.2%");
  assert.equal(
    financialPercent(10, { ...totals, netEarnings: 0, breakdown: [] }),
    "—",
  );
  const sum = chartAmounts(totals).reduce(
    (n, amount) => n + parseFloat(financialPercent(amount, totals)),
    0,
  );
  assert.ok(Math.abs(sum - 100) <= 0.2);
  assert.equal(
    orderedCategories([totals])[0].label,
    "To store (Caterer Total Due)",
  );
  assert.equal(orderedCategories([totals])[1].label, "Commission");
  assert.match(weeklyTooltip(totals), /% of displayed total/);
});
test("credits remain negative, not silently converted to fees", () => {
  const credit = {
    ...totals,
    netEarnings: 90,
    breakdown: [
      { label: "Commission", amount: -20 },
      { label: "Misc Fees", amount: 10 },
    ],
  };
  assert.equal(displayedTotal(credit), 100);
  assert.equal(financialPercent(chartAmounts(credit)[7], credit), "-10.0%");
  assert.equal(
    chartAmounts(credit).reduce(
      (n, amount) => n + parseFloat(financialPercent(amount, credit)),
      0,
    ),
    100,
  );
  assert.match(weeklyTooltip(credit), /-\$10.00/);
});
test("source total is preserved even when workbook components do not balance", () => {
  const html = weeklyTooltip({ ...totals, netEarnings: 216.69 });
  assert.ok(html.includes("$216.69"));
  assert.doesNotMatch(html, /Unreconciled/);
});
