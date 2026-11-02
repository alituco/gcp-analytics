import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { buildWorkbookReview } from "./workbookReview";
import {
  historicalSalesExclusion,
  historicalWorkbookFlag,
  workbookReviewHash,
  workbookReviewState,
  workbookReviewToken,
  type WorkbookReviewActor,
} from "./workbookExclusions";
import type { OrderRow, ItemRow } from "./summary";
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
function resolved(
  row: OrderRow,
  mode: "include" | "exclude",
  category = classification,
) {
  return {
    ...row,
    invoice_reporting: {
      ...(row.invoice_reporting as object),
      workbookReview: {
        version: 1,
        orderId: row.id,
        mode,
        reason: "Confirmed after checking the order",
        actor,
        savedAt: stamp,
        evidenceHash: workbookReviewHash(row, category),
      },
    },
  };
}
const items = [
  { order_id: "123", line_id: "10", title: "Coffee", variant_title: "5 lb" },
] as ItemRow[];

test("workbook review previews original receipt, current exclusion and an explicit include without changing source evidence", () => {
  const row = order([
    event("1", "88.00", { tax_amount: "8.00", discount_before_tax: "20.00" }),
    event("2", "5.00", {
      line_type: "SHIPPING",
      line_item_id: null,
      quantity: null,
    }),
  ]);
  const before = structuredClone(row);
  const review = buildWorkbookReview(row, items, classification, calendar);
  assert.equal(review.state, "pending");
  assert.equal(review.defaultMode, "exclude");
  assert.equal(review.canInclude, true);
  assert.equal(review.order.customer, "Actual Shopify customer");
  assert.equal(review.order.accountName, "Mapped account");
  assert.equal(review.order.items[0].title, "Coffee · 5 lb");
  assert.equal(review.order.originalMerchandise, 100);
  assert.equal(review.order.originalDiscount, 20);
  assert.equal(review.order.originalNet, 80);
  assert.equal(review.order.currentSales, 0);
  assert.equal(review.impacts[0].include, 85);
  assert.equal(review.impacts[0].current, 0);
  assert.equal(review.impacts[0].orders, 1);
  assert.equal(review.impacts[0].currentOrders, 0);
  assert.equal(review.impacts[0].initialMerchandise, 80);
  assert.deepEqual(row, before);
  const included = buildWorkbookReview(
    resolved(row, "include"),
    items,
    classification,
    calendar,
  );
  assert.equal(included.state, "included");
  assert.equal(included.order.currentSales, 85);
  assert.equal(included.impacts[0].currentOrders, 1);
  assert.equal(
    historicalSalesExclusion(resolved(row, "include"), classification),
    null,
  );
  assert(historicalSalesExclusion(resolved(row, "exclude"), classification));
  assert(
    historicalWorkbookFlag(resolved(row, "include")),
    "resolved rows retain their original flag for review history",
  );
});

test("zero-dollar shipping-label and fully reversed orders still have explicit order-count impact", () => {
  const label = buildWorkbookReview(
    order([event("1", "0.00")]),
    [{ ...items[0], title: "Shipping Label", variant_title: null }],
    classification,
    calendar,
  );
  assert.equal(label.order.items[0].title, "Shipping Label");
  assert.equal(label.order.shipping, 0);
  assert.equal(label.impacts[0].include, 0);
  assert.equal(label.impacts[0].orders, 1);
  const cancelled = order([
    event("1", "2635.00"),
    event("2", "-2635.00", {
      action_type: "RETURN",
      agreement_reason: "REFUND",
      quantity: -1,
    }),
  ]);
  cancelled.cancelled_at = "2026-09-10T13:00:00Z";
  cancelled.payment_status = "pending";
  const returned = buildWorkbookReview(
    cancelled,
    items,
    classification,
    calendar,
  );
  assert.equal(returned.order.cancelledAt, cancelled.cancelled_at);
  assert.equal(returned.impacts[0].include, 0);
  assert.equal(returned.impacts[0].orders, 1);
  assert.equal(returned.impacts[0].grossSales, 2635);
  assert.equal(returned.impacts[0].reversals, 2635);
  assert.equal(returned.impacts[0].initialMerchandise, 2635);
});

