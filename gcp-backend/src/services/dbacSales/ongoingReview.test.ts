import test from "node:test";
import assert from "node:assert/strict";
import {
  ONGOING_REVIEW_START,
  originalMerchandiseValue,
  ongoingReviewHash,
  ongoingReviewState,
  ongoingReviewToken,
} from "./ongoingReview";
import { classify, type State } from "../shopifyChannels/classifier";
import { summarizeChannels } from "./channelReporting";
import { parseFilters } from "./filters";
import type { OrderRow, Snapshot } from "./summary";

const stamp = "2026-10-08T12:00:00Z";
function row(gross = "250.00", discount = "0.00"): OrderRow {
  const event = {
    sale_id: "gid://shopify/ProductSale/1",
    agreement_id: "gid://shopify/OrderAgreement/1",
    happened_at: "2026-10-06T12:00:00Z",
    agreement_reason: "ORDER",
    action_type: "ORDER",
    line_type: "PRODUCT",
    line_item_id: "10",
    quantity: 2,
    currency: "USD",
    total_amount: (Number(gross) - Number(discount)).toFixed(2),
    tax_amount: "0.00",
    discount_before_tax: discount,
    discount_after_tax: discount,
  };
  return {
    id: "123",
    name: "#123",
    date: "2026-10-06",
    currency: "USD",
    is_test: false,
    cancelled_at: null,
    payment_status: "paid",
    fulfillment_status: "fulfilled",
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
      event_count: 1,
      agreement_count: 1,
      events: [event],
    },
    invoice_reporting: { retainedSibling: "Keep this" },
  } as OrderRow;
}
function category(order = row()) {
  const state: State = {
    revision: 1,
    accounts: new Map(),
    bindings: new Map(),
    overrides: new Map(),
    resolutions: new Map(),
    addressAccounts: new Map(),
  };
  return classify(
    {
      orderId: order.id,
      orderNumber: order.name!,
      date: order.date,
      customerId: "gid://shopify/Customer/789",
      customerName: "Shopify Buyer",
      company: null,
      identityPresent: true,
      shipping: null,
      billing: null,
      customerTags: [],
      orderTags: [],
      productTitles: ["Coffee"],
      merchandiseValue: 250,
      netMerchandise: 250,
      identityUpdated: stamp,
      financialUpdated: stamp,
    },
    state,
  );
}
function decision(order: OrderRow, classification = category(order)) {
  return {
    version: 1,
    orderId: order.id,
    mode: "dismiss",
    revision: 1,
    reason: "Confirmed retail purchase",
    actor: { id: "72", name: "Admin", email: "admin@example.test" },
    savedAt: stamp,
    evidenceHash: ongoingReviewHash(order, classification),
  };
}

test("new review begins the day after the workbook; threshold is strictly over $200 initial merchandise", () => {
  assert.equal(ONGOING_REVIEW_START, "2026-10-03");
  for (const value of [0, 150, 200]) {
    const order = row(value.toFixed(2));
    assert.equal(ongoingReviewState(order, category(order)).visible, false);
  }
  const above = row("200.01", "200.01");
  assert.equal(originalMerchandiseValue(above), 200.01);
  assert.equal(ongoingReviewState(above, category(above)).eligible, true);
  assert.equal(category(above).channel, "ecomm");
  for (const date of ["2026-10-01", "2026-10-02"])
    assert.equal(
      ongoingReviewState({ ...above, date }, category(above)).visible,
      false,
    );
  assert.equal(
    ongoingReviewState({ ...above, date: "2026-10-03" }, category(above))
      .visible,
    true,
  );
});

