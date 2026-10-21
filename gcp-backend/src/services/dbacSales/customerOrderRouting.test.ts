import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCustomerOrderRouting,
  customerOrderRoutingToken,
  projectOrderRouting,
} from "./customerOrderRouting";
import { invoiceFinancialHash } from "./invoiceValues";
import type { Evidence, State } from "../shopifyChannels/classifier";
import type { OrderRow } from "./summary";
import type { FiscalPeriod } from "./fiscalPeriods";

const stamp = "2026-10-08T12:00:00Z";
export const routingCalendar: FiscalPeriod[] = [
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
function event(id: string, total: string, extra: Record<string, unknown> = {}) {
  return {
    sale_id: `gid://shopify/Sale/${id}`,
    agreement_id: `gid://shopify/SalesAgreement/${id}`,
    happened_at: "2026-09-10T12:00:00Z",
    agreement_reason: "ORDER",
    action_type: "ORDER",
    line_type: "PRODUCT",
    line_item_id: "10",
    quantity: 1,
    currency: "USD",
    total_amount: total,
    tax_amount: "0.00",
    discount_before_tax: "0.00",
    discount_after_tax: "0.00",
    ...extra,
  };
}
export function routingFixture() {
  const events = [event("1", "100.00")];
  const order = {
    id: "123",
    name: "#123",
    date: "2026-09-10",
    currency: "USD",
    is_test: false,
    payment_status: "paid",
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
      retainedEvidence: "Keep all unrelated decisions",
      ongoingReview: { reason: "Keep this too" },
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
    merchandiseValue: 100,
    netMerchandise: 100,
    identityUpdated: stamp,
    financialUpdated: stamp,
  };
  const state: State = {
    revision: 7,
    accounts: new Map([
      [
        "company-one",
        {
          id: "company-one",
          name: "Company One",
          channel: "wholesale",
          requireReview: false,
          revision: 1,
          source: "admin",
        },
      ],
    ]),
    bindings: new Map([
      [
        evidence.customerId!,
        {
          customerId: evidence.customerId!,
          accountId: "company-one",
          channel: null,
          requireReview: false,
          acceptedSignals: [],
          source: "admin",
        },
      ],
    ]),
    overrides: new Map(),
    resolutions: new Map(),
    addressAccounts: new Map(),
  };
  return { order, evidence, state };
}
function setEvents(order: OrderRow, events: ReturnType<typeof event>[]) {
  order.financial_history = {
    ...(order.financial_history as Record<string, unknown>),
    events,
    event_count: events.length,
    agreement_count: events.length,
  };
}

test("routing scenarios use the dashboard's channel pricing and signed returns in their actual fiscal periods", () => {
  const { order, evidence, state } = routingFixture();
  state.overrides.set(order.id, {
    orderId: order.id,
    accountId: null,
    channel: "fh_roasted",
  });
  setEvents(order, [
    event("1", "0.00", {
      discount_before_tax: "100.00",
      discount_after_tax: "100.00",
    }),
    event("2", "5.00", { line_type: "SHIPPING", line_item_id: null }),
    event("3", "0.00", {
      happened_at: "2026-10-06T12:00:00Z",
      agreement_reason: "REFUND",
      action_type: "RETURN",
      discount_before_tax: "-40.00",
      discount_after_tax: "-40.00",
    }),
    event("4", "-1.00", {
      happened_at: "2026-10-06T12:00:00Z",
      agreement_reason: "REFUND",
      action_type: "RETURN",
      line_type: "SHIPPING",
      line_item_id: null,
    }),
  ]);
  const result = buildCustomerOrderRouting(
    order,
    [],
    evidence,
    state,
    routingCalendar,
  );
  assert.equal(result.order.currentSales, 64);
  assert.equal(result.routing.mode, "channel");
  assert.equal(result.routing.channel, "fh_roasted");
  assert.equal(result.routing.inherited.accountName, "Company One");
  assert.equal(result.routing.inherited.customerMapping, true);
  const fh = result.routing.scenarios.fh_roasted,
    ecomm = result.routing.scenarios.ecomm;
  assert.equal(fh.sales, 64);
  assert.equal(ecomm.sales, 4);
  assert.deepEqual(
    ecomm.impacts.map((period) => [
      period.key,
      period.totalBefore,
      period.totalAfter,
    ]),
    [
      ["2026-P9", 105, 5],
      ["2026-P10", -41, -1],
    ],
  );
  assert.deepEqual(ecomm.impacts[0].channels, [
    { channel: "ecomm", before: 0, after: 5, beforeOrders: 0, afterOrders: 1 },
    {
      channel: "fh_roasted",
      before: 105,
      after: 0,
      beforeOrders: 1,
      afterOrders: 0,
    },
  ]);
  assert(
    ecomm.impacts[1].channels.every(
      (channel) => channel.beforeOrders === 0 && channel.afterOrders === 0,
    ),
  );
  assert(
    result.routing.scenarios.exclude.impacts.every(
      (period) => period.totalAfter === 0,
    ),
  );
});

test("saved pricing decisions and external invoice freight are preserved without counting external freight as captured shipping", () => {
  const { order, evidence, state } = routingFixture();
  setEvents(order, [
    event("1", "0.00", {
      discount_before_tax: "100.00",
      discount_after_tax: "100.00",
    }),
    event("2", "5.00", { line_type: "SHIPPING", line_item_id: null }),
  ]);
  order.invoice_reporting = {
    ...(order.invoice_reporting as Record<string, unknown>),
    pricingDecision: {
      version: 1,
      orderId: order.id,
      currency: "USD",
      mode: "keep_discount",
      financialHash: invoiceFinancialHash(order),
      source: "admin",
      actor: "72",
      savedAt: stamp,
    },
    version: 1,
    orderId: order.id,
    currency: "USD",
    freight: "99.00",
    freightDate: order.date,
    financialHash: invoiceFinancialHash(order),
    source: "workbook",
    sourceRow: 1,
  };
  const result = buildCustomerOrderRouting(
    order,
    [],
    evidence,
    state,
    routingCalendar,
  );
  assert.equal(result.routing.scenarios.fh_roasted.sales, 5);
  assert.equal(result.routing.scenarios.ecomm.sales, 5);
  const projected = projectOrderRouting(order, evidence, state, {
    mode: "channel",
    channel: "fh_roasted",
  });
  assert.deepEqual(
    (projected.order.invoice_reporting as Record<string, unknown>)
      .pricingDecision,
    (order.invoice_reporting as Record<string, unknown>).pricingDecision,
  );
  assert.equal(
    (projected.order.invoice_reporting as Record<string, unknown>).freight,
    "99.00",
  );
});

test("follow customer restores historical exclusions while explicit channel includes the order without deleting workbook evidence", () => {
  const { order, evidence, state } = routingFixture();
  const workbookExclusion = {
    version: 1,
    orderId: order.id,
    customerId: evidence.customerId,
    channel: "wholesale",
    scope: "invoice_values",
    reason: "absent_from_reviewed_workbook",
    coverageStart: "2024-12-29",
    cutoff: "2026-10-02",
    reportingDate: order.date,
    source: `workbook:${"a".repeat(64)}`,
  };
  order.invoice_reporting = {
    ...(order.invoice_reporting as Record<string, unknown>),
    workbookExclusion,
  };
  state.overrides.set(order.id, {
    orderId: order.id,
    accountId: null,
    channel: "ecomm",
  });
  const included = projectOrderRouting(order, evidence, state, {
    mode: "channel",
    channel: "ecomm",
  });
  const result = buildCustomerOrderRouting(
    included.order,
    [],
    evidence,
    state,
    routingCalendar,
  );
  assert.equal(result.order.currentSales, 100);
  assert.equal(result.routing.scenarios.customer.channel, "wholesale");
  assert.equal(result.routing.scenarios.customer.included, false);
  assert.equal(result.routing.scenarios.customer.sales, 0);
  assert.equal(result.routing.scenarios.wholesale.included, true);
  assert.equal(result.routing.scenarios.wholesale.sales, 100);
  const restored = projectOrderRouting(included.order, evidence, state, {
    mode: "customer",
  });
  assert.equal(restored.override, null);
  assert.equal(
    (restored.order.invoice_reporting as Record<string, unknown>)
      .salesInclusion,
    undefined,
  );
  assert.deepEqual(
    (restored.order.invoice_reporting as Record<string, unknown>)
      .workbookExclusion,
    workbookExclusion,
  );
  assert.equal(state.overrides.get(order.id)?.channel, "ecomm");
  assert.equal(
    state.bindings.get(evidence.customerId!)?.accountId,
    "company-one",
  );
});

test("exclude retains the prior override, unknown included amounts stay null, and excluded amounts are known zero", () => {
  const { order, evidence, state } = routingFixture();
  state.overrides.set(order.id, {
    orderId: order.id,
    accountId: "company-one",
    channel: "cpg",
  });
  order.financial_history_version = null;
  const excluded = projectOrderRouting(order, evidence, state, {
    mode: "exclude",
  });
  const result = buildCustomerOrderRouting(
    excluded.order,
    [],
    evidence,
    state,
    routingCalendar,
  );
  assert.equal(result.routing.mode, "exclude");
  assert.equal(result.routing.channel, "cpg");
  assert.deepEqual(excluded.override, state.overrides.get(order.id));
  assert.equal(result.order.currentSales, 0);
  assert.equal(result.routing.scenarios.exclude.sales, 0);
  assert.equal(result.routing.scenarios.ecomm.sales, null);
  assert.equal(result.routing.scenarios.ecomm.impacts[0].totalAfter, null);
  assert.deepEqual(
    (excluded.order.invoice_reporting as Record<string, unknown>).ongoingReview,
    (order.invoice_reporting as Record<string, unknown>).ongoingReview,
  );
});

test("routing token changes for inherited mappings even when the current override hides them", () => {
  const { order, evidence, state } = routingFixture();
  state.overrides.set(order.id, {
    orderId: order.id,
    accountId: null,
    channel: "ecomm",
  });
  const before = customerOrderRoutingToken(
    order,
    evidence,
    state,
    routingCalendar,
  );
  state.accounts.set("company-one", {
    ...state.accounts.get("company-one")!,
    channel: "cpg",
  });
  assert.notEqual(
    customerOrderRoutingToken(order, evidence, state, routingCalendar),
    before,
  );
  const changed = customerOrderRoutingToken(
    order,
    evidence,
    state,
    routingCalendar,
  );
  order.invoice_reporting = {
    ...(order.invoice_reporting as Record<string, unknown>),
    pricingDecision: { mode: "keep_discount" },
  };
  assert.notEqual(
    customerOrderRoutingToken(order, evidence, state, routingCalendar),
    changed,
  );
});
