import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOrderPricingReview,
  buildOrderPricingList,
  defaultPricingOrder,
  orderPricingToken,
} from "./orderPricing";
import { invoiceFinancialHash } from "./invoiceValues";
import { parseFilters } from "./filters";
import { summarize } from "./summary";
import type { OrderRow, Snapshot } from "./summary";
import type { ReportClassification } from "./channelReporting";
import { financialHistory } from "./financialHistory";
import {
  initialShippingEvidence,
  type ShippingDecision,
} from "./shippingDecision";

test("pricing tokens ignore awareness decisions while retaining financial reporting edits", () => {
  const row = order();
  const category: ReportClassification = { channel: "ecomm" };
  const dismissed = {
    ...row,
    invoice_reporting: { ongoingReview: { mode: "keep_ecommerce" } },
  };
  assert.equal(
    orderPricingToken(dismissed, category),
    orderPricingToken(row, category),
  );
  assert.notEqual(
    orderPricingToken(
      {
        ...dismissed,
        invoice_reporting: {
          ...(dismissed.invoice_reporting as object),
          pricingDecision: { mode: "keep_discount" },
        },
      },
      category,
    ),
    orderPricingToken(row, category),
  );
});

const stamp = "2026-10-02T00:00:00Z";
function event(
  id: string,
  date: string,
  total: string,
  discount: string,
  extra: Record<string, unknown> = {},
) {
  return {
    sale_id: `gid://shopify/ProductSale/${id}`,
    agreement_id: `gid://shopify/OrderAgreement/${id}`,
    happened_at: `${date}T12:00:00Z`,
    agreement_reason: "ORDER",
    action_type: "ORDER",
    line_type: "PRODUCT",
    line_item_id: "10",
    quantity: 1,
    currency: "USD",
    total_amount: total,
    tax_amount: "0.00",
    discount_before_tax: discount,
    discount_after_tax: "0.00",
    ...extra,
  };
}
function order(
  events = [event("1", "2026-09-10", "80.00", "20.00")],
): OrderRow {
  return {
    id: "123",
    name: "#123",
    date: "2026-09-10",
    currency: "USD",
    is_test: false,
    payment_status: "paid",
    updated_at: stamp,
    financial_order_updated_at: stamp,
    financial_captured_at: stamp,
    financial_history_version: 1,
    financial_history: {
      version: 1,
      order_id: "123",
      order_updated_at: stamp,
      captured_at: stamp,
      complete: true,
      event_count: events.length,
      agreement_count: events.length,
      events,
    },
  } as OrderRow;
}
function decision(row: OrderRow, mode: string, amount?: string): OrderRow {
  return {
    ...row,
    invoice_reporting: {
      pricingDecision: {
        version: 1,
        orderId: row.id,
        currency: row.currency,
        mode,
        amount,
        source: "Confirmed order note",
        actor: "72",
        savedAt: stamp,
        financialHash: invoiceFinancialHash(row),
      },
    },
  };
}
function shippingDecision(row: OrderRow, amount: string): OrderRow {
  const value: ShippingDecision = {
    version: 1,
    orderId: row.id,
    currency: row.currency!,
    amount,
    initialEvidenceHash: initialShippingEvidence(
      row,
      financialHistory(row).events,
    ).initialEvidenceHash,
    reason: "Confirmed initial customer shipping charge",
    source: "Customer invoice",
    actor: { id: "72", name: "Admin", email: "admin@example.test" },
    savedAt: stamp,
  };
  return {
    ...row,
    invoice_reporting: {
      ...((row.invoice_reporting as object | null) ?? {}),
      shippingDecision: value,
    },
  };
}
function review(
  row: OrderRow,
  channel: ReportClassification["channel"] = "fh_roasted",
  start = "2026-09-01",
  end = "2026-09-30",
) {
  const classifications = new Map<string, ReportClassification>([
    [
      row.id,
      {
        channel,
        customerId: "gid://shopify/Customer/1",
        customerName: "Dunn Brothers St. Michael (#219)",
        accountName: "Account",
      },
    ],
  ]);
  const snapshot: Snapshot = {
    orders: [row],
    items: [
      {
        order_id: row.id,
        line_id: "10",
        title: "Coffee",
        variant_title: "5 lb",
      } as never,
    ],
    firstOrderDate: "2024-01-01",
    lastOrderDate: "2026-10-02",
    updatedAt: stamp,
    metadataVersioned: false,
    sourceFiltering: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: classifications,
  };
  const filters = parseFilters({ start, end, workbookHistory: "true" });
  const full = buildOrderPricingReview(snapshot, classifications, filters);
  const list = buildOrderPricingList(
    { ...snapshot, items: [] },
    classifications,
    filters,
  );
  assert.equal(list.periodSales, full.periodSales);
  assert.deepEqual(list.channelSales, full.channelSales);
  assert.deepEqual(
    list.orders,
    full.orders.map((receipt) =>
      Object.fromEntries(
        [
          "id",
          "number",
          "date",
          "customer",
          "customerId",
          "accountName",
          "channel",
          "currency",
          "financialComplete",
          "missingPrice",
          "needsOriginalPrice",
          "pricingStale",
          "activeMode",
          "defaultMode",
          "currentSales",
          "invoiceAdjustmentAdded",
          "invoiceAdjustmentReversed",
        ].map((field) => [field, receipt[field as keyof typeof receipt]]),
      ),
    ),
    "The receipt-free list must preserve eligibility, amounts and pricing defaults",
  );
  for (const row of list.orders)
    for (const key of [
      "expectedToken",
      "items",
      "impactDates",
      "options",
      "invoiceAdjustmentReversalEvents",
    ])
      assert(!Object.hasOwn(row, key), `The list must not include ${key}`);
  return {
    ...full,
    summary: summarize(snapshot, filters),
    row,
    snapshot,
    classifications,
    filters,
  };
}