test("shipping, tax, refunds and later edits do not inflate original merchandise threshold", () => {
  const order = row("200.00");
  const history = order.financial_history as {
    events: Record<string, unknown>[];
    event_count: number;
    agreement_count: number;
  };
  history.events[0].total_amount = "300.00";
  history.events[0].tax_amount = "100.00";
  const initial = history.events[0];
  history.events.push({
    ...initial,
    sale_id: "gid://shopify/ShippingLineSale/2",
    agreement_id: "gid://shopify/OrderAgreement/2",
    line_type: "SHIPPING",
    total_amount: "500.00",
    tax_amount: "0.00",
    line_item_id: null,
  });
  history.events.push({
    ...initial,
    sale_id: "gid://shopify/ProductSale/3",
    agreement_id: "gid://shopify/OrderAgreement/3",
    agreement_reason: "ORDER_EDIT",
    action_type: "UPDATE",
    total_amount: "500.00",
    tax_amount: "0.00",
  });
  history.event_count = history.agreement_count = 3;
  assert.equal(originalMerchandiseValue(order), 200);
  assert.equal(ongoingReviewState(order, category(order)).eligible, false);
  const shippingOnly = row();
  (shippingOnly.financial_history as typeof history).events[0].line_type =
    "SHIPPING";
  assert.equal(originalMerchandiseValue(shippingOnly), 0);
  assert.equal(
    ongoingReviewState(shippingOnly, category(shippingOnly)).visible,
    false,
  );
});

test("confirmed mapped customers, individual channel overrides and test orders do not enter the new queue", () => {
  const order = row(),
    base = category(order);
  for (const classification of [
    { ...base, method: "order_override" },
    {
      ...base,
      method: "order_override",
      channel: "unclassified" as const,
      reviewNeeded: true,
    },
    {
      ...base,
      method: "customer",
      customerMapping: {
        accountId: null,
        channel: "ecomm" as const,
        requireReview: false,
      },
    },
    { ...base, method: "account", accountId: "company" },
    undefined,
  ])
    assert.equal(ongoingReviewState(order, classification).visible, false);
  assert.equal(
    ongoingReviewState({ ...order, is_test: true }, base).eligible,
    false,
  );
  assert.equal(
    ongoingReviewState(order, { ...base, customerId: null }).eligible,
    true,
  );
});

test("genuine post-cutoff category flags stay visible below $200 and acknowledgment never changes their channel or sales", () => {
  const order = row("25.00");
  const classification = {
    ...category(order),
    channel: "unclassified" as const,
    method: "suggestion",
    reasons: ["business_tags"],
    reviewNeeded: true,
  };
  const state = ongoingReviewState(order, classification);
  assert.equal(state.eligible, true);
  assert.equal(state.visible, true);
  assert.equal(state.rule, "category_review");
  assert.equal(state.why, "Business tags need a channel");
  assert.equal(state.merchandiseValue, 25);
  const snap: Snapshot = {
    orders: [order],
    items: [],
    firstOrderDate: order.date,
    lastOrderDate: order.date,
    updatedAt: stamp,
    sourceFiltering: false,
    metadataVersioned: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[order.id, classification]]),
  };
  const filters = parseFilters({
    start: "2026-10-03",
    end: "2026-10-12",
    workbookHistory: "true",
  });
  const before = summarizeChannels(
    snap,
    filters,
    new Map([[order.id, classification]]),
  );
  order.invoice_reporting = { ongoingReview: decision(order, classification) };
  assert.equal(ongoingReviewState(order, classification).state, "reviewed");
  const after = summarizeChannels(
    snap,
    filters,
    new Map([[order.id, classification]]),
  );
  assert.deepEqual(after, before);
  assert.equal(
    after.channels!.find((channel) => channel.channel === "unclassified")!
      .netSales,
    25,
  );
  const incomplete = { ...order, financial_history_version: null };
  const pending = ongoingReviewState(incomplete, classification);
  assert.equal(pending.visible, true);
  assert.equal(pending.eligible, true);
  assert.equal(pending.merchandiseValue, null);
  assert.equal(pending.state, "pending");
  assert.equal(
    ongoingReviewState({ ...order, date: "2026-10-02" }, classification)
      .visible,
    false,
  );
});

