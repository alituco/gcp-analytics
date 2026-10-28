import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { ongoingReviewToken } from "./ongoingReview";
import type { Classification } from "../shopifyChannels/classifier";
import type { WorkbookReviewActor } from "./workbookExclusions";
import type { OrderRow } from "./summary";
import type { FiscalPeriod } from "./fiscalPeriods";

const stamp = "2026-10-08T12:00:00Z";
const actor: WorkbookReviewActor = {
  id: "72",
  name: "Actual Admin",
  email: "admin@example.test",
};
const fiscal: FiscalPeriod[] = [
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
function row(id: string, date: string, price = "250.00"): OrderRow {
  const events = [
    {
      sale_id: `gid://shopify/ProductSale/${id}`,
      agreement_id: `gid://shopify/OrderAgreement/${id}`,
      happened_at: `${date}T12:00:00Z`,
      agreement_reason: "ORDER",
      action_type: "ORDER",
      line_type: "PRODUCT",
      line_item_id: "10",
      quantity: 2,
      currency: "USD",
      total_amount: price,
      tax_amount: "0.00",
      discount_before_tax: "0.00",
      discount_after_tax: "0.00",
    },
  ];
  return {
    id,
    name: `#${id}`,
    date,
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
      order_id: id,
      order_updated_at: stamp,
      captured_at: stamp,
      complete: true,
      event_count: 1,
      agreement_count: 1,
      events,
    },
    invoice_reporting: {
      retainedEvidence: "Never replace other admin decisions",
    },
  } as OrderRow;
}
function category(id: string): Classification {
  return {
    orderId: id,
    orderNumber: `#${id}`,
    date: "2026-10-06",
    customerId: "gid://shopify/Customer/789",
    customerName: "Buyer",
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
    customerMapping: null,
    channel: "ecomm",
    accountId: null,
    accountName: null,
    method: "default",
    reasons: [],
    reviewNeeded: false,
    suggestedChannel: null,
    suggestedAccountId: null,
    evidenceHash: "a".repeat(64),
    requireReview: false,
    shippingAddress: null,
    billingAddress: null,
    shopifyUrl: `https://admin.shopify.com/store/dunn-brothers-coffee/orders/${id}`,
  };
}