test("partial-discount receipt retains default, previews all-channel overrides, and shows exact dashboard contribution", () => {
  const result = review(order(), "wholesale"),
    receipt = result.orders[0];
  assert.equal(receipt.defaultMode, "keep_discount");
  assert.equal(receipt.customer, "Dunn Brothers St. Michael (#219)");
  assert.equal(receipt.customerId, "gid://shopify/Customer/1");
  assert.equal(receipt.accountName, "Account");
  assert.equal(receipt.originalMerchandise, 100);
  assert.equal(receipt.items[0].title, "Coffee · 5 lb");
  assert.deepEqual(receipt.options, {
    default: 80,
    keep_discount: 80,
    restore_discount: 100,
  });
  assert.equal(receipt.currentSales, 80);
  assert.equal(result.channelSales.wholesale, 80);
  const restored = review(decision(order(), "restore_discount"), "wholesale");
  assert.equal(restored.periodSales, 100);
  assert.equal(restored.summary.current.netSales, 80);
  assert.equal(restored.summary.current.invoiceAdjustment, 20);
});

test("fully-discounted FH automatic recovery can be explicitly kept or reset without altering recorded Shopify data", () => {
  const row = order([event("1", "2026-09-10", "0.00", "100.00")]);
  assert.equal(review(row).orders[0].defaultMode, "restore_discount");
  assert.equal(review(row).periodSales, 100);
  assert.equal(review(row, "wholesale").periodSales, 0);
  const kept = decision(row, "keep_discount");
  assert.equal(review(kept).periodSales, 0);
  assert.equal(review(defaultPricingOrder(kept)).periodSales, 100);
});

