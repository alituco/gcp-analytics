import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  assertDistinctEndpoints,
  assertExpectedPlan,
  digest,
  endpointFromEnv,
  migrationBody,
  proposedState,
  validatePromotion,
  type Snapshot,
} from "./promote_shopify_channel_state";
import { SHOP_DOMAIN } from "../services/dbacSales/filters";
import { financialHistory } from "../services/dbacSales/financialHistory";
import { invoiceFinancialHash } from "../services/dbacSales/invoiceValues";
import { workbookReviewHash } from "../services/dbacSales/workbookExclusions";
import { classify } from "../services/shopifyChannels/classifier";
import type { OrderRow } from "../services/dbacSales/summary";
const stamp = "2026-10-02T00:00:00Z",
  customer = "gid://shopify/Customer/10";
function fixture(): { source: Snapshot; target: Snapshot } {
  const order: OrderRow = {
    id: "1",
    name: "#1",
    date: "2026-09-02",
    currency: "USD",
    payment_status: "PAID",
    fulfillment_status: "FULFILLED",
    is_test: false,
    cancelled_at: null,
    taxes_included: false,
    subtotal: "10.00",
    total: "10.00",
    discounts: "0.00",
    original_subtotal: "10.00",
    original_discounts: "0.00",
    refunds: "0.00",
    shipping: "0.00",
    tax: "0.00",
    source_name: "web",
    sales_channel: null,
    tags: [],
    snapshot_id: "s1",
    source_snapshot_id: "s1",
    updated_at: stamp,
    financial_history_version: 1,
    financial_order_updated_at: stamp,
    financial_captured_at: stamp,
    financial_first_event_date: "2026-09-02",
    financial_last_event_date: "2026-09-02",
    financial_history: {
      version: 1,
      complete: true,
      order_id: "1",
      order_updated_at: stamp,
      captured_at: stamp,
      event_count: 1,
      agreement_count: 1,
      events: [
        {
          sale_id: "gid://shopify/ProductSale/1",
          agreement_id: "gid://shopify/OrderAgreement/1",
          happened_at: "2026-09-02T12:00:00Z",
          agreement_reason: "ORDER",
          action_type: "ORDER",
          line_type: "PRODUCT",
          line_item_id: "10",
          quantity: 1,
          currency: "USD",
          total_amount: "10.00",
          tax_amount: "0.00",
          discount_before_tax: "0.00",
          discount_after_tax: "0.00",
        },
      ],
    },
  };
  order.invoice_reporting = {
    version: 1,
    orderId: "1",
    currency: "USD",
    freight: "2.00",
    freightDate: "2026-09-02",
    financialHash: invoiceFinancialHash(order),
    source: "workbook:test",
    sourceRow: 2,
  };
  const source: Snapshot = {
    schema: {
      appSchema: true,
      invoiceReporting: true,
      tables: [
        "accounts",
        "customer_links",
        "order_overrides",
        "review_resolutions",
        "revisions",
        "audit",
      ],
      missingRequired: [],
    },
    tableCounts: {
      accounts: 1,
      customer_links: 1,
      order_overrides: 0,
      review_resolutions: 0,
      revisions: 1,
      audit: 1,
    },
    nonemptyReporting: 1,
    tables: {
      accounts: [
        {
          shop_domain: SHOP_DOMAIN,
          id: "account",
          name: "Example",
          channel: "fh_roasted",
          require_review: false,
          revision: 1,
          source: "admin",
          updated_at: stamp,
        },
      ],
      customer_links: [
        {
          shop_domain: SHOP_DOMAIN,
          customer_id: customer,
          account_id: "account",
          channel: null,
          require_review: false,
          accepted_signals: [],
          source: "admin",
          updated_at: stamp,
        },
      ],
      order_overrides: [],
      review_resolutions: [],
      revisions: [{ shop_domain: SHOP_DOMAIN, revision: 1 }],
      audit: [
        {
          id: "73",
          shop_domain: SHOP_DOMAIN,
          revision: 1,
          actor: "1",
          action: "assign",
          reason: "Approved",
          before_value: null,
          after_value: { count: 1 },
          created_at: stamp,
        },
      ],
    },
    orders: [order],
    customers: [customer],
    addresses: [],
    evidence: [
      {
        orderId: "1",
        orderNumber: "#1",
        date: "2026-09-02",
        customerId: customer,
        identityPresent: true,
        customerName: "Example",
        company: null,
        shipping: null,
        billing: null,
        customerTags: [],
        orderTags: [],
        productTitles: ["Coffee"],
        merchandiseValue: 10,
        netMerchandise: 10,
        identityUpdated: stamp,
        financialUpdated: stamp,
      },
    ],
  };
  const target = structuredClone(source);
  target.schema = {
    appSchema: false,
    invoiceReporting: false,
    tables: [],
    missingRequired: [],
  };
  target.tables = {
    accounts: [],
    customer_links: [],
    order_overrides: [],
    review_resolutions: [],
    revisions: [],
    audit: [],
  };
  target.tableCounts = {};
  target.nonemptyReporting = 0;
  target.orders[0].invoice_reporting = null;
  assert.equal(financialHistory(order).complete, true);
  return { source, target };
}
const codes = (s: Snapshot, t: Snapshot) =>
  validatePromotion(s, t).blockers.map((i) => i.code);
