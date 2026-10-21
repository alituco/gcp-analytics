import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOrderShipping,
  buildOrderShippingPreview,
  projectShippingOrder,
} from "./orderShipping";
import { initialShippingEvidence, shippingOverride } from "./shippingDecision";
import {
  financialHistory,
  summarizeFinancialHistory,
  summarizeFinancialOrders,
} from "./financialHistory";
import { parseFilters } from "./filters";
import { workbookReviewHash } from "./workbookExclusions";
import {
  classify,
  type Evidence,
  type State,
} from "../shopifyChannels/classifier";
import type { OrderRow, Snapshot } from "./summary";
import type { FiscalPeriod } from "./fiscalPeriods";

const stamp = "2026-10-08T12:00:00Z";
const actor = { id: "72", name: "Review Admin", email: "review@example.test" };
const calendar: FiscalPeriod[] = [
  {
    key: "2026-P9",
    year: 2026,
    number: 9,
    start: "2026-09-07",
    end: "2026-10-04",
  },
  {
    key: "2026-P10",
    year: 2026,
    number: 10,
    start: "2026-10-05",
    end: "2026-11-08",
  },
];
function fixture() {
  const event = (
    id: string,
    total: string,
    extra: Record<string, unknown> = {},
  ) => ({
    sale_id: `gid://shopify/Sale/${id}`,
    agreement_id: `gid://shopify/SalesAgreement/${id}`,
    happened_at: "2026-09-10T12:00:00Z",
    agreement_reason: "ORDER",
    action_type: "ORDER",
    line_type: "SHIPPING",
    line_item_id: null,
    quantity: null,
    currency: "USD",
    total_amount: total,
    tax_amount: "0.00",
    discount_before_tax: "0.00",
    discount_after_tax: "0.00",
    ...extra,
  });
  const events = [
    event("1", "88.00", {
      line_type: "PRODUCT",
      line_item_id: "10",
      quantity: 1,
      tax_amount: "8.00",
    }),
    event("2", "6.00", { tax_amount: "1.00" }),
    event("3", "5.00"),
    event("4", "-4.00", {
      happened_at: "2026-10-06T12:00:00Z",
      agreement_reason: "REFUND",
      action_type: "RETURN",
    }),
  ];
  const order = {
    id: "123",
    name: "#123",
    date: "2026-09-10",
    currency: "USD",
    is_test: false,
    payment_status: "partially_refunded",
    fulfillment_status: "fulfilled",
    cancelled_at: null,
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
    invoice_reporting: {
      retainedEvidence: "Keep this",
      pricingDecision: { preserved: true },
    },
  } as OrderRow;
  const evidence: Evidence = {
    orderId: order.id,
    orderNumber: "#123",
    date: order.date,
    customerId: "gid://shopify/Customer/17",
    customerName: "Buyer",
    company: null,
    identityPresent: true,
    shipping: null,
    billing: null,
    customerTags: [],
    orderTags: [],
    productTitles: ["Coffee"],
    merchandiseValue: 80,
    netMerchandise: 80,
    identityUpdated: stamp,
    financialUpdated: stamp,
  };
  const state: State = {
    revision: 7,
    accounts: new Map(),
    bindings: new Map(),
    overrides: new Map(),
    resolutions: new Map(),
    addressAccounts: new Map(),
  };
  return { order, events, classification: classify(evidence, state) };
}
const manual = {
  mode: "manual" as const,
  amount: "15.00",
  reason: "Confirmed invoice shipping",
  source: "Invoice 42",
};
function snapshot(
  order: OrderRow,
  classification: ReturnType<typeof classify>,
): Snapshot {
  return {
    orders: [order],
    items: [],
    firstOrderDate: "2026-09-10",
    lastOrderDate: "2026-10-06",
    fiscalPeriods: calendar,
    updatedAt: null,
    sourceFiltering: false,
    metadataVersioned: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: new Map([[order.id, classification]]),
  };
}