test("merchandise pricing previews retain one initial shipping adjustment and later shipping reversals on their own dates", () => {
  const row = shippingDecision(
    order([
      event("1", "2026-09-10", "80.00", "20.00"),
      event("2", "2026-09-10", "5.00", "0.00", {
        line_type: "SHIPPING",
        line_item_id: null,
      }),
      event("3", "2026-09-10", "5.00", "0.00", {
        line_type: "SHIPPING",
        line_item_id: null,
      }),
      event("4", "2026-10-01", "-4.00", "0.00", {
        line_type: "SHIPPING",
        line_item_id: null,
        agreement_reason: "REFUND",
        action_type: "RETURN",
        quantity: null,
      }),
    ]),
    "15.00",
  );
  const september = review(row, "wholesale");
  assert.equal(september.orders[0].shipping, 15);
  assert.equal(september.orders[0].currentSales, 95);
  assert.equal(september.periodSales, 95);
  assert.deepEqual(september.orders[0].options, {
    default: 95,
    keep_discount: 95,
    restore_discount: 115,
  });
  assert.deepEqual(
    september.orders[0].impactDates.map(
      ({ date, current, keep_discount, restore_discount }) => ({
        date,
        current,
        keep_discount,
        restore_discount,
      }),
    ),
    [
      {
        date: "2026-09-10",
        current: 95,
        keep_discount: 95,
        restore_discount: 115,
      },
      {
        date: "2026-10-01",
        current: -4,
        keep_discount: -4,
        restore_discount: -4,
      },
    ],
  );
  const october = review(row, "wholesale", "2026-10-01", "2026-10-02");
  assert.equal(october.orders[0].shipping, -4);
  assert.deepEqual(october.orders[0].options, {
    default: -4,
    keep_discount: -4,
    restore_discount: -4,
  });
  const restored = shippingDecision(decision(row, "restore_discount"), "15.00");
  const reset = defaultPricingOrder(restored);
  assert.deepEqual(
    (reset.invoice_reporting as Record<string, unknown>).shippingDecision,
    (restored.invoice_reporting as Record<string, unknown>).shippingDecision,
  );
  assert.equal(review(restored, "wholesale").orders[0].currentSales, 115);
  assert.equal(review(reset, "wholesale").orders[0].currentSales, 95);
  const freeShipping = review(shippingDecision(row, "0.00"), "wholesale");
  assert.deepEqual(freeShipping.orders[0].options, {
    default: 80,
    keep_discount: 80,
    restore_discount: 100,
  });
  assert.equal(freeShipping.orders[0].shipping, 0);
});

test("cancelled fully-discounted pricing receipts retain both same-day adjustment directions", () => {
  const row = order([
    event("1", "2026-09-10", "0.00", "179.98"),
    event("2", "2026-09-10", "0.00", "-179.98", {
      action_type: "RETURN",
      agreement_reason: "REFUND",
      quantity: -1,
    }),
  ]);
  row.cancelled_at = "2026-09-10T18:00:00Z";
  row.payment_status = "REFUNDED";
  row.fulfillment_status = "RESTOCKED";
  const receipt = review(row).orders[0];
  assert.equal(receipt.invoiceAdjustmentAdded, 179.98);
  assert.equal(receipt.invoiceAdjustmentReversed, 179.98);
  assert.equal(receipt.currentAdjustment, 0);
  assert.equal(receipt.currentSales, 0);
  assert.equal(receipt.impactDates[0].current, 0);
  assert.equal(receipt.options.default, 0);
  assert.equal(receipt.cancelledAt, "2026-09-10T18:00:00Z");
  assert.equal(receipt.paymentStatus, "REFUNDED");
  assert.equal(receipt.fulfillmentStatus, "RESTOCKED");
  assert.deepEqual(receipt.invoiceAdjustmentReversalEvents, [
    {
      saleId: "gid://shopify/ProductSale/2",
      date: "2026-09-10",
      amount: 179.98,
      action: "RETURN",
      reason: "REFUND",
      quantity: -1,
      title: "Coffee · 5 lb",
    },
  ]);
});

