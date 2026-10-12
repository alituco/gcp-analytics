import test from "node:test";
import assert from "node:assert/strict";
import {
  summarize,
  summarizeOrders,
  type OrderRow,
  type Snapshot,
} from "./summary";
import { summarizeChannels } from "./channelReporting";
import { parseFilters } from "./filters";
import { salesInclusionState, salesInclusionToken } from "./salesInclusion";
import { buildCustomerOrderReview } from "./customerOrderReview";
import { buildWorkbookReview } from "./workbookReview";
import { workbookReviewState, workbookReviewHash } from "./workbookExclusions";
const stamp = "2026-10-02T00:00:00Z";
const actor = { id: "72", name: "Admin", email: "admin@example.com" };

test("order inclusion tokens ignore awareness dismissal but remain bound to inclusion changes", () => {
  const row = { ...order(), invoice_reporting: null };
  const dismissed = {
    ...row,
    invoice_reporting: { ongoingReview: { mode: "keep_ecommerce" } },
  };
  assert.equal(
    salesInclusionToken(dismissed, classification),
    salesInclusionToken(row, classification),
  );
  assert.notEqual(
    salesInclusionToken(decide(dismissed, "exclude"), classification),
    salesInclusionToken(row, classification),
  );
  assert.deepEqual(
    salesInclusionState(dismissed, classification),
    salesInclusionState(row, classification),
  );
});
const classification = {
  channel: "wholesale" as const,
  customerId: "gid://shopify/Customer/1",
  customerName: "Customer",
};
const filters = parseFilters({
  start: "2026-09-01",
  end: "2026-09-30",
  workbookHistory: "true",
});
const calendar = [
  {
    key: "2026-P9",
    year: 2026,
    number: 9,
    start: "2026-09-01",
    end: "2026-09-30",
  },
];
function decide(row: OrderRow, mode: "include" | "exclude") {
  return {
    ...row,
    invoice_reporting: {
      ...((row.invoice_reporting as object) ?? {}),
      salesInclusion: {
        version: 1,
        brand: "dunn_brothers",
        shopDomain: "dunn-brothers-coffee.myshopify.com",
        orderId: row.id,
        mode,
        reason: "Confirmed by admin",
        actor,
        savedAt: stamp,
      },
    },
  };
}
function snapshot(orders: OrderRow[]): Snapshot {
  return {
    orders,
    items: [],
    firstOrderDate: "2024-01-01",
    lastOrderDate: "2026-10-02",
    updatedAt: stamp,
    sourceFiltering: false,
    metadataVersioned: false,
    financialAccounting: true,
    invoiceReportingAvailable: true,
    invoiceChannels: new Map(orders.map((row) => [row.id, classification])),
  };
}
function flag(row: OrderRow) {
  return {
    ...row,
    invoice_reporting: {
      workbookExclusion: {
        version: 1,
        orderId: row.id,
        customerId: classification.customerId,
        channel: classification.channel,
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: "2024-12-29",
        cutoff: "2026-10-02",
        reportingDate: row.date,
        source: `workbook:${"a".repeat(64)}`,
      },
    },
  };
}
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

test("durable order exclusions change every reporting surface without changing category or financial facts", () => {
  const row = order([
    event("1", "2026-09-10", "100.00", "0.00"),
    event("2", "2026-09-10", "5.00", "0.00", { line_type: "SHIPPING" }),
  ]);
  const included = summarize(snapshot([row]), filters);
  assert.equal(included.current.orders, 1);
  assert.equal(included.current.netSales, 100);
  assert.equal(included.current.shipping, 5);
  for (const mode of ["exclude", "include"] as const) {
    const selected = decide(row, mode),
      s = snapshot([selected]),
      counted = mode === "include";
    const result = summarizeChannels(s, filters, s.invoiceChannels as never);
    assert.equal(result.current.orders, counted ? 1 : 0);
    assert.equal(result.current.netSales, counted ? 100 : 0);
    assert.equal(result.current.shipping, counted ? 5 : 0);
    assert.equal(result.current.aov, counted ? 100 : null);
    assert.equal(
      result.series.reduce((n, p) => n + (p.netSales ?? 0), 0),
      counted ? 100 : 0,
    );
    assert.equal(
      result.items.reduce((n, p) => n + (p.netSales ?? 0), 0),
      counted ? 100 : 0,
    );
    assert.equal(
      result.channels!.reduce((n, p) => n + (p.netSales ?? 0), 0),
      counted ? 100 : 0,
    );
    assert.equal(summarizeOrders(s, filters, 1, 20).total, counted ? 1 : 0);
    assert.deepEqual(selected.financial_history, row.financial_history);
  }
  const legacy = {
    ...snapshot([decide(row, "exclude")]),
    financialAccounting: false,
  };
  assert.equal(summarize(legacy, filters).current.orders, 0);
});

