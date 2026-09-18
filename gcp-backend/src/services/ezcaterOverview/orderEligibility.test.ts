import test from "node:test";
import assert from "node:assert/strict";
import { orderExclusion } from "./orderEligibility";
import { summarizeWeeks, type OrderRow } from "./summary";
const normal: OrderRow = {
  store_id: 1,
  event_date: "2026-08-19",
  net_earnings: "80",
  raw_financial_row: {
    Status: "Completed",
    "Food Total": "100",
    Commission: "-20",
  },
};
test("normal completed orders remain regardless of settlement timing", () => {
  assert.equal(orderExclusion(normal), null);
  assert.equal(
    orderExclusion({
      ...normal,
      raw_financial_row: { ...normal.raw_financial_row, Discounts: "-5" },
    }),
    null,
  );
});
test("cancelled, refunded, credit and adjustment cases are excluded individually", () => {
  for (const patch of [
    { Status: "Cancelled" },
    { Status: "Refunded" },
    { Status: null },
    { Adjustments: "-278" },
    { Adjustments: "5" },
    { "Food Total": "-100" },
    { "Misc Fees": "69.5" },
  ]) {
    assert.notEqual(
      orderExclusion({
        ...normal,
        raw_financial_row: { ...normal.raw_financial_row, ...patch },
      }),
      null,
    );
  }
  const cancelled = {
    ...normal,
    net_earnings: "75.06",
    raw_financial_row: {
      Status: "Cancelled",
      "Food Total": "278",
      Adjustments: "-278",
      "Misc Fees": "69.5",
    },
  };
  const eligible = [normal, cancelled].filter(
    (order) => orderExclusion(order) === null,
  );
  const weeks = summarizeWeeks("2026-08-17", "2026-08-23", eligible, []);
  assert.equal(weeks[0].orders, 1);
  assert.equal(weeks[0].netEarnings, 80);
});
