import assert from "node:assert/strict";
import test from "node:test";
import {
  changedOutsidePeriod,
  datedPricePreview,
  defaultPriceExplanation,
  orderPricePreview,
  matchesPricingReviewScope,
  parseMerchandiseAmount,
  priceDifference,
  pricingDecisionLabel,
  pricingCancellationDate,
  pricingReversalActionLabel,
  pricingReversalEvents,
  pricingReversalExplanation,
  pricingReviewLabel,
  pricingSavedTime,
  totalPricePreview,
} from "./pricingPresentation";
import type {
  PricingAdjustmentReversalEvent,
  PricingOrder,
  PricingOrderSummary,
} from "./pricingApi";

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

test("pricing audit labels preserve confirmed zero amounts and distinguish resets from saved discounts", () => {
  assert.equal(
    pricingDecisionLabel({ mode: "manual_amount", amount: "100.00" }, "USD"),
    "Product price: $100.00",
  );
  assert.equal(
    pricingDecisionLabel({ mode: "manual_amount", amount: "0.00" }, "USD"),
    "Product price: $0.00",
  );
  assert.equal(
    pricingDecisionLabel({ mode: "manual_amount" }, "USD"),
    "Confirmed product price (amount unavailable)",
  );
  assert.equal(
    pricingDecisionLabel({ mode: "default" }, "USD"),
    "Automatic pricing",
  );
  assert.equal(
    pricingDecisionLabel({ mode: "keep_discount" }, "USD"),
    "Keep discount",
  );
  assert.equal(
    pricingDecisionLabel({ mode: "restore_discount" }, "USD"),
    "Add discount back",
  );
  assert.equal(
    pricingDecisionLabel({ mode: "unavailable" }, "USD"),
    "Decision unavailable",
  );
  assert.equal(pricingDecisionLabel(null, "USD"), "Decision unavailable");
});

test("pricing save timestamps use the Phoenix calendar day with an explicit timezone", () => {
  const saved = pricingSavedTime("2026-10-21T05:39:28.614Z");
  assert.match(saved, /Oct 20, 2026/);
  assert.match(saved, /10:39 PM/);
  assert.match(saved, /MST/);
  assert.equal(pricingSavedTime("invalid"), "Time unavailable");
});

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

test("reversed review selects captured positive reversals rather than negative net sales", () => {
  for (const invoiceAdjustmentReversed of [
    undefined,
    null,
    0,
    -1,
    NaN,
    Infinity,
  ])
    assert.equal(
      matchesPricingReviewScope(
        { missingPrice: false, invoiceAdjustmentReversed },
        "reversed",
      ),
      false,
    );
  assert.equal(
    matchesPricingReviewScope(
      { missingPrice: false, invoiceAdjustmentReversed: 179.98 },
      "reversed",
    ),
    true,
  );
  assert.equal(
    matchesPricingReviewScope(
      { missingPrice: true, invoiceAdjustmentReversed: 0 },
      "missing",
    ),
    true,
  );
  assert.equal(
    matchesPricingReviewScope(
      { missingPrice: false, invoiceAdjustmentReversed: null },
      "all",
    ),
    true,
  );
});

test("reversed list labels do not imply recovered amounts remain fully restored", () => {
  const summary = {
    defaultMode: "restore_discount",
    activeMode: "default",
    currency: "USD",
    missingPrice: false,
    pricingStale: false,
    currentSales: 0,
  } as PricingOrderSummary;
  assert.equal(
    pricingReviewLabel({ ...summary, invoiceAdjustmentReversed: 179.98 }),
    "$179.98 reversed",
  );
  assert.equal(
    pricingReviewLabel({ ...summary, invoiceAdjustmentReversed: 0 }),
    "Full discount restored",
  );
  assert.equal(
    pricingReviewLabel({
      ...summary,
      invoiceAdjustmentReversed: null,
      missingPrice: true,
    }),
    "Missing original price",
  );
});

const returned: PricingAdjustmentReversalEvent = {
  date: "2026-10-13",
  amount: 179.98,
  action: "RETURN",
  reason: null,
  quantity: -2,
  title: "Captured coffee",
  saleId: "sale-1",
};

test("reversal provenance distinguishes product returns from edits without inferring cash refunds", () => {
  const receipt = {
    currency: "USD",
    invoiceAdjustmentReversalEvents: [returned],
  };
  assert.equal(
    pricingReversalExplanation(receipt),
    "Product returns reversed $179.98 of previously added value.",
  );
  assert.equal(
    pricingReversalExplanation({
      ...receipt,
      invoiceAdjustmentReversalEvents: [{ ...returned, action: "UPDATE" }],
    }),
    "Order edits reversed $179.98 of previously added value.",
  );
  assert.equal(
    pricingReversalExplanation({
      ...receipt,
      invoiceAdjustmentReversalEvents: [
        returned,
        { ...returned, amount: 20.01, action: "UPDATE" },
      ],
    }),
    "Product returns and order edits reversed $199.99 of previously added value.",
  );
  assert.equal(pricingReversalActionLabel("RETURN"), "Product return");
  assert.equal(pricingReversalActionLabel("UPDATE"), "Order edit");
  assert.equal(pricingReversalActionLabel("UNKNOWN"), "Pricing adjustment");
  assert.doesNotMatch(pricingReversalExplanation(receipt)!, /refund/i);
});

test("legacy, missing and invalid reversal evidence cannot invent a cause", () => {
  for (const invoiceAdjustmentReversalEvents of [undefined, null, []]) {
    assert.deepEqual(
      pricingReversalEvents({ invoiceAdjustmentReversalEvents }),
      [],
    );
    assert.equal(
      pricingReversalExplanation({
        currency: "USD",
        invoiceAdjustmentReversalEvents,
      }),
      null,
    );
  }
  assert.deepEqual(
    pricingReversalEvents({
      invoiceAdjustmentReversalEvents: [
        { ...returned, amount: -179.98 },
        { ...returned, amount: NaN },
        { ...returned, date: "invalid" },
      ],
    }),
    [],
  );
});

test("cancellation timestamps use the captured Chicago date across UTC midnight", () => {
  assert.equal(pricingCancellationDate("2026-10-14T02:00:00Z"), "2026-10-13");
  assert.equal(pricingCancellationDate("2026-10-13"), "2026-10-13");
  assert.equal(pricingCancellationDate(null), null);
  assert.equal(pricingCancellationDate("invalid"), null);
});