test("new review is cutoff-bounded, fiscal-grouped, auditable, per-order and transactional without changing sales inclusion", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-10-20T18:00:00Z"),
  });
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  let rows = [row("123", "2026-10-06"), row("124", "2026-10-03")];
  let classifications = new Map(
    rows.map((order) => [order.id, category(order.id)]),
  );
  let periods = fiscal,
    failAudit = false,
    failSerialization = false;
  let staged: Record<string, unknown> | undefined,
    committed: Record<string, unknown> | undefined;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("SELECT revision")) return { rows: [{ revision: 7 }] };
      if (sql.includes("FROM serving.shopify_orders"))
        return {
          rows:
            values?.length === 3
              ? rows.filter((order) => order.id === values[2])
              : rows,
        };
      if (sql.includes("FROM serving.shopify_order_items"))
        return {
          rows: [
            { line_id: "10", title: "Coffee", variant_title: "Whole bean" },
          ],
        };
      if (sql.includes("SELECT EXISTS")) return { rows: [{ present: true }] };
      if (sql.includes("FROM app_shopify_channels.audit")) return { rows: [] };
      if (sql.startsWith("UPDATE serving.shopify_orders")) {
        if (failSerialization)
          throw Object.assign(new Error("serial conflict"), { code: "40001" });
        staged = JSON.parse(values![0] as string);
      }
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
      { readDbacFiscalPeriods: async () => periods },
    ],
    [
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError,
        classifyOrders: async (ids: string[]) =>
          new Map(
            ids
              .filter((id) => classifications.has(id))
              .map((id) => [id, classifications.get(id)]),
          ),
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
  const id = req.resolve("../../repositories/dbacOngoingReview.repo"),
    old = req.cache[id];
  delete req.cache[id];
  t.after(() => {
    if (old) req.cache[id] = old;
    else delete req.cache[id];
  });
  const repo = req(
    id,
  ) as typeof import("../../repositories/dbacOngoingReview.repo");
  const input = (mode: "dismiss" | "reopen" = "dismiss") =>
    repo.validateOngoingReview({
      orderId: "123",
      expectedToken: ongoingReviewToken(rows[0], classifications.get("123")),
      mode,
      reason: "Confirmed retail purchase",
      actor: { id: "forged" },
    });
  for (const body of [
    {},
    { ...input(), orderId: "1 OR 1=1" },
    { ...input(), expectedToken: "bad" },
    { ...input(), mode: "include" },
    { ...input(), reason: " " },
  ])
    assert.throws(() => repo.validateOngoingReview(body));
  let queue = await repo.getOngoingReview();
  assert.equal(queue.startDate, "2026-10-03");
  assert.equal(queue.endDate, "2026-10-19");
  assert.equal(queue.pendingCount, 2);
  assert.equal(queue.reviewedCount, 0);
  assert.deepEqual(
    queue.periods.map((period) => period.key),
    ["2026-P10", "2026-P9"],
  );
  assert.equal(queue.periods[0].orders[0].sales, 250);
  assert.equal(queue.periods[0].orders[0].merchandiseValue, 250);
  assert.equal(queue.periods[0].orders[0].inclusionState, "included");
  assert.deepEqual(queue.periods[0].orders[0].reasonDetails, [
    {
      code: "high_value_unmapped",
      label: "No customer mapping · products over $200",
    },
  ]);
  const selection = calls.find((call) => call.sql.includes("LIMIT 10001"))!;
  assert(selection.sql.includes("is_test IS NOT TRUE"));
  assert(selection.sql.includes("order_date >= $3::date"));
  assert(selection.sql.includes("order_date <= $4::date"));
  assert.deepEqual(selection.values!.slice(0, 3), [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "2026-10-03",
  ]);
  assert.equal(selection.values![3], "2026-10-19");
  assert(
    calls.some(
      (call) => call.sql === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    ),
  );
  const before = input();
  calls.length = 0;
  await repo.saveOngoingOrderReview(before, actor);
  assert.equal((committed!.ongoingReview as { mode: string }).mode, "dismiss");
  assert.deepEqual(
    (committed!.ongoingReview as { actor: unknown }).actor,
    actor,
  );
  assert.equal(
    committed!.retainedEvidence,
    "Never replace other admin decisions",
  );
  assert.equal(committed!.salesInclusion, undefined);
  assert.equal(committed!.workbookReview, undefined);
  assert(
    calls.some(
      (call) =>
        call.sql.includes("revisions") && call.sql.includes("FOR UPDATE"),
    ),
  );
  const update = calls.find((call) =>
    call.sql.startsWith("UPDATE serving.shopify_orders"),
  )!;
  assert.deepEqual(update.values!.slice(1), [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "123",
  ]);
  const audit = calls.find((call) =>
    call.sql.startsWith("INSERT INTO app_shopify_channels.audit"),
  )!;
  assert.equal(audit.values![2], "72");
  assert.equal(audit.values![3], "ongoing_review");
  assert.deepEqual(JSON.parse(audit.values![6] as string).actor, actor);
  rows[0] = { ...rows[0], invoice_reporting: committed };
  queue = await repo.getOngoingReview();
  assert.equal(queue.pendingCount, 1);
  assert.equal(queue.reviewedCount, 1);
  assert.equal(queue.periods[0].orders[0].sales, 250);
  assert.equal(queue.periods[1].orders[0].state, "pending");
  calls.length = 0;
  await assert.rejects(repo.saveOngoingOrderReview(before, actor), /changed/);
  assert(!calls.some((call) => call.sql.startsWith("UPDATE")));
  const detail = await repo.getOngoingOrderReview("123");
  const historyRead = calls.find(({ sql }) =>
    sql.includes("FROM app_shopify_channels.audit"),
  )!;
  assert.deepEqual(historyRead.values, [
    "dunn-brothers-coffee.myshopify.com",
    "123",
  ]);
  assert.match(
    historyRead.sql,
    /ORDER BY a\.id DESC LIMIT 1001/,
    "Newest audit must use numeric IDs, including across 99 to 100",
  );
  assert.equal(detail.state, "reviewed");
  assert.equal(detail.order.currentSales, 250);
  assert.deepEqual(detail.salesInclusion, {
    state: "included",
    mode: "default",
    decision: null,
  });
  assert.deepEqual(
    detail.reasonDetails,
    queue.periods[0].orders[0].reasonDetails,
  );
  assert.equal(detail.order.items[0].title, "Coffee · Whole bean");
  assert.equal(detail.canMapCustomer, true);
  const includedOrder = rows[0];
  const excludedDecision = {
    version: 1,
    brand: "dunn_brothers",
    shopDomain: "dunn-brothers-coffee.myshopify.com",
    orderId: includedOrder.id,
    mode: "exclude",
    reason: "Confirmed test order",
    actor,
    savedAt: stamp,
  };
  rows[0] = {
    ...includedOrder,
    invoice_reporting: {
      ...(includedOrder.invoice_reporting as object),
      salesInclusion: excludedDecision,
    },
  };
  const excludedDetail = await repo.getOngoingOrderReview("123");
  assert.deepEqual(excludedDetail.salesInclusion, {
    state: "excluded",
    mode: "exclude",
    decision: excludedDecision,
  });
  const excludedQueue = await repo.getOngoingReview();
  assert.equal(excludedQueue.periods[0].orders[0].inclusionState, "excluded");
  assert.equal(excludedQueue.periods[0].orders[0].sales, 0);
  rows[0] = includedOrder;
  await repo.saveOngoingOrderReview(input("reopen"), actor);
  assert.equal((committed!.ongoingReview as { mode: string }).mode, "reopen");
  rows[0] = { ...rows[0], invoice_reporting: committed };
  assert.equal((await repo.getOngoingOrderReview("123")).state, "pending");
  await assert.rejects(repo.saveOngoingOrderReview(before, actor), /changed/);
  await assert.rejects(
    repo.saveOngoingOrderReview(input("reopen"), actor),
    /already pending/,
  );
  const beforeMapping = input();
  classifications.set("123", {
    ...category("123"),
    method: "customer",
    customerMapping: {
      accountId: null,
      channel: "wholesale",
      requireReview: false,
    },
    channel: "wholesale",
  });
  await assert.rejects(
    repo.saveOngoingOrderReview(beforeMapping, actor),
    /changed/,
  );
  await assert.rejects(
    repo.saveOngoingOrderReview(input(), actor),
    /no longer qualifies/,
  );
  classifications.set("123", category("123"));
  failAudit = true;
  calls.length = 0;
  await assert.rejects(
    repo.saveOngoingOrderReview(input(), actor),
    /audit failed/,
  );
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  failAudit = false;
  failSerialization = true;
  await assert.rejects(
    repo.saveOngoingOrderReview(input(), actor),
    (error: unknown) => error instanceof ChannelError && error.status === 409,
  );
  failSerialization = false;
  periods = [];
  await assert.rejects(repo.getOngoingReview(), /calendar is missing/);
  periods = fiscal;
  rows[0] = { ...rows[0], is_test: true };
  await assert.rejects(repo.getOngoingOrderReview("123"), /not found/);
  rows[0] = { ...rows[0], is_test: false, date: "2026-10-20" };
  await assert.rejects(repo.getOngoingOrderReview("123"), /not found/);
  rows = Array.from({ length: 10001 }, () => row("123", "2026-10-06"));
  await assert.rejects(repo.getOngoingReview(), /Too many new orders/);
  classifications = new Map();
});
