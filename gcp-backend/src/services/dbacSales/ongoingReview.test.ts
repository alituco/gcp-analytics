import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  ONGOING_REVIEW_START,
  originalMerchandiseValue,
  ongoingReviewHash,
  ongoingReviewState,
  ongoingReviewToken,
} from "./ongoingReview";
import { classify, type State } from "../shopifyChannels/classifier";
import { summarizeChannels } from "./channelReporting";
import { BRAND, SHOP_DOMAIN, parseFilters } from "./filters";
import { financialHistory } from "./financialHistory";
import { invoiceFinancialHash } from "./invoiceValues";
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

/** Simulate PostgreSQL JSONB's recursive key ordering, then the pg JSON parse. */
function jsonbRoundTrip(value: unknown): unknown {
  const ordered = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(ordered);
    if (!entry || typeof entry !== "object") return entry;
    return Object.fromEntries(
      Object.entries(entry)
        .sort(
          ([a], [b]) =>
            Buffer.byteLength(a) - Buffer.byteLength(b) ||
            Buffer.compare(Buffer.from(a), Buffer.from(b)),
        )
        .map(([key, nested]) => [key, ordered(nested)]),
    );
  };
  return JSON.parse(JSON.stringify(ordered(value)));
}

function excludedOrder() {
  const order = row();
  order.invoice_reporting = {
    retainedSibling: "Keep this",
    pricingDecision: jsonbRoundTrip({
      reason: "Saved price",
      amount: "250.00",
    }),
    merchandiseResolution: jsonbRoundTrip({
      reason: "Keep price",
      mode: "keep",
    }),
    shippingDecision: jsonbRoundTrip({
      reason: "Saved shipping",
      amount: "5.00",
    }),
    salesInclusion: {
      version: 1,
      brand: BRAND,
      shopDomain: SHOP_DOMAIN,
      orderId: order.id,
      mode: "exclude",
      actor: { id: "72", name: "Admin", email: "admin@example.test" },
      reason: "Confirmed test order",
      savedAt: stamp,
    },
  };
  return order;
}

/** The pre-fix hash contract is frozen here to verify saved legacy decisions. */
function legacyReviewHash(order: OrderRow, c = category(order)) {
  const reporting = order.invoice_reporting as Record<string, unknown>;
  return createHash("sha256")
    .update(
      JSON.stringify({
        order: order.id,
        date: order.date,
        currency: order.currency,
        cancelled: order.cancelled_at ?? null,
        test: order.is_test === true,
        complete: financialHistory(order).complete,
        financial: invoiceFinancialHash(order),
        pricing: reporting.pricingDecision ?? null,
        merchandise: reporting.merchandiseResolution ?? null,
        ...(reporting.shippingDecision
          ? { shipping: reporting.shippingDecision }
          : {}),
        inclusion: reporting.salesInclusion ?? null,
        customer: c.customerId ?? null,
        name: c.customerName ?? null,
        company: c.company ?? null,
        shippingAddress: c.shippingAddress ?? null,
        billingAddress: c.billingAddress ?? null,
        customerTags: [...(c.customerTags ?? [])].sort(),
        orderTags: [...(c.orderTags ?? [])].sort(),
        productTitles: [...(c.productTitles ?? [])].sort(),
        channel: c.channel ?? null,
        method: c.method ?? null,
        reasons: [...(c.reasons ?? [])].sort(),
        binding: c.customerMapping ?? null,
        account: c.accountId ?? null,
        requireReview: c.requireReview === true,
      }),
    )
    .digest("hex");
}

test("new exclusion reviews survive recursive JSONB persistence and restore returns the flag to pending", () => {
  const order = excludedOrder();
  const c = category(order);
  const beforeHash = ongoingReviewHash(order, c);
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    ongoingReview: decision(order, c),
  };
  const persisted = structuredClone(order);
  persisted.invoice_reporting = jsonbRoundTrip(order.invoice_reporting);
  assert.notEqual(
    JSON.stringify(persisted.invoice_reporting),
    JSON.stringify(order.invoice_reporting),
  );
  assert.equal(ongoingReviewHash(persisted, c), beforeHash);
  assert.equal(ongoingReviewState(persisted, c).state, "reviewed");
  const reporting = persisted.invoice_reporting as Record<string, unknown>;
  delete reporting.salesInclusion;
  reporting.ongoingReview = { ...decision(persisted, c), mode: "reopen" };
  persisted.invoice_reporting = jsonbRoundTrip(reporting);
  assert.equal(ongoingReviewState(persisted, c).state, "pending");
  assert.equal(ongoingReviewState(persisted, c).stale, false);
});