test("including a historical order previews later signed reversals in their own fiscal period", () => {
  const row = order([
    event("1", "100.00"),
    event("2", "-40.00", {
      happened_at: "2026-10-07T12:00:00Z",
      action_type: "RETURN",
      agreement_reason: "REFUND",
      quantity: -1,
    }),
  ]);
  const review = buildWorkbookReview(row, items, classification, calendar);
  assert.deepEqual(
    review.impacts.map((p) => [p.key, p.include, p.orders]),
    [
      ["2026-P9", 100, 1],
      ["2026-P10", -40, 0],
    ],
  );
  assert.equal(
    buildWorkbookReview(
      resolved(row, "include"),
      items,
      classification,
      calendar,
    ).order.currentSales,
    60,
  );
});

test("inclusion keeps the approved FH recovery and missing-price rules, without inventing freight", () => {
  const category = { ...classification, channel: "fh_roasted" as const };
  const row = order([
    event("1", "0.00", { discount_before_tax: "100.00" }),
    event("2", "5.00", { line_type: "SHIPPING", line_item_id: null }),
  ]);
  (
    row.invoice_reporting as { workbookExclusion: { channel: string } }
  ).workbookExclusion.channel = "fh_roasted";
  const recovered = buildWorkbookReview(row, items, category, calendar);
  assert.equal(recovered.impacts[0].include, 105);
  assert.equal(recovered.order.currentAdjustment, 100);
  assert.equal(recovered.order.netMerchandise, 0);
  assert.equal(recovered.order.originalNet, 0);
  assert.equal(recovered.impacts[0].initialMerchandise, 0);
  const missing = order([
    event("1", "0.00"),
    event("2", "24.98", { line_type: "SHIPPING", line_item_id: null }),
  ]);
  (
    missing.invoice_reporting as { workbookExclusion: { channel: string } }
  ).workbookExclusion.channel = "fh_roasted";
  const unknown = buildWorkbookReview(missing, items, category, calendar);
  assert.equal(unknown.order.missingPrice, true);
  assert.equal(unknown.order.originalMerchandise, null);
  assert.equal(unknown.order.originalNet, 0);
  assert.equal(unknown.impacts[0].include, 24.98);
});

test("saved decisions reflag after financial or identity changes, while remaining auditable and excluded until review", () => {
  const saved = resolved(order(), "include");
  assert.equal(workbookReviewState(saved, classification).state, "included");
  const changed = {
    ...saved,
    financial_history: order([event("1", "110.00")]).financial_history,
  };
  assert.deepEqual(workbookReviewState(changed, classification), {
    state: "pending",
    stale: true,
    review: null,
    activeManualOverride: false,
  });
  assert(historicalSalesExclusion(changed, classification));
  for (const category of [
    { ...classification, customerId: "gid://shopify/Customer/9999" },
    { ...classification, channel: "cpg" as const },
    { ...classification, requireReview: true },
  ]) {
    assert.equal(workbookReviewState(saved, category).state, "pending");
    assert.equal(workbookReviewState(saved, category).stale, true);
    assert(historicalSalesExclusion(saved, category));
  }
  assert.notEqual(
    workbookReviewToken(saved, classification),
    workbookReviewToken(order(), classification),
  );
  assert.equal(
    workbookReviewHash(saved, classification),
    workbookReviewHash(order(), classification),
    "review state is token-bound without circular evidence hashing",
  );
  const staleCapture = {
    ...saved,
    financial_captured_at: "2026-10-08T13:00:00Z",
  };
  assert.equal(workbookReviewState(staleCapture, classification).stale, true);
  assert(historicalSalesExclusion(staleCapture, classification));
  const redatedInvoice = {
    ...saved,
    invoice_reporting: {
      ...(saved.invoice_reporting as object),
      dateEvidence: {
        version: 1,
        orderId: saved.id,
        date: "2026-09-11",
        basis: "invoice",
        source: "workbook:test",
        sourceRow: 2,
      },
    },
  };
  assert(
    historicalWorkbookFlag(redatedInvoice),
    "an invoice-date edit does not erase the original historical flag",
  );
  assert.equal(workbookReviewState(redatedInvoice, classification).stale, true);
});