test("absolute before-tax shipping replaces multiple initial rows once and preserves refunds, product, tax and raw evidence", () => {
  const { order, classification } = fixture();
  const raw = structuredClone(order.financial_history);
  const projected = projectShippingOrder(order, manual, actor, stamp);
  const result = buildOrderShippingPreview(
    order,
    [],
    classification,
    calendar,
    manual,
  );
  assert.equal(result.shipping.before.originalInitial, 10);
  assert.equal(result.shipping.after.initialAmount, 15);
  assert.equal(result.shipping.after.laterChanges, -4);
  assert.equal(result.shipping.after.reportedNet, 11);
  assert.equal(result.sales.before, 86);
  assert.equal(result.sales.after, 91);
  assert.deepEqual(
    result.impacts.map((period) => [
      period.beforeShipping,
      period.afterShipping,
      period.beforeSales,
      period.afterSales,
    ]),
    [
      [10, 15, 90, 95],
      [-4, -4, -4, -4],
    ],
  );
  const filters = parseFilters({
    start: "2026-09-07",
    end: "2026-11-08",
    workbookHistory: "true",
  });
  const before = summarizeFinancialHistory(
    snapshot(order, classification),
    filters,
  ).current;
  const after = summarizeFinancialHistory(
    snapshot(projected, classification),
    filters,
  ).current;
  for (const key of [
    "netSales",
    "grossSales",
    "discounts",
    "refunds",
    "tax",
    "orders",
  ] as const)
    assert.equal(after[key], before[key]);
  assert.equal(after.totalSales!, before.totalSales! + 5);
  assert.equal(after.shipping, 11);
  assert.deepEqual(projected.financial_history, raw);
  assert.deepEqual(order.financial_history, raw);
  assert.deepEqual(
    (projected.invoice_reporting as Record<string, unknown>).pricingDecision,
    (order.invoice_reporting as Record<string, unknown>).pricingDecision,
  );
  const listed = summarizeFinancialOrders(
    snapshot(projected, classification),
    filters,
    1,
    20,
  ).orders[0];
  assert.equal(listed.shipping, 11);
});

test("new shipping refunds keep the approved initial amount; changed initial evidence or currency makes it stale", () => {
  const { order, classification } = fixture();
  const projected = projectShippingOrder(order, manual, actor, stamp);
  const before = initialShippingEvidence(
    projected,
    financialHistory(projected).events,
  ).initialEvidenceHash;
  const history = projected.financial_history as {
    events: Record<string, unknown>[];
    event_count: number;
    agreement_count: number;
  };
  history.events.push({
    ...history.events[3],
    sale_id: "gid://shopify/Sale/5",
    agreement_id: "gid://shopify/SalesAgreement/5",
    happened_at: "2026-10-07T12:00:00Z",
    total_amount: "-2.00",
  });
  history.event_count++;
  history.agreement_count++;
  const extended = shippingOverride(
    projected,
    financialHistory(projected).events,
  );
  assert.equal(
    initialShippingEvidence(projected, financialHistory(projected).events)
      .initialEvidenceHash,
    before,
  );
  assert.equal(extended.initialAmount, 1500);
  assert.equal(extended.reportedNet, 900);
  assert.equal(extended.stale, false);
  assert.equal(
    buildOrderShipping(projected, [], classification, calendar).shipping
      .reportedNet,
    9,
  );
  history.events[1].total_amount = "7.00";
  assert.equal(
    shippingOverride(projected, financialHistory(projected).events).stale,
    true,
  );
  assert.equal(
    shippingOverride(
      { ...projected, currency: "CAD" },
      financialHistory(projected).events,
    ).stale,
    true,
  );
});

test("orders without initial shipping can add it on their initial sale date, set zero, and restore exact Shopify defaults", () => {
  const { order, classification, events } = fixture();
  order.financial_history = {
    ...(order.financial_history as object),
    events: [events[0]],
    event_count: 1,
    agreement_count: 1,
  };
  const added = projectShippingOrder(order, manual, actor, stamp);
  const result = buildOrderShipping(added, [], classification, calendar);
  assert.equal(result.shipping.originalInitial, 0);
  assert.equal(result.shipping.initialDate, order.date);
  assert.equal(result.shipping.reportedNet, 15);
  assert.equal(result.sales, 95);
  const zero = projectShippingOrder(
    added,
    { ...manual, amount: "0.00" },
    actor,
    stamp,
  );
  assert.equal(
    buildOrderShipping(zero, [], classification, calendar).shipping.reportedNet,
    0,
  );
  const restored = projectShippingOrder(
    added,
    { mode: "default", reason: "Use Shopify shipping", source: null },
    actor,
    stamp,
  );
  assert.deepEqual(restored, order);
});

