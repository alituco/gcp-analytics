import assert from "node:assert/strict";
import test from "node:test";
import {
  changedOutsidePeriod,
  datedPricePreview,
  defaultPriceExplanation,
  orderPricePreview,
  parseMerchandiseAmount,
  priceDifference,
  totalPricePreview,
} from "./pricingPresentation";
import type { PricingOrder } from "./pricingApi";

const order = {
  defaultMode: "restore_discount",
  netMerchandise: 0,
  shipping: 15.37,
  currentSales: 115.37,
  options: { default: 115.37, keep_discount: 15.37, restore_discount: 115.37 },
  manualAppliesInPeriod: true,
  manualDate: "2026-08-12",
  impactDates: [
    {
      date: "2026-08-12",
      channel: "fh_roasted",
      current: 115.37,
      default: 115.37,
      keep_discount: 15.37,
      restore_discount: 115.37,
    },
  ],
} as PricingOrder;

test("backend option amounts are authoritative; current and default can differ", () => {
  const saved = { ...order, currentSales: 15.37 };
  assert.equal(orderPricePreview(saved, "default", ""), 115.37);
  assert.equal(
    priceDifference(
      orderPricePreview(saved, "default", ""),
      saved.currentSales,
    ),
    100,
  );
  assert.equal(orderPricePreview(saved, "keep_discount", ""), 15.37);
});
test("a manual confirmation adds only to known merchandise and shipping, including explicit zero", () => {
  assert.equal(orderPricePreview(order, "manual_amount", "100"), 115.37);
  assert.equal(orderPricePreview(order, "manual_amount", "0.00"), 15.37);
  assert.equal(orderPricePreview(order, "manual_amount", ""), null);
  assert.equal(
    orderPricePreview({ ...order, shipping: null }, "manual_amount", "100"),
    null,
  );
  assert.equal(
    orderPricePreview(
      { ...order, netMerchandise: null },
      "manual_amount",
      "100",
    ),
    null,
  );
});
test("manual confirmations outside the selection do not alter this period", () => {
  assert.equal(
    orderPricePreview(
      { ...order, manualAppliesInPeriod: false },
      "manual_amount",
      "100",
    ),
    15.37,
  );
  assert.equal(
    changedOutsidePeriod(
      order,
      "manual_amount",
      "100",
      "2026-09-01",
      "2026-09-30",
    ),
    true,
  );
});
test("invalid money input is never coerced to zero", () => {
  for (const value of [
    "",
    "-1",
    "12.345",
    "1,000",
    "1e2",
    "Infinity",
    "123456789",
  ])
    assert.equal(parseMerchandiseAmount(value), null);
  assert.equal(parseMerchandiseAmount(" 0 "), 0);
  assert.equal(parseMerchandiseAmount("123.45"), 123.45);
});
test("period and channel previews preserve cents without converting incomplete totals into numbers", () => {
  assert.equal(totalPricePreview(1000.37, 115.37, 15.37), 900.37);
  assert.equal(totalPricePreview(0.3, 0.1, 0.2), 0.4);
  assert.equal(totalPricePreview(null, 115.37, 15.37), null);
  assert.equal(totalPricePreview(1000, null, 115.37), null);
  assert.equal(totalPricePreview(1000, 115.37, null), null);
  assert.equal(priceDifference(null, 0), null);
});
test("later reversals changing outside selected dates are surfaced", () => {
  const changed = {
    ...order,
    impactDates: [
      ...order.impactDates,
      {
        date: "2026-09-10",
        channel: "fh_roasted",
        current: -20,
        default: -20,
        keep_discount: 0,
        restore_discount: -20,
      },
    ],
  };
  assert.equal(
    changedOutsidePeriod(
      changed,
      "keep_discount",
      "",
      "2026-08-01",
      "2026-08-31",
    ),
    true,
  );
  assert.equal(
    changedOutsidePeriod(changed, "default", "", "2026-08-01", "2026-08-31"),
    false,
  );
});
test("default wording distinguishes partial discounts and missing original prices", () => {
  assert.match(
    defaultPriceExplanation({ ...order, defaultMode: "keep_discount" }),
    /Keep the discount deducted/,
  );
  assert.match(defaultPriceExplanation(order), /fully discounted to \$0/);
  assert.match(
    defaultPriceExplanation({ ...order, defaultMode: "manual_amount" }),
    /no original merchandise price/,
  );
});

test("manual date preview replaces only the saved merchandise adjustment on its actual date", () => {
  const manual = {
    ...order,
    manualAmount: "100.00",
    activeMode: "manual_amount" as const,
  };
  const originalDate = order.impactDates[0];
  assert.equal(
    datedPricePreview(manual, originalDate, "manual_amount", "150.00"),
    165.37,
  );
  assert.equal(
    datedPricePreview(manual, originalDate, "manual_amount", "0"),
    15.37,
  );
  assert.equal(
    datedPricePreview(manual, originalDate, "manual_amount", ""),
    null,
  );
  assert.equal(
    datedPricePreview(
      manual,
      { ...originalDate, date: "2026-09-10", current: -10 },
      "manual_amount",
      "150",
    ),
    -10,
  );
  assert.equal(
    changedOutsidePeriod(
      manual,
      "manual_amount",
      "100",
      "2026-09-01",
      "2026-09-30",
    ),
    false,
  );
  assert.equal(
    changedOutsidePeriod(
      manual,
      "manual_amount",
      "150",
      "2026-09-01",
      "2026-09-30",
    ),
    true,
  );
});