test("pricing reversal provenance distinguishes order edits and respects the selected event dates", () => {
  const row = order([
    event("1", "2026-09-10", "0.00", "100.00"),
    event("2", "2026-09-11", "0.00", "-20.00", {
      action_type: "UPDATE",
      agreement_reason: "ORDER_EDIT",
      quantity: -1,
    }),
  ]);
  const receipt = review(row).orders[0];
  assert.equal(receipt.cancelledAt, null);
  assert.equal(receipt.invoiceAdjustmentReversalEvents![0].action, "UPDATE");
  assert.equal(
    receipt.invoiceAdjustmentReversalEvents![0].reason,
    "ORDER_EDIT",
  );
  assert.equal(receipt.invoiceAdjustmentReversalEvents![0].amount, 20);
  const firstDay = review(row, "fh_roasted", "2026-09-10", "2026-09-10")
    .orders[0];
  assert.equal(firstDay.invoiceAdjustmentReversed, 0);
  assert.deepEqual(firstDay.invoiceAdjustmentReversalEvents, []);
  const incomplete = review({
    ...row,
    financial_history: null,
    discounts: "100.00",
  }).orders[0];
  assert.equal(incomplete.invoiceAdjustmentReversalEvents, null);
});

test("restoring discounts uses signed product changes on their own dates, never shipping discounts or tax", () => {
  const row = decision(
    order([
      event("1", "2026-09-10", "88.00", "20.00", { tax_amount: "8.00" }),
      event("2", "2026-09-10", "5.00", "10.00", {
        line_type: "SHIPPING",
        line_item_id: null,
        quantity: null,
      }),
      event("3", "2026-10-01", "-44.00", "-10.00", {
        agreement_reason: "REFUND",
        action_type: "RETURN",
        tax_amount: "-4.00",
      }),
    ]),
    "restore_discount",
  );
  const september = review(row),
    october = review(row, "fh_roasted", "2026-10-01", "2026-10-02");
  assert.equal(september.periodSales, 105);
  assert.equal(october.periodSales, -50);
  assert.equal(september.orders[0].originalMerchandise, 100);
  assert.equal(october.orders[0].netMerchandise, -40);
  assert.deepEqual(
    september.orders[0].impactDates.map((p) => [
      p.date,
      p.current,
      p.keep_discount,
    ]),
    [
      ["2026-09-10", 105, 85],
      ["2026-10-01", -50, -40],
    ],
  );
});

test("missing original price supports confirmed zero and nonzero, clears missing flag, and resets to missing", () => {
  const row = order([
    event("1", "2026-09-10", "0.00", "0.00"),
    event("2", "2026-09-10", "29.05", "0.00", {
      line_type: "SHIPPING",
      line_item_id: null,
    }),
  ]);
  assert.equal(review(row).orders[0].missingPrice, true);
  assert.equal(review(row).orders[0].options.default, 29.05);
  const resolved = decision(row, "manual_amount", "192.20");
  assert.equal(review(resolved).periodSales, 221.25);
  assert.equal(review(resolved).orders[0].invoiceAdjustmentAdded, 192.2);
  assert.equal(review(resolved).orders[0].invoiceAdjustmentReversed, 0);
  assert.equal(review(resolved).orders[0].missingPrice, false);
  assert.equal(review(resolved).orders[0].needsOriginalPrice, true);
  assert.equal(
    review(decision(row, "manual_amount", "0.00")).periodSales,
    29.05,
  );
  assert.equal(
    review(defaultPricingOrder(resolved)).orders[0].missingPrice,
    true,
  );
});