test("legacy exclusion reviews survive JSONB persistence but meaningful inclusion and financial changes still reopen them", () => {
  const order = excludedOrder();
  const c = category(order);
  const legacyHash = legacyReviewHash(order, c);
  assert.notEqual(legacyHash, ongoingReviewHash(order, c));
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    ongoingReview: { ...decision(order, c), evidenceHash: legacyHash },
  };
  const persisted = structuredClone(order);
  persisted.invoice_reporting = jsonbRoundTrip(order.invoice_reporting);
  assert.equal(ongoingReviewState(persisted, c).state, "reviewed");
  for (const changed of ["reason", "mode", "financial"] as const) {
    const modified = structuredClone(persisted);
    const inclusion = (
      modified.invoice_reporting as { salesInclusion: Record<string, unknown> }
    ).salesInclusion;
    if (changed === "reason") inclusion.reason = "Different exclusion reason";
    if (changed === "mode") inclusion.mode = "include";
    if (changed === "financial")
      (
        modified.financial_history as { events: { total_amount: string }[] }
      ).events[0].total_amount = "300.00";
    assert.equal(ongoingReviewState(modified, c).state, "pending", changed);
    assert.equal(ongoingReviewState(modified, c).stale, true, changed);
  }
});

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

test("changing a shipping decision reopens an awareness review without changing its merchandise flag threshold", () => {
  const order = row("250.00");
  const classification = category(order);
  const originalReview = decision(order, classification);
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    ongoingReview: originalReview,
  };
  assert.equal(ongoingReviewState(order, classification).state, "reviewed");
  const adjusted = {
    ...order,
    invoice_reporting: {
      ...(order.invoice_reporting as object),
      shippingDecision: {
        amount: "15.00",
        reason: "Confirmed shipping charge",
      },
    },
  };
  const state = ongoingReviewState(adjusted, classification);
  assert.equal(state.state, "pending");
  assert.equal(state.stale, true);
  assert.equal(state.merchandiseValue, 250);
  assert.equal(ongoingReviewState(order, classification).state, "reviewed");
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

test("unmapped E-commerce category hints stay visible below $200 and acknowledgment never changes sales", () => {
  const order = row("25.00");
  const classification = {
    ...category(order),
    channel: "ecomm" as const,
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
    after.channels!.find((channel) => channel.channel === "ecomm")!.netSales,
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

test("flag explanations list actual tag sources and every matching review reason", () => {
  const order = row("250.00");
  const classification = {
    ...category(order),
    method: "suggestion",
    reviewNeeded: true,
    customerTags: ["Franchisee", "Subscription", "Franchisee"],
    orderTags: ["Wholesale", "ERI", "Gift"],
    reasons: [
      "business_tags",
      "address_match",
      "wholesale_product",
      "invoiced_product",
      "identity_pending",
      "business_tags",
    ],
  };
  const before = ongoingReviewHash(order, classification);
  const result = ongoingReviewState(order, classification);
  assert.deepEqual(result.reasonDetails, [
    { code: "business_tags", label: "Customer tag: Franchisee" },
    { code: "business_tags", label: "Order tag: Wholesale" },
    { code: "business_tags", label: "Order tag: ERI" },
    { code: "address_match", label: "Address matches a company" },
    { code: "wholesale_product", label: "Wholesale product needs a channel" },
    { code: "invoiced_product", label: "Invoiced product needs a channel" },
    { code: "identity_pending", label: "Customer details need syncing" },
    {
      code: "high_value_unmapped",
      label: "No customer mapping · products over $200",
    },
  ]);
  assert.equal(result.rule, "category_review");
  assert.equal(ongoingReviewHash(order, classification), before);
  assert.equal(classification.channel, "ecomm");
});

test("zero-value business orders show their tag and missing amount without an over-$200 explanation", () => {
  const order = row("0.00");
  const result = ongoingReviewState(order, {
    ...category(order),
    method: "suggestion",
    reviewNeeded: true,
    orderTags: ["Wholesale"],
    reasons: ["business_tags", "missing_invoice_amount"],
  });
  assert.equal(result.eligible, true);
  assert.deepEqual(result.reasonDetails, [
    { code: "business_tags", label: "Order tag: Wholesale" },
    { code: "missing_invoice_amount", label: "Invoice amount may be missing" },
  ]);
  assert.equal(result.merchandiseValue, 0);
});

test("reviewed mappings never get the unmapped high-value label and unfamiliar codes stay readable", () => {
  const order = row("250.00");
  const result = ongoingReviewState(order, {
    ...category(order),
    channel: "unclassified",
    method: "account",
    customerMapping: {
      accountId: "company-one",
      channel: null,
      requireReview: true,
    },
    accountId: "company-one",
    reviewNeeded: true,
    reasons: [
      "account_requires_review",
      "conflicting_evidence",
      "future_reason",
    ],
  });
  assert.deepEqual(result.reasonDetails, [
    { code: "account_requires_review", label: "Customer mapping needs review" },
    {
      code: "conflicting_evidence",
      label: "Customer and order details disagree",
    },
    { code: "future_reason", label: "Channel needs review" },
  ]);
  const exact = row("200.00");
  assert.deepEqual(
    ongoingReviewState(exact, category(exact)).reasonDetails,
    [],
  );
  assert.deepEqual(ongoingReviewState(order, category(order)).reasonDetails, [
    {
      code: "high_value_unmapped",
      label: "No customer mapping · products over $200",
    },
  ]);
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
