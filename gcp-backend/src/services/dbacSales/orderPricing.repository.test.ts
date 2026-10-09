import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { orderPricingToken } from "./orderPricing";
import { invoiceFinancialHash } from "./invoiceValues";
import type { OrderRow } from "./summary";

test("pricing decisions validate amounts, scope writes, lock revisions, audit atomically, reject stale/excluded orders and reset cleanly", async (t) => {
  const req = createRequire(__filename),
    stamp = "2026-10-02T00:00:00Z";
  let order = {
    id: "123",
    name: "#123",
    date: "2026-09-10",
    currency: "USD",
    is_test: false,
    updated_at: stamp,
    financial_order_updated_at: stamp,
    financial_captured_at: stamp,
    financial_history_version: 1,
    invoice_reporting: { dateEvidence: { preserve: true } },
    financial_history: {
      version: 1,
      order_id: "123",
      order_updated_at: stamp,
      captured_at: stamp,
      complete: true,
      event_count: 1,
      agreement_count: 1,
      events: [
        {
          sale_id: "gid://shopify/ProductSale/1",
          agreement_id: "gid://shopify/OrderAgreement/1",
          happened_at: "2026-09-10T12:00:00Z",
          agreement_reason: "ORDER",
          action_type: "ORDER",
          line_type: "PRODUCT",
          line_item_id: "10",
          quantity: 1,
          currency: "USD",
          total_amount: "80.00",
          tax_amount: "0.00",
          discount_before_tax: "20.00",
          discount_after_tax: "0.00",
        },
      ],
    },
  } as unknown as OrderRow;
  let classification = {
    channel: "fh_roasted" as const,
    customerId: "gid://shopify/Customer/1",
  };
  const calls: { sql: string; values?: unknown[] }[] = [];
  let failAudit = false;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("SELECT revision")) return { rows: [{ revision: 7 }] };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: [order] };
      if (sql.includes("INSERT INTO app_shopify_channels.audit") && failAudit)
        throw new Error("audit unavailable");
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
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
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError,
        classifyOrders: async () => new Map([[order.id, classification]]),
      },
    ],
  ] as [string, unknown][]) {
    const id = req.resolve(name),
      previous = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (previous) req.cache[id] = previous;
      else delete req.cache[id];
    });
  }
  const repo = req(
    "../../repositories/dbacOrderPricing.repo",
  ) as typeof import("../../repositories/dbacOrderPricing.repo");
  const input = (
    mode = "restore_discount",
    extra: Record<string, unknown> = {},
  ) =>
    repo.validateOrderPricing({
      orderId: order.id,
      expectedToken: orderPricingToken(order, classification),
      mode,
      source: "Confirmed note",
      ...extra,
    });
  for (const amount of ["", "-1", "0.001", "1e2", "NaN", "999999999", 5])
    assert.throws(() => input("manual_amount", { amount }));
  assert.equal(input("manual_amount", { amount: "0" }).amount, "0.00");
  assert.throws(() => input("restore_discount", { source: " " }));
  await repo.saveOrderPricing(input(), "72");
  const update = calls.find((c) =>
    c.sql.startsWith("UPDATE serving.shopify_orders"),
  )!;
  assert.deepEqual(update.values!.slice(1), [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "123",
  ]);
  const saved = JSON.parse(update.values![0] as string);
  assert.deepEqual(saved.dateEvidence, { preserve: true });
  assert.equal(saved.pricingDecision.actor, "72");
  assert.equal(
    saved.pricingDecision.financialHash,
    invoiceFinancialHash(order),
  );
  assert(
    calls.some(
      (c) => c.sql.includes("FOR UPDATE") && c.sql.includes("revisions"),
    ),
  );
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  calls.length = 0;
  await assert.rejects(
    repo.saveOrderPricing({ ...input(), expectedToken: "0".repeat(64) }, "72"),
    /changed/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  await assert.rejects(
    repo.saveOrderPricing(input("manual_amount", { amount: "100.00" }), "72"),
    /only available/,
  );
  calls.length = 0;
  failAudit = true;
  await assert.rejects(
    repo.saveOrderPricing(input(), "72"),
    /audit unavailable/,
  );
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  failAudit = false;
  order = {
    ...order,
    invoice_reporting: { ...saved, merchandiseResolution: { old: true } },
  };
  calls.length = 0;
  await repo.saveOrderPricing(input("default", { source: undefined }), "72");
  const reset = JSON.parse(
    calls.find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values![0] as string,
  );
  assert.deepEqual(reset, { dateEvidence: { preserve: true } });
  order = {
    ...order,
    invoice_reporting: {
      workbookExclusion: {
        version: 1,
        orderId: order.id,
        customerId: classification.customerId,
        channel: classification.channel,
        scope: "invoice_values",
        reason: "absent_from_reviewed_workbook",
        coverageStart: "2024-12-29",
        cutoff: "2026-10-02",
        reportingDate: order.date,
        source: `workbook:${"a".repeat(64)}`,
      },
    },
  };
  calls.length = 0;
  await assert.rejects(
    repo.saveOrderPricing(input(), "72"),
    /excluded from sales/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  const savedFlag = order.invoice_reporting as Record<string, unknown>;
  const inclusion = {
    version: 1,
    brand: "dunn_brothers",
    shopDomain: "dunn-brothers-coffee.myshopify.com",
    orderId: order.id,
    mode: "include",
    reason: "Approved customer order",
    actor: { id: "72", name: "Admin", email: "admin@example.com" },
    savedAt: stamp,
  };
  order = {
    ...order,
    invoice_reporting: { ...savedFlag, salesInclusion: inclusion },
  };
  calls.length = 0;
  await repo.saveOrderPricing(input(), "72");
  const pricingAfterInclude = JSON.parse(
    calls.find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values![0] as string,
  );
  assert.deepEqual(pricingAfterInclude.salesInclusion, inclusion);
  assert.deepEqual(
    pricingAfterInclude.workbookExclusion,
    savedFlag.workbookExclusion,
  );
  order = {
    ...order,
    invoice_reporting: {
      ...savedFlag,
      salesInclusion: { ...inclusion, mode: "exclude" },
    },
  };
  calls.length = 0;
  await assert.rejects(
    repo.saveOrderPricing(input(), "72"),
    /excluded from sales/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  const staleMapping = input();
  classification = {
    ...classification,
    customerId: "gid://shopify/Customer/2",
  };
  await assert.rejects(repo.saveOrderPricing(staleMapping, "72"), /changed/);
  const oldHistory = order.financial_history as {
    events: Record<string, unknown>[];
  };
  const missingEvents = [
    {
      ...oldHistory.events[0],
      total_amount: "0.00",
      discount_before_tax: "0.00",
    },
    {
      ...oldHistory.events[0],
      sale_id: "gid://shopify/ShippingLineSale/2",
      line_type: "SHIPPING",
      line_item_id: null,
      total_amount: "29.05",
      discount_before_tax: "0.00",
    },
  ];
  order = {
    ...order,
    invoice_reporting: {},
    financial_history: {
      ...(order.financial_history as object),
      event_count: 2,
      events: missingEvents,
    },
  };
  await assert.rejects(
    repo.saveOrderPricing(input("restore_discount"), "72"),
    /no original price/,
  );
  calls.length = 0;
  await repo.saveOrderPricing(input("manual_amount", { amount: "0" }), "72");
  const zero = JSON.parse(
    calls.find((c) => c.sql.startsWith("UPDATE serving.shopify_orders"))!
      .values![0] as string,
  );
  assert.equal(zero.pricingDecision.amount, "0.00");
  assert.equal(zero.pricingDecision.mode, "manual_amount");
  order = { ...order, is_test: true };
  await assert.rejects(repo.saveOrderPricing(input(), "72"), /not found/);
});