test("explicit env parsing isolates connections without mutating process.env", () => {
  const before = { ...process.env };
  const credential = `${randomBytes(16).toString("hex")}@test`;
  const targetUrl = new URL("postgresql://prod.test/app?sslmode=require");
  targetUrl.username = "prod";
  targetUrl.password = credential;
  const s = endpointFromEnv(
    `PGHOST=dev.test\nPGDATABASE=app\nPGUSER=dev\nPGPASSWORD=${credential}`,
    "source",
  );
  const t = endpointFromEnv(
    `DATABASE_URL=${targetUrl.toString()}\nPGHOST=ignored`,
    "target",
  );
  assert.equal(s.config.host, "dev.test");
  assert.equal(t.config.password, credential);
  assert.equal(t.config.host, "prod.test");
  assert.notEqual(s.identity, t.identity);
  assert.equal(digest({ ...process.env }), digest(before));
  assert.throws(
    () => endpointFromEnv("PGHOST=dev", "source"),
    /Missing source/,
  );
  assert.throws(
    () => endpointFromEnv("DATABASE_URL=postgresql://user@host/db", "target"),
    /explicitly/,
  );
});
test("same hosts and Neon pooler aliases are refused", () => {
  assert.throws(
    () =>
      assertDistinctEndpoints({ host: "SAME.test." }, { host: "same.test" }),
    /distinct/,
  );
  assert.throws(
    () =>
      assertDistinctEndpoints(
        { host: "ep-example-pooler.neon.tech" },
        { host: "ep-example.neon.tech" },
      ),
    /distinct/,
  );
  assert.doesNotThrow(() =>
    assertDistinctEndpoints({ host: "dev.test" }, { host: "prod.test" }),
  );
});
test("matching evidence and empty initial target produce a clean plan without mutation", () => {
  const { source, target } = fixture();
  assert.deepEqual(validatePromotion(source, target), {
    blockers: [],
    harmlessChangedOrders: [],
  });
  assert.equal(target.orders[0].invoice_reporting, null);
});
test("any mapping rows, including another shop audit or zero revision, refuse initial copy", () => {
  for (const table of ["accounts", "audit", "revisions", "unexpected_table"]) {
    const { source, target } = fixture();
    target.tableCounts[table] = 1;
    assert(codes(source, target).includes("target_mapping_not_empty"));
  }
  const { source, target } = fixture();
  target.nonemptyReporting = 1;
  assert(codes(source, target).includes("target_reporting_not_empty"));
});
test("missing schema, orders, customers, identity and conflicting currency block", () => {
  for (const [change, expected] of [
    [
      (t: Snapshot) => {
        t.schema.missingRequired = ["shopify_identity.customers.payload"];
      },
      "target_required_schema_missing",
    ],
    [
      (t: Snapshot) => {
        t.orders = [];
      },
      "target_order_missing",
    ],
    [
      (t: Snapshot) => {
        t.customers = [];
      },
      "mapped_customer_missing",
    ],
    [
      (t: Snapshot) => {
        t.evidence[0].identityPresent = false;
      },
      "order_identity_missing",
    ],
    [
      (t: Snapshot) => {
        t.evidence[0].customerId = "gid://shopify/Customer/11";
      },
      "order_customer_conflict",
    ],
    [
      (t: Snapshot) => {
        t.orders[0].currency = "CAD";
      },
      "order_currency_conflict",
    ],
  ] as const) {
    const { source, target } = fixture();
    change(target);
    assert(codes(source, target).includes(expected), expected);
  }
});
test("newer financial content blocks even when source freight is valid", () => {
  const { source, target } = fixture();
  (
    target.orders[0].financial_history as { events: Record<string, unknown>[] }
  ).events[0].total_amount = "12.00";
  assert(codes(source, target).includes("financial_content_conflict"));
  assert.equal(
    validatePromotion(source, target).harmlessChangedOrders.length,
    0,
  );
});
test("consistent parent refresh preserves the invoice hash", () => {
  const { source, target } = fixture();
  const o = target.orders[0],
    next = "2026-10-03T00:00:00Z";
  o.updated_at = next;
  o.financial_order_updated_at = next;
  (o.financial_history as Record<string, unknown>).order_updated_at = next;
  target.evidence[0].financialUpdated = next;
  target.evidence[0].identityUpdated = next;
  assert.deepEqual(validatePromotion(source, target), {
    blockers: [],
    harmlessChangedOrders: ["1"],
  });
});
test("unchanged events with incomplete target capture block", () => {
  const { source, target } = fixture();
  target.orders[0].financial_order_updated_at = "2026-10-01T00:00:00Z";
  assert.equal(
    invoiceFinancialHash(source.orders[0]),
    invoiceFinancialHash(target.orders[0]),
  );
  assert(codes(source, target).includes("financial_completeness_conflict"));
});
test("stale target identity changes classification and blocks", () => {
  const { source, target } = fixture();
  target.evidence[0].identityUpdated = "2026-10-01T00:00:00Z";
  assert(codes(source, target).includes("classification_conflict"));
});
test("invalid freight and invoice dates block", () => {
  const { source, target } = fixture();
  const raw = source.orders[0].invoice_reporting as Record<string, unknown>;
  raw.freight = "invalid";
  raw.dateEvidence = { orderId: "different" };
  assert(codes(source, target).includes("invalid_freight_evidence"));
  assert(codes(source, target).includes("invalid_invoice_date"));
});
test("saved workbook review is checked against full target metadata", () => {
  const { source, target } = fixture();
  const o = source.orders[0],
    raw = o.invoice_reporting as Record<string, unknown>;
  raw.workbookExclusion = {
    version: 1,
    orderId: "1",
    customerId: customer,
    channel: "fh_roasted",
    scope: "invoice_values",
    reason: "absent_from_reviewed_workbook",
    coverageStart: "2024-12-29",
    cutoff: "2026-10-02",
    reportingDate: "2026-09-02",
    source: `workbook:${"a".repeat(64)}`,
  };
  raw.workbookReview = {
    version: 1,
    orderId: "1",
    mode: "include",
    reason: "Approved invoice",
    actor: { id: "1", name: null, email: null },
    savedAt: stamp,
    evidenceHash: workbookReviewHash(
      o,
      classify(source.evidence[0], proposedState(source)),
    ),
  };
  assert.deepEqual(codes(source, target), []);
  target.orders[0].payment_status = "PENDING";
  assert(codes(source, target).includes("stale_workbook_review"));
});
test("saved pricing requires complete financial history", () => {
  const { source, target } = fixture();
  const o = source.orders[0];
  (o.invoice_reporting as Record<string, unknown>).pricingDecision = {
    version: 1,
    orderId: "1",
    currency: "USD",
    mode: "keep_discount",
    financialHash: invoiceFinancialHash(o),
    source: "admin",
    actor: "1",
    savedAt: stamp,
  };
  assert.deepEqual(codes(source, target), []);
  target.orders[0].financial_history_version = null;
  assert(codes(source, target).includes("stale_pricing_decision"));
});
test("stale channel resolutions block", () => {
  const { source, target } = fixture();
  source.tables.review_resolutions.push({
    shop_domain: SHOP_DOMAIN,
    order_id: "1",
    evidence_hash: "stale",
  });
  assert(codes(source, target).includes("stale_channel_resolution"));
});
test("approval requires exact digest and zero blockers", () => {
  assert.throws(() => assertExpectedPlan(undefined, "abc", []), /digest/);
  assert.throws(() => assertExpectedPlan("old", "new", []), /digest/);
  assert.throws(
    () => assertExpectedPlan("same", "same", [{ code: "conflict" }]),
    /blocked/,
  );
  assert.doesNotThrow(() => assertExpectedPlan("same", "same", []));
});
test("digest survives JSON persistence and changes with source decisions", () => {
  const { source } = fixture();
  const old = digest(source);
  assert.equal(digest(JSON.parse(JSON.stringify(source))), old);
  assert.equal(
    digest({ a: 1, b: new Date(stamp) }),
    digest({ b: new Date(stamp).toISOString(), a: 1 }),
  );
  source.tables.accounts[0].channel = "cpg";
  assert.notEqual(digest(source), old);
});
test("migration transaction wrappers are strictly checked and stripped", () => {
  const body = migrationBody(
    "-- comment\nBEGIN;\nCREATE SCHEMA example;\nCOMMIT;\n",
  );
  assert(!/^BEGIN;|^COMMIT;/m.test(body));
  assert(body.includes("CREATE SCHEMA example;"));
  assert.throws(() => migrationBody("CREATE SCHEMA example;"), /wrapper/);
  assert.throws(() => migrationBody("BEGIN;\nBEGIN;\nCOMMIT;"), /wrapper/);
});