test("manual exclusions survive relinks and new financial captures; save tokens still change", () => {
  const row = decide(order(), "exclude"),
    changed = {
      ...row,
      updated_at: "2026-10-03T00:00:00Z",
      cancelled_at: "2026-10-03T00:00:00Z",
    };
  const remap = {
    ...classification,
    channel: "cpg" as const,
    customerId: "gid://shopify/Customer/2",
  };
  assert.equal(salesInclusionState(changed, remap).state, "excluded");
  assert.notEqual(
    salesInclusionToken(row, classification),
    salesInclusionToken(changed, remap),
  );
  assert.equal(summarize(snapshot([changed]), filters).current.netSales, 0);
  assert.equal(
    salesInclusionState({ ...changed, invoice_reporting: {} }, remap).state,
    "included",
  );
});

test("historical overrides resolve flag counts and reset preserves preexisting reviewed default", () => {
  const row = flag(order());
  assert.equal(salesInclusionState(row, classification).state, "excluded");
  assert.equal(summarize(snapshot([row]), filters).current.orders, 0);
  const enabled = decide(row, "include");
  assert.equal(summarize(snapshot([enabled]), filters).current.orders, 1);
  assert.equal(
    salesInclusionState(enabled, classification).defaultMode,
    "exclude",
  );
  assert.equal(workbookReviewState(enabled, classification).state, "included");
  assert.equal(
    workbookReviewState(enabled, classification).activeManualOverride,
    true,
  );
  const oldView = buildWorkbookReview(enabled, [], classification, calendar);
  assert.equal(oldView.order.currentSales, 80);
  assert.equal(oldView.canInclude, false);
  const previous = {
    ...row,
    invoice_reporting: {
      ...row.invoice_reporting,
      workbookReview: {
        version: 1,
        orderId: row.id,
        mode: "include",
        reason: "Reviewed original",
        actor,
        savedAt: stamp,
        evidenceHash: workbookReviewHash(row, classification),
      },
    },
  };
  const manual = decide(previous, "exclude");
  assert.equal(
    salesInclusionState(manual, classification).defaultMode,
    "include",
  );
  assert.equal(workbookReviewState(manual, classification).state, "excluded");
  const restored = {
    ...manual,
    invoice_reporting: {
      ...manual.invoice_reporting,
      salesInclusion: undefined,
    },
  };
  assert.equal(salesInclusionState(restored, classification).state, "included");
  assert.equal(
    salesInclusionState(restored, classification).effectiveDecision?.actor.id,
    "72",
  );
});

test("zero-dollar and fully reversed orders change counts and AOV when excluded", () => {
  const cancelled = {
    ...order([
      event("1", "2026-09-10", "100.00", "0.00"),
      event("2", "2026-09-11", "-100.00", "0.00", {
        agreement_reason: "REFUND",
        action_type: "RETURN",
      }),
    ]),
    cancelled_at: "2026-09-11T12:00:00Z",
  };
  const detail = buildCustomerOrderReview(
    cancelled,
    [],
    classification,
    calendar,
  );
  assert.equal(detail.order.recordedSales, 0);
  assert.equal(detail.impacts[0].orders, 1);
  assert.equal(detail.impacts[0].initialMerchandise, 100);
  assert.equal(detail.impacts[0].reversals, 100);
  assert.equal(
    summarize(snapshot([decide(cancelled, "exclude")]), filters).current.orders,
    0,
  );
  const legacyCancelled = {
    ...cancelled,
    subtotal: "0.00",
    total: "0.00",
    discounts: "0.00",
    original_subtotal: "100.00",
    original_discounts: "0.00",
    refunds: "100.00",
    shipping: "0.00",
    tax: "0.00",
    taxes_included: false,
  };
  assert.equal(
    summarize(
      { ...snapshot([legacyCancelled]), financialAccounting: false },
      filters,
    ).current.orders,
    0,
  );
  assert.equal(
    summarize(
      {
        ...snapshot([decide(legacyCancelled, "include")]),
        financialAccounting: false,
      },
      filters,
    ).current.orders,
    1,
  );
  const zero = order([event("1", "2026-09-10", "0.00", "0.00")]);
  assert.equal(
    buildCustomerOrderReview(zero, [], classification, calendar).impacts[0]
      .orders,
    1,
  );
});

test("later returns stay in their own period and test/incomplete orders never manufacture money", () => {
  const row = {
    ...order([
      event("1", "2026-08-10", "100.00", "0.00"),
      event("2", "2026-09-10", "-50.00", "0.00", {
        agreement_reason: "REFUND",
        action_type: "RETURN",
      }),
    ]),
    date: "2026-08-10",
  };
  assert.equal(summarize(snapshot([row]), filters).current.netSales, -50);
  const detail = buildCustomerOrderReview(
    decide(row, "exclude"),
    [],
    classification,
    calendar,
  );
  assert.equal(detail.impacts[0].current, 0);
  assert.equal(detail.impacts[0].include, -50);
  assert.equal(detail.impacts[0].orders, 0);
  const broken = { ...order(), financial_captured_at: "2026-10-03T00:00:00Z" };
  assert.equal(
    buildCustomerOrderReview(broken, [], classification, calendar).canInclude,
    false,
  );
  assert.equal(
    summarize(snapshot([decide(broken, "include")]), filters).current.netSales,
    null,
  );
  assert.equal(
    summarize(
      snapshot([decide({ ...order(), is_test: true }, "include")]),
      filters,
    ).current.orders,
    0,
  );
});
