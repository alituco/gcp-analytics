import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { salesInclusionToken } from "./salesInclusion";
import type { WorkbookReviewActor } from "./workbookExclusions";
import type { OrderRow } from "./summary";
import type { ReportClassification } from "./channelReporting";
import type { FiscalPeriod } from "./fiscalPeriods";
const stamp = "2026-10-08T12:00:00Z";
const actor: WorkbookReviewActor = {
  id: "72",
  name: "Review Administrator",
  email: "review@example.test",
};
const classification: ReportClassification = {
  channel: "wholesale",
  customerId: "gid://shopify/Customer/1234",
  customerName: "Actual Shopify customer",
  accountName: "Mapped account",
};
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
    end: "2026-11-01",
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
function order(events = [event("1", "100.00")]): OrderRow {
  return {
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
      workbookExclusion: {
        version: 1,
        orderId: "123",
        customerId: classification.customerId,
        channel: "wholesale",
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: "2024-12-29",
        cutoff: "2026-10-02",
        reportingDate: "2026-09-10",
        source: `workbook:${"a".repeat(64)}`,
      },
      retainedEvidence: "Do not replace sibling evidence",
    },
  } as OrderRow;
}

test("generic inclusion saves are scoped, auditable, reversible and guarded against stale preview and audit failure", async (t) => {
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  let row = order(),
    category: ReportClassification | undefined = classification,
    failAudit = false,
    committed: Record<string, unknown> | undefined,
    staged: Record<string, unknown> | undefined;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("SELECT revision")) return { rows: [{ revision: 7 }] };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: [row] };
      if (sql.includes("FROM serving.shopify_order_items")) return { rows: [] };
      if (sql.includes("FROM app_shopify_channels.audit")) return { rows: [] };
      if (sql.startsWith("UPDATE serving.shopify_orders"))
        staged = JSON.parse(values![0] as string);
      if (sql.startsWith("INSERT INTO app_shopify_channels.audit") && failAudit)
        throw new Error("audit failed");
      if (sql === "COMMIT") committed = staged;
      if (sql === "ROLLBACK") staged = undefined;
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  class ChannelError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  }
  for (const [name, value] of [
    ["../../config/db", { pool: { connect: async () => client } }],
    [
      "../../repositories/dbacFiscalPeriods.repo",
      { readDbacFiscalPeriods: async () => calendar },
    ],
    [
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError,
        classifyOrders: async () =>
          new Map(category ? [[row.id, category]] : []),
      },
    ],
  ] as [string, unknown][]) {
    const id = req.resolve(name),
      old = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (old) req.cache[id] = old;
      else delete req.cache[id];
    });
  }
  const repo = req(
    "../../repositories/dbacCustomerOrderReview.repo",
  ) as typeof import("../../repositories/dbacCustomerOrderReview.repo");
  const input = (mode: "include" | "exclude" | "default" = "exclude") =>
    repo.validateCustomerOrderReview({
      orderId: row.id,
      expectedToken: salesInclusionToken(row, category),
      mode,
      reason: "Confirmed order review",
      actor: { id: "forged" },
    });
  for (const body of [
    {},
    { orderId: "1 OR 1=1" },
    { ...input(), mode: "reopen" },
    { ...input(), reason: " " },
    { ...input(), expectedToken: "bad" },
  ])
    assert.throws(() => repo.validateCustomerOrderReview(body));
  const old = input();
  await repo.saveCustomerOrderReview(old, actor);
  const decision = committed!.salesInclusion as {
    actor: WorkbookReviewActor;
    mode: string;
  };
  assert.deepEqual(decision.actor, actor);
  assert.equal(decision.mode, "exclude");
  assert.deepEqual(
    committed!.workbookExclusion,
    (row.invoice_reporting as Record<string, unknown>).workbookExclusion,
  );
  assert.equal(committed!.retainedEvidence, "Do not replace sibling evidence");
  const write = calls.find((c) =>
    c.sql.startsWith("UPDATE serving.shopify_orders"),
  )!;
  assert.deepEqual(write.values!.slice(1), [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "123",
  ]);
  assert(
    calls.some(
      (c) => c.sql.includes("revisions") && c.sql.includes("FOR UPDATE"),
    ),
  );
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  row = { ...row, invoice_reporting: committed };
  calls.length = 0;
  await assert.rejects(repo.saveCustomerOrderReview(old, actor), /changed/);
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  const beforeRemap = input();
  category = { ...classification, customerId: "gid://shopify/Customer/999" };
  await assert.rejects(
    repo.saveCustomerOrderReview(beforeRemap, actor),
    /changed/,
  );
  await repo.saveCustomerOrderReview(input("include"), actor);
  row = { ...row, invoice_reporting: committed };
  await repo.saveCustomerOrderReview(input("default"), actor);
  assert.equal(committed!.salesInclusion, undefined);
  assert.equal(committed!.retainedEvidence, "Do not replace sibling evidence");
  row = { ...row, invoice_reporting: committed };
  await assert.rejects(
    repo.saveCustomerOrderReview(input("default"), actor),
    /already uses/,
  );
  failAudit = true;
  calls.length = 0;
  await assert.rejects(
    repo.saveCustomerOrderReview(input(), actor),
    /audit failed/,
  );
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  failAudit = false;
  row = { ...row, financial_captured_at: "2026-10-09T12:00:00Z" };
  await assert.rejects(
    repo.saveCustomerOrderReview(input("include"), actor),
    /Complete financial/,
  );
  await repo.saveCustomerOrderReview(input("exclude"), actor);
  row = { ...order(), invoice_reporting: committed };
  const detail = await repo.getCustomerOrderReview(row.id);
  assert.equal(detail.state, "excluded");
  assert.equal(detail.order.recordedSales, 100);
  assert.equal(detail.order.currentSales, 0);
  row = { ...row, is_test: true };
  await assert.rejects(
    repo.saveCustomerOrderReview(input(), actor),
    /not found/,
  );
});