test("per-order dismissal ignores routine sync timestamps and event order but reopens on relevant receipt or identity changes", () => {
  const order = row(),
    c = category(order);
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    ongoingReview: decision(order, c),
  };
  assert.equal(ongoingReviewState(order, c).state, "reviewed");
  const token = ongoingReviewToken(order, c);
  const refreshed = structuredClone(order),
    updated = "2026-10-09T12:00:00Z";
  Object.assign(refreshed, {
    updated_at: updated,
    financial_order_updated_at: updated,
    financial_captured_at: updated,
  });
  Object.assign(refreshed.financial_history as object, {
    order_updated_at: updated,
    captured_at: updated,
  });
  assert.equal(
    ongoingReviewState(refreshed, {
      ...c,
      identityUpdated: updated,
      financialUpdated: updated,
    }).state,
    "reviewed",
  );
  assert.equal(ongoingReviewToken(refreshed, c), token);
  const fulfilled = {
    ...refreshed,
    payment_status: "paid",
    fulfillment_status: "fulfilled",
  };
  const pending = {
    ...refreshed,
    payment_status: "pending",
    fulfillment_status: "unfulfilled",
  };
  assert.equal(
    ongoingReviewToken(fulfilled, c),
    ongoingReviewToken(pending, c),
  );
  assert.equal(ongoingReviewState(pending, c).state, "reviewed");
  for (const changes of [
    { customerName: "Different customer" },
    { customerId: "gid://shopify/Customer/999" },
    { productTitles: ["Different coffee"] },
    { orderTags: ["New evidence"] },
  ]) {
    const state = ongoingReviewState(order, { ...c, ...changes });
    assert.equal(state.state, "pending");
    assert.equal(state.stale, true);
  }
  const changed = structuredClone(order);
  (
    changed.financial_history as { events: { total_amount: string }[] }
  ).events[0].total_amount = "300.00";
  assert.equal(ongoingReviewState(changed, c).state, "pending");
  const future = { ...row(), id: "124" };
  (future.financial_history as { order_id: string }).order_id = "124";
  assert.equal(
    ongoingReviewState(future, { ...c, orderId: "124" }).state,
    "pending",
  );
});

test("incomplete financial capture stays unknown; a previously reviewed incomplete receipt remains pending", () => {
  const order = row(),
    c = category(order);
  order.invoice_reporting = { ongoingReview: decision(order, c) };
  order.financial_order_updated_at = "2026-10-07T12:00:00Z";
  const state = ongoingReviewState(order, c);
  assert.equal(state.merchandiseValue, null);
  assert.equal(state.state, "pending");
  assert.equal(state.visible, true);
  assert.equal(state.eligible, false);
  assert.equal(state.reason, "financial_history_incomplete");
  assert.equal(
    ongoingReviewState({ ...order, invoice_reporting: null }, c).visible,
    false,
  );
});

test("flagging, dismissal and reopen do not move E-commerce sales, count discounts twice, or affect inclusion overrides", () => {
  const order = row("250.00", "200.00"),
    c = category(order);
  const snap: Snapshot = {
    orders: [order],
    items: [],
    firstOrderDate: order.date,
    lastOrderDate: order.date,
    updatedAt: stamp,
    sourceFiltering: false,
    metadataVersioned: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[order.id, c]]),
  };
  const filters = parseFilters({
    start: "2026-10-03",
    end: "2026-10-12",
    workbookHistory: "true",
  });
  const before = summarizeChannels(snap, filters, new Map([[order.id, c]]));
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    ongoingReview: decision(order, c),
  };
  const reviewed = summarizeChannels(snap, filters, new Map([[order.id, c]]));
  assert.deepEqual(reviewed, before);
  assert.equal(reviewed.current.netSales, 50);
  assert.equal(
    reviewed.channels!.find((channel) => channel.channel === "ecomm")!.netSales,
    50,
  );
  assert.equal(
    reviewed.channels!.find((channel) => channel.channel === "unclassified")!
      .netSales,
    0,
  );
  delete (order.invoice_reporting as Record<string, unknown>).ongoingReview;
  assert.deepEqual(
    summarizeChannels(snap, filters, new Map([[order.id, c]])),
    before,
  );
});