test("legacy manual resolutions remain visible and can reset without removing other workbook evidence", () => {
  const row = order([
    event("1", "2026-09-10", "0.00", "0.00"),
    event("2", "2026-09-10", "5.00", "0.00", { line_type: "SHIPPING" }),
  ]);
  row.invoice_reporting = {
    dateEvidence: { retained: true },
    merchandiseResolution: {
      version: 1,
      orderId: row.id,
      currency: "USD",
      amount: "100.00",
      source: "Historical note",
      actor: "72",
      savedAt: stamp,
      financialHash: invoiceFinancialHash(row),
    },
  };
  assert.equal(review(row).orders[0].activeMode, "manual_amount");
  assert.equal(review(row).orders[0].manualAmount, "100.00");
  assert.equal(review(row).periodSales, 105);
  assert.deepEqual(defaultPricingOrder(row).invoice_reporting, {
    dateEvidence: { retained: true },
  });
});

test("stale saved pricing does not change sales and stale histories cannot be edited", () => {
  const original = order(),
    saved = decision(original, "restore_discount");
  saved.financial_history = order([
    event("1", "2026-09-10", "70.00", "30.00"),
  ]).financial_history;
  const receipt = review(saved).orders[0];
  assert.equal(receipt.pricingStale, true);
  assert.equal(receipt.currentSales, 70);
  assert.notEqual(orderPricingToken(saved), orderPricingToken(original));
  saved.financial_captured_at = "2026-10-03T00:00:00Z";
  assert.equal(review(saved).orders[0].canEdit, false);
  assert.equal(review(saved).periodSales, null);
});

test("excluded historical orders do not enter receipt review or impact totals; test orders are also excluded", () => {
  const row = order();
  row.invoice_reporting = {
    workbookExclusion: {
      version: 1,
      orderId: row.id,
      customerId: "gid://shopify/Customer/1",
      channel: "fh_roasted",
      scope: "invoice_values",
      reason: "absent_from_reviewed_workbook",
      coverageStart: "2024-12-29",
      cutoff: "2026-10-02",
      reportingDate: row.date,
      source: `workbook:${"a".repeat(64)}`,
    },
  };
  assert.equal(review(row).orders.length, 0);
  assert.equal(review(row).periodSales, 0);
  const flag = row.invoice_reporting as Record<string, unknown>;
  const inclusion = {
    version: 1,
    brand: "dunn_brothers",
    shopDomain: "dunn-brothers-coffee.myshopify.com",
    orderId: row.id,
    mode: "include",
    reason: "Approved customer order",
    actor: { id: "72", name: "Admin", email: "admin@example.com" },
    savedAt: stamp,
  };
  const included = review({
    ...row,
    invoice_reporting: { ...flag, salesInclusion: inclusion },
  });
  assert.equal(included.orders.length, 1);
  assert.equal(included.orders[0].canEdit, true);
  assert.equal(
    review({
      ...row,
      invoice_reporting: {
        ...flag,
        salesInclusion: { ...inclusion, mode: "exclude" },
      },
    }).orders.length,
    0,
  );
  assert.equal(review({ ...order(), is_test: true }).orders.length, 0);
});

test("later product edits disable missing-price entry and original receipt is distinct from period activity", () => {
  const row = order([
    event("1", "2026-09-10", "0.00", "0.00"),
    event("2", "2026-09-10", "5.00", "0.00", { line_type: "SHIPPING" }),
    event("3", "2026-09-12", "0.00", "0.00", {
      agreement_reason: "ORDER_EDIT",
      action_type: "UPDATE",
    }),
  ]);
  assert.equal(review(row).orders[0].hasChanges, true);
  assert.equal(review(row).orders[0].canEdit, false);
});

test("complete shipping-only discounts are excluded from merchandise review; incomplete discount evidence stays visible and read-only", () => {
  const row = order([
    event("1", "2026-09-10", "100.00", "0.00"),
    event("2", "2026-09-10", "5.00", "10.00", {
      line_type: "SHIPPING",
      line_item_id: null,
      quantity: null,
    }),
  ]);
  row.discounts = "10.00";
  const complete = review(row);
  assert.equal(complete.orders.length, 0);
  assert.equal(complete.periodSales, 105);
  const incomplete = review({
    ...row,
    financial_captured_at: "2026-10-03T00:00:00Z",
  });
  assert.equal(incomplete.orders.length, 1);
  assert.equal(incomplete.orders[0].financialComplete, false);
  assert.equal(incomplete.orders[0].canEdit, false);
  assert.equal(incomplete.orders[0].options.restore_discount, null);
});

