import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { invoiceFinancialHash } from "./invoiceValues";
import type { OrderRow } from "./summary";

test("missing-price saves are validated, scoped, audited atomically, and reject stale or duplicate reviews", async (t) => {
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  const stamp = "2026-10-02T00:00:00Z";
  let order = {
    id: "123",
    name: "#44379",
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
      event_count: 2,
      agreement_count: 1,
      events: ["PRODUCT", "SHIPPING"].map((type, i) => ({
        sale_id: `gid://shopify/Sale/${i + 1}`,
        agreement_id: "gid://shopify/OrderAgreement/1",
        happened_at: "2026-09-10T12:00:00Z",
        agreement_reason: "ORDER",
        action_type: "ORDER",
        line_type: type,
        line_item_id: i ? null : "1",
        quantity: i ? null : 1,
        currency: "USD",
        total_amount: i ? "29.05" : "0.00",
        tax_amount: "0.00",
        discount_before_tax: "0.00",
        discount_after_tax: "0.00",
      })),
    },
  } as unknown as OrderRow;
  let classification = {
    channel: "fh_roasted",
    customerId: "gid://shopify/Customer/1",
  };
  let failAudit = false,
    released = 0;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("SELECT revision")) return { rows: [{ revision: 7 }] };
      if (sql.includes("FROM serving.shopify_orders")) return { rows: [order] };
      if (sql.includes("INSERT INTO app_shopify_channels.audit") && failAudit)
        throw new Error("audit unavailable");
      return { rows: [], rowCount: 1 };
    },
    release: () => released++,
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
        classifyOrders: async () => new Map([["123", classification]]),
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
    "../../repositories/dbacMissingPrices.repo",
  ) as typeof import("../../repositories/dbacMissingPrices.repo");
  const awarenessOnly = {
    ...order,
    invoice_reporting: {
      ...(order.invoice_reporting as object),
      ongoingReview: { mode: "keep_ecommerce" },
    },
  };
  assert.equal(
    repo.priceReviewToken(awarenessOnly, classification as never),
    repo.priceReviewToken(order, classification as never),
    "awareness reviews do not invalidate a missing-price review",
  );
  assert.notEqual(
    repo.priceReviewToken(
      {
        ...awarenessOnly,
        invoice_reporting: {
          ...(awarenessOnly.invoice_reporting as object),
          merchandiseResolution: { amount: "192.20" },
        },
      },
      classification as never,
    ),
    repo.priceReviewToken(order, classification as never),
    "real merchandise changes still invalidate the review token",
  );
  const input = () => ({
    orderId: "123",
    amount: "192.20",
    source: "Order note confirmed",
    expectedToken: repo.priceReviewToken(order, classification as never),
  });
  for (const amount of ["", "-1", "1e3", "NaN", "0.001", "999999999", 192])
    assert.throws(() => repo.validatePriceResolution({ ...input(), amount }));
  assert.throws(() =>
    repo.validatePriceResolution({ ...input(), source: " " }),
  );
  assert.equal(
    repo.validatePriceResolution({ ...input(), amount: "0" }).amount,
    "0.00",
  );
  const result = await repo.saveMissingPrice(
    repo.validatePriceResolution(input()),
    "72",
  );
  assert.equal(result.saved, true);
  const update = calls.find((c) =>
    c.sql.startsWith("UPDATE serving.shopify_orders"),
  )!;
  assert.deepEqual(update.values!.slice(1), [
    "dunn_brothers",
    "dunn-brothers-coffee.myshopify.com",
    "123",
  ]);
  const after = JSON.parse(update.values![0] as string);
  assert.deepEqual(after.dateEvidence, { preserve: true });
  assert.equal(after.merchandiseResolution.actor, "72");
  assert.equal(
    after.merchandiseResolution.financialHash,
    invoiceFinancialHash(order),
  );
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  calls.length = 0;
  await assert.rejects(
    repo.saveMissingPrice({ ...input(), expectedToken: "0".repeat(64) }, "72"),
    /changed/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  calls.length = 0;
  failAudit = true;
  await assert.rejects(
    repo.saveMissingPrice(input(), "72"),
    /audit unavailable/,
  );
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  failAudit = false;
  calls.length = 0;
  order = { ...order, invoice_reporting: after };
  await assert.rejects(repo.saveMissingPrice(input(), "72"), /no longer needs/);
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  classification = { ...classification, channel: "wholesale" };
  await assert.rejects(repo.saveMissingPrice(input(), "72"), /changed/);
  assert.equal(released, 5);
  classification = { ...classification, channel: "fh_roasted" };
  const inclusion = {
    version: 1,
    brand: "dunn_brothers",
    shopDomain: "dunn-brothers-coffee.myshopify.com",
    orderId: order.id,
    mode: "exclude",
    reason: "Approved customer order",
    actor: { id: "72", name: "Admin", email: "admin@example.com" },
    savedAt: stamp,
  };
  order = { ...order, invoice_reporting: { salesInclusion: inclusion } };
  calls.length = 0;
  await assert.rejects(
    repo.saveMissingPrice(input(), "72"),
    /excluded from sales/,
  );
  assert(!calls.some((c) => c.sql.startsWith("UPDATE")));
  order = {
    ...order,
    invoice_reporting: { salesInclusion: { ...inclusion, mode: "include" } },
  };
  await repo.saveMissingPrice(input(), "72");
  assert.equal(calls.at(-1)!.sql, "COMMIT");
});