test("dismissing an awareness flag preserves the historical workbook decision and token", () => {
  const saved = resolved(order(), "include");
  const dismissed = {
    ...saved,
    invoice_reporting: {
      ...(saved.invoice_reporting as object),
      ongoingReview: {
        version: 1,
        mode: "keep_ecommerce",
        actor,
        savedAt: stamp,
      },
    },
  };
  assert.equal(
    workbookReviewHash(dismissed, classification),
    workbookReviewHash(saved, classification),
  );
  assert.equal(
    workbookReviewToken(dismissed, classification),
    workbookReviewToken(saved, classification),
  );
  assert.deepEqual(
    workbookReviewState(dismissed, classification),
    workbookReviewState(saved, classification),
  );
  assert.equal(historicalSalesExclusion(dismissed, classification), null);
});

test("historical review stays scoped to original covered orders and blocks unsafe inclusions", () => {
  const row = order();
  assert.equal(historicalWorkbookFlag({ ...row, date: "2024-12-28" }), null);
  assert.equal(historicalWorkbookFlag({ ...row, date: "2026-10-05" }), null);
  assert.equal(
    historicalWorkbookFlag({ ...row, invoice_reporting: null }),
    null,
  );
  const badHistory = { ...row, financial_captured_at: "2026-10-08T13:00:00Z" };
  const incomplete = buildWorkbookReview(
    badHistory,
    items,
    classification,
    calendar,
  );
  assert.equal(incomplete.canInclude, false);
  assert.equal(incomplete.impacts[0].include, null);
  for (const category of [
    undefined,
    { ...classification, requireReview: true },
    { ...classification, customerId: "gid://shopify/Customer/9999" },
    { ...classification, channel: "ecomm" as const },
  ]) {
    assert.equal(
      buildWorkbookReview(row, items, category, calendar).canInclude,
      false,
    );
  }
});