test("the pricing list preserves unavailable financial amounts rather than presenting zero", () => {
  const row = {
    ...order(),
    discounts: "20.00",
    financial_captured_at: "2026-10-03T00:00:00Z",
  };
  const result = review(row, "wholesale");
  assert.equal(result.periodSales, null);
  assert.equal(result.channelSales.wholesale, null);
  assert.equal(result.orders[0].currentSales, null);
  const missingCurrency = { ...order(), currency: null, discounts: "20.00" };
  assert.equal(review(missingCurrency).periodSales, null);
});

test("pricing list totals include ordinary non-reviewable sales and retain mixed-currency incompleteness", () => {
  const result = review(order(), "wholesale");
  const plain = {
    ...order([event("2", "2026-09-10", "30.00", "0.00")]),
    id: "124",
    name: "#124",
  };
  plain.financial_history = {
    ...(plain.financial_history as object),
    order_id: plain.id,
  };
  const snapshot = {
    ...result.snapshot,
    orders: [result.row, plain],
    items: [],
  };
  const classifications = new Map(result.classifications);
  classifications.set(plain.id, { channel: "ecomm" });
  const full = buildOrderPricingReview(
    snapshot,
    classifications,
    result.filters,
  );
  const list = buildOrderPricingList(snapshot, classifications, result.filters);
  assert.equal(full.periodSales, 110);
  assert.equal(list.periodSales, 110);
  assert.equal(list.channelSales.ecomm, 30);
  assert.deepEqual(
    list.orders.map((row) => row.id),
    [result.row.id],
  );

  const cad = {
    ...plain,
    currency: "CAD",
    financial_history: {
      ...(plain.financial_history as object),
      events: [event("2", "2026-09-10", "30.00", "0.00", { currency: "CAD" })],
    },
  };
  const mixed = { ...snapshot, orders: [result.row, cad] };
  assert.equal(
    buildOrderPricingReview(mixed, classifications, result.filters).periodSales,
    null,
  );
  assert.equal(
    buildOrderPricingList(mixed, classifications, result.filters).periodSales,
    null,
  );
});

test("pricing list and receipt workspace apply identical payment and source eligibility", () => {
  const base = review(order());
  const paid = { ...base.row, source_name: "web" };
  const pending = {
    ...base.row,
    id: "124",
    name: "#124",
    payment_status: "pending",
    source_name: "recharge",
    financial_history: {
      ...(base.row.financial_history as object),
      order_id: "124",
    },
  };
  const snapshot = {
    ...base.snapshot,
    sourceFiltering: true,
    orders: [paid, pending],
    items: [],
  };
  const classifications = new Map(base.classifications);
  classifications.set(pending.id, { channel: "fh_roasted" });
  for (const [query, id] of [
    [{ payments: "paid" }, paid.id],
    [{ source: "subscriptions" }, pending.id],
  ] as const) {
    const filters = parseFilters({
      start: "2026-09-01",
      end: "2026-09-30",
      ...query,
    });
    const full = buildOrderPricingReview(snapshot, classifications, filters);
    const list = buildOrderPricingList(snapshot, classifications, filters);
    assert.deepEqual(
      full.orders.map((row) => row.id),
      [id],
    );
    assert.deepEqual(
      list.orders.map((row) => row.id),
      [id],
    );
    assert.equal(list.periodSales, 80);
    assert.equal(list.periodSales, full.periodSales);
    assert.deepEqual(list.channelSales, full.channelSales);
  }
});
