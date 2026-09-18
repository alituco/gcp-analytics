import test from "node:test";
import assert from "node:assert/strict";
import { cents, parseFilters, summarize, summarizeWeeks } from "./summary";

test("fulfillment week is independent of a later payment week", () => {
  const order = {
    store_id: 1,
    event_date: "2026-08-02",
    payment_date: "2026-08-05",
    net_earnings: "80",
    raw_financial_row: { Commission: "-20" },
  };
  const weeks = summarizeWeeks("2026-07-27", "2026-08-09", [order], []);
  assert.deepEqual(
    weeks.map((w) => w.netEarnings),
    [80, 0],
  );
  assert.deepEqual(
    weeks.map((w) => w.fees || 0),
    [20, 0],
  );
});

test("weekly chart groups Monday through Sunday and retains empty and partial weeks", () => {
  const rows = [
    {
      store_id: 1,
      event_date: "2026-09-06",
      net_earnings: "80",
      raw_financial_row: { "Food Total": "100", Commission: "-20" },
    },
    {
      store_id: 1,
      event_date: "2026-09-07",
      net_earnings: "40",
      raw_financial_row: { "Food Total": "50", Commission: "-10" },
    },
  ];
  const weeks = summarizeWeeks("2026-09-01", "2026-09-17", rows, []);
  assert.deepEqual(
    weeks.map((w) => w.week),
    ["2026-08-31", "2026-09-07", "2026-09-14"],
  );
  assert.deepEqual(
    weeks.map((w) => w.netEarnings),
    [80, 40, 0],
  );
  assert.deepEqual(
    weeks.map((w) => w.partial),
    [true, false, true],
  );
  assert.equal(
    weeks.reduce((s, w) => s + w.fees, 0),
    30,
  );
});

test("money uses cents and preserves signed fees", () => {
  assert.equal(cents("185.0"), 18500);
  assert.equal(cents("-7.19"), -719);
  assert.equal(cents("0.00"), 0);
  assert.throws(() => cents("bad"));
});
test("net earnings are independent of earlier payouts", () => {
  const result = summarize(
    [{ id: 1, store_key: "220", display_name: "Davenport" }],
    [
      {
        store_id: 1,
        net_earnings: "42.14",
        raw_financial_row: {
          "Food Total": "43.98",
          Commission: "-6.60",
          Tip: "6.60",
          "Payment Transaction Fee": "-1.40",
          Adjustments: "1.76",
          Rewards: "-2.20",
        },
      },
    ],
    [{ store_id: 1, amount: "21.95", advertising_total: "0" }],
  );
  assert.equal(result.totals.sales, 43.98);
  assert.equal(result.totals.netEarnings, 42.14);
  assert.equal(result.totals.cashPaid, 21.95);
  assert.equal(result.totals.fees, 10.2);
  assert.equal(result.totals.unexplained, 0);
});
test("preserve discrepancies and separate advertising instead of hiding or double-deducting", () => {
  const result = summarize(
    [],
    [
      {
        store_id: 1,
        net_earnings: "80",
        raw_financial_row: { "Food Total": "100", Commission: "-10" },
      },
    ],
    [{ store_id: 1, amount: "75", advertising_total: "-5" }],
  );
  assert.equal(result.totals.unexplained, -10);
  assert.equal(result.totals.netEarnings, 80);
  assert.equal(result.totals.advertising, -5);
});
test("filters reject unauthorized stores, invalid dates, reversed dates and excessive ranges", () => {
  assert.deepEqual(
    parseFilters({ start: "2026-07-01", end: "2026-09-17" }, [1, 2]).storeIds,
    [1, 2],
  );
  for (const q of [
    { start: "2026-02-30", end: "2026-03-01" },
    { start: "2026-07-02", end: "2026-07-01" },
    { start: "2020-01-01", end: "2026-07-01" },
    { start: "2026-07-01", end: "2026-09-17", storeId: "3" },
  ])
    assert.throws(() => parseFilters(q, [1, 2]));
});
test("empty stores stay visible and no orders is not fabricated revenue", () => {
  const result = summarize(
    [{ id: 1, store_key: "7", display_name: "Hopkins" }],
    [],
    [],
  );
  assert.equal(result.stores.length, 1);
  assert.equal(result.totals.sales, 0);
  assert.equal(result.stores[0].orders, 0);
});

test("marketplace fee tax is a deduction even though the workbook stores a positive charge", () => {
  const result = summarize(
    [],
    [
      {
        store_id: 1,
        net_earnings: "78",
        raw_financial_row: {
          "Food Total": "100",
          Commission: "-20",
          "Marketplace Fees Tax": "2",
        },
      },
    ],
    [],
  );
  assert.equal(result.totals.fees, 22);
  assert.equal(result.totals.unexplained, 0);
});