test("excluded orders remain excluded and every counted amount stays zero despite changing their saved shipping", () => {
  const { order, classification } = fixture();
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    salesInclusion: {
      version: 1,
      brand: "dunn_brothers",
      shopDomain: "dunn-brothers-coffee.myshopify.com",
      orderId: order.id,
      mode: "exclude",
      reason: "Keep excluded",
      actor,
      savedAt: stamp,
    },
  };
  const result = buildOrderShippingPreview(
    order,
    [],
    classification,
    calendar,
    manual,
  );
  assert.equal(result.included, false);
  assert.equal(result.shipping.after.reportedNet, 11);
  assert.equal(result.shipping.after.countedNet, 0);
  assert.deepEqual(result.sales, { before: 0, after: 0 });
  assert(
    result.impacts.every(
      (period) =>
        period.afterSales === 0 &&
        period.beforeSales === 0 &&
        period.afterShipping === 0,
    ),
  );
});

test("invoice date reporting moves the initial charge together with the original agreement and leaves refunds dated", () => {
  const { order, classification } = fixture();
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    dateEvidence: {
      version: 1,
      orderId: order.id,
      date: "2026-10-07",
      basis: "invoice",
      source: "workbook:test",
      sourceRow: 2,
    },
  };
  const projected = projectShippingOrder(order, manual, actor, stamp);
  const september = summarizeFinancialHistory(
    snapshot(projected, classification),
    parseFilters({
      start: "2026-09-07",
      end: "2026-10-04",
      dateBasis: "invoice",
      workbookHistory: "true",
    }),
  ).current;
  const october = summarizeFinancialHistory(
    snapshot(projected, classification),
    parseFilters({
      start: "2026-10-05",
      end: "2026-11-08",
      dateBasis: "invoice",
      workbookHistory: "true",
    }),
  ).current;
  assert.equal(september.shipping, 0);
  assert.equal(october.shipping, 11);
});

test("FH freight uses the explicit charge without adding an external freight record a second time", () => {
  const { order, classification } = fixture();
  const fh = { ...classification, channel: "fh_roasted" as const };
  const projected = projectShippingOrder(order, manual, actor, stamp);
  const filters = parseFilters({
    start: "2026-09-07",
    end: "2026-11-08",
    invoiceValues: "true",
    workbookHistory: "true",
  });
  const result = summarizeFinancialHistory(
    snapshot(projected, fh),
    filters,
  ).current;
  assert.equal(result.shipping, 11);
  assert.equal(result.invoiceFreight, 11);
  assert.equal(result.missingFreightOrders, 0);
});

test("shipping corrections and default restoration preserve historical include reviews, while real ledger changes still stale them", () => {
  const { order, classification } = fixture();
  order.invoice_reporting = {
    ...(order.invoice_reporting as object),
    workbookExclusion: {
      version: 1,
      orderId: order.id,
      customerId: classification.customerId,
      channel: "wholesale",
      scope: "invoice_values",
      reason: "absent_from_reviewed_workbook",
      coverageStart: "2024-12-29",
      cutoff: "2026-10-02",
      reportingDate: order.date,
      source: `workbook:${"a".repeat(64)}`,
    },
  };
  const reporting = order.invoice_reporting as Record<string, unknown>;
  reporting.workbookReview = {
    version: 1,
    orderId: order.id,
    mode: "include",
    reason: "Confirmed actual business order",
    actor,
    savedAt: stamp,
    evidenceHash: workbookReviewHash(order, classification),
  };
  assert.equal(
    buildOrderShipping(order, [], classification, calendar).included,
    true,
  );
  const changed = projectShippingOrder(order, manual, actor, stamp);
  assert.equal(
    buildOrderShipping(changed, [], classification, calendar).included,
    true,
  );
  const restored = projectShippingOrder(
    changed,
    { mode: "default", reason: "Use Shopify shipping", source: null },
    actor,
    stamp,
  );
  assert.equal(
    buildOrderShipping(restored, [], classification, calendar).included,
    true,
  );
  assert.deepEqual(restored, order);
  (
    changed.financial_history as { events: { total_amount: string }[] }
  ).events[0].total_amount = "89.00";
  assert.equal(
    buildOrderShipping(changed, [], classification, calendar).included,
    false,
  );
});