test("workbook review saves preserve evidence and trusted actor, reject stale/nonhistorical writes, and roll back failed audit", async (t) => {
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  let row = order(),
    category: ReportClassification | undefined = classification,
    failAudit = false;
  let committed: Record<string, unknown> | undefined,
    staged: Record<string, unknown> | undefined,
    released = 0;
  const client = {
    async query(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      if (sql.includes("SELECT revision")) return { rows: [{ revision: 7 }] };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: [row] };
      if (sql.includes("FROM serving.shopify_order_items"))
        return { rows: items };
      if (sql.includes("FROM app_shopify_channels.audit"))
        return {
          rows: Array.from({ length: 1001 }, (_, index) => ({
            id: String(1001 - index),
            mode: "include",
            reason: "Previously reviewed",
            actor,
            savedAt: stamp,
          })),
        };
      if (sql.startsWith("UPDATE serving.shopify_orders"))
        staged = JSON.parse(values![0] as string);
      if (sql.startsWith("INSERT INTO app_shopify_channels.audit") && failAudit)
        throw new Error("audit failed");
      if (sql === "COMMIT") committed = staged;
      if (sql === "ROLLBACK") staged = undefined;
      return { rows: [], rowCount: 1 };
    },
    release() {
      released++;
    },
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
  const repoId = req.resolve("../../repositories/dbacWorkbookReview.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/dbacWorkbookReview.repo");
  const input = (mode: "include" | "exclude" | "reopen" = "include") =>
    repo.validateWorkbookReview({
      orderId: row.id,
      mode,
      expectedToken: workbookReviewToken(row, category),
      reason: "Confirmed from order receipt",
      actor: { id: "spoofed", name: "Spoofed" },
    });
  for (const body of [
    null,
    {},
    { orderId: "1 OR 1=1" },
    { ...input(), mode: "approve" },
    { ...input(), mode: ["include"] },
    { ...input(), expectedToken: "not a review token" },
    { ...input(), reason: " " },
    { ...input(), reason: "x".repeat(501) },
  ])
    assert.throws(() => repo.validateWorkbookReview(body));
  for (const value of [
    null,
    undefined,
    123,
    ["123"],
    "",
    "-1",
    "12.3",
    "1e3",
    "123 OR true",
  ])
    assert.throws(() => repo.validateWorkbookOrderId(value));
  assert.equal(repo.validateWorkbookOrderId("123"), "123");
  const first = await repo.saveWorkbookReview(input(), actor);
  assert.equal(first.saved, true);
  assert.equal(first.state, "included");
  assert.equal(calls[0].sql, "BEGIN ISOLATION LEVEL REPEATABLE READ");
  assert(
    calls
      .find((c) => c.sql.includes("SELECT revision"))!
      .sql.includes("FOR UPDATE"),
  );
  assert(
    calls
      .find((c) => c.sql.includes("FROM serving.shopify_orders"))!
      .sql.includes("FOR UPDATE"),
  );
  const saved = committed!;
  assert.deepEqual(
    saved.workbookExclusion,
    (row.invoice_reporting as Record<string, unknown>).workbookExclusion,
  );
  assert.equal(saved.retainedEvidence, "Do not replace sibling evidence");
  assert.deepEqual((saved.workbookReview as { actor: unknown }).actor, actor);
  const audit = calls.find((c) =>
    c.sql.startsWith("INSERT INTO app_shopify_channels.audit"),
  )!;
  assert.equal(audit.values![2], actor.id);
  assert.deepEqual(JSON.parse(audit.values![6] as string).actor, actor);
  assert.deepEqual(
    calls
      .find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values!.slice(1),
    ["dunn_brothers", "dunn-brothers-coffee.myshopify.com", row.id],
  );
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  const stale = input();
  row = { ...row, invoice_reporting: saved };
  calls.length = 0;
  await assert.rejects(repo.saveWorkbookReview(stale, actor), /changed/);
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  await repo.saveWorkbookReview(input("exclude"), actor);
  row = { ...row, invoice_reporting: committed };
  assert.equal(workbookReviewState(row, category).state, "excluded");
  await repo.saveWorkbookReview(input("reopen"), actor);
  row = { ...row, invoice_reporting: committed };
  assert.equal(workbookReviewState(row, category).state, "pending");
  assert(historicalWorkbookFlag(row));
  assert.equal(
    (row.invoice_reporting as Record<string, unknown>).retainedEvidence,
    "Do not replace sibling evidence",
  );
  calls.length = 0;
  await assert.rejects(
    repo.saveWorkbookReview(input("reopen"), actor),
    /already pending/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  calls.length = 0;
  failAudit = true;
  const beforeFailure = committed;
  await assert.rejects(repo.saveWorkbookReview(input(), actor), /audit failed/);
  assert.equal(committed, beforeFailure);
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  failAudit = false;
  category = { ...classification, customerId: "gid://shopify/Customer/9999" };
  calls.length = 0;
  await assert.rejects(
    repo.saveWorkbookReview(input(), actor),
    /confirmed|customer|category/i,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  category = classification;
  row = { ...order(), financial_captured_at: "2026-10-08T13:00:00Z" };
  await assert.rejects(
    repo.saveWorkbookReview(input(), actor),
    /financial history/i,
  );
  row = { ...order(), invoice_reporting: null };
  await assert.rejects(
    repo.saveWorkbookReview(input(), actor),
    /historical workbook flag/i,
  );
  row = resolved(order(), "include");
  calls.length = 0;
  const detail = await repo.getWorkbookReview(row.id);
  assert.equal(detail.state, "included");
  assert.equal(detail.order.customer, "Actual Shopify customer");
  assert.equal(detail.order.items[0].title, "Coffee · 5 lb");
  assert.equal(detail.history.length, 1000);
  assert.equal(detail.historyHasMore, true);
  assert.deepEqual(detail.history[0].actor, actor);
  assert.equal(calls[0].sql, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  assert(!calls.some((c) => /^(?:UPDATE|INSERT|DELETE)/.test(c.sql)));
  const historyRead = calls.find((c) =>
    c.sql.includes("FROM app_shopify_channels.audit"),
  )!;
  assert(historyRead.sql.includes("action='workbook_review'"));
  assert(historyRead.sql.includes("after_value->>'orderId'=$2"));
  assert(historyRead.sql.includes("LIMIT 1001"));
  assert.deepEqual(historyRead.values, [
    "dunn-brothers-coffee.myshopify.com",
    row.id,
  ]);
  assert.equal(released, 10);
});
