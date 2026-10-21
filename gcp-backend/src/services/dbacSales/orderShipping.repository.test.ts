import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import {
  classify,
  type State,
  type Evidence,
} from "../shopifyChannels/classifier";
import type { OrderRow } from "./summary";

const stamp = "2026-10-08T12:00:00Z";
const actor = { id: "72", name: "Review Admin", email: "review@example.test" };
test("shipping preview/save are scoped, audited, atomic, stale-guarded and preserve every other order decision", async (t) => {
  const req = createRequire(__filename),
    calls: { sql: string; values?: unknown[] }[] = [];
  const events = [
    {
      sale_id: "gid://shopify/Sale/1",
      agreement_id: "gid://shopify/SalesAgreement/1",
      happened_at: "2026-09-10T12:00:00Z",
      agreement_reason: "ORDER",
      action_type: "ORDER",
      line_type: "PRODUCT",
      line_item_id: "10",
      quantity: 1,
      currency: "USD",
      total_amount: "100.00",
      tax_amount: "0.00",
      discount_before_tax: "0.00",
      discount_after_tax: "0.00",
    },
  ];
  let order = {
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
      event_count: 1,
      agreement_count: 1,
      events,
    },
    invoice_reporting: {
      pricingDecision: { retained: true },
      merchandiseResolution: { retained: true },
      retainedEvidence: "Keep this",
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
    accounts: new Map(),
    bindings: new Map(),
    overrides: new Map(),
    resolutions: new Map(),
    addressAccounts: new Map(),
  };
  let classification = classify(evidence, state),
    failAudit = false,
    serialFailure = false;
  let staged: unknown,
    revision = 7;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.startsWith("BEGIN")) staged = undefined;
      if (sql.includes("SELECT revision")) {
        if (serialFailure)
          throw Object.assign(new Error("Concurrent transaction"), {
            code: "40001",
          });
        return { rows: [{ revision }] };
      }
      if (sql.includes("FROM serving.shopify_orders"))
        return { rows: values?.[2] === order.id ? [order] : [] };
      if (
        sql.includes("FROM serving.shopify_order_items") ||
        sql.includes("FROM app_shopify_channels.audit")
      )
        return { rows: [] };
      if (sql.startsWith("UPDATE serving.shopify_orders"))
        staged = JSON.parse(String(values![0]));
      if (sql.startsWith("INSERT INTO app_shopify_channels.audit") && failAudit)
        throw new Error("Audit failed");
      if (sql === "COMMIT" && staged) {
        order = { ...order, invoice_reporting: staged };
        revision++;
      }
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
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError,
        classifyOrders: async () => new Map([[order.id, classification]]),
      },
    ],
    [
      "../../repositories/dbacFiscalPeriods.repo",
      {
        readDbacFiscalPeriods: async () => [
          {
            key: "2026-P9",
            year: 2026,
            number: 9,
            start: "2026-09-07",
            end: "2026-10-04",
          },
        ],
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
  const repoId = req.resolve("../../repositories/dbacOrderShipping.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/dbacOrderShipping.repo");
  const input = async (extra: Record<string, unknown> = {}) =>
    repo.validateOrderShipping({
      orderId: order.id,
      expectedToken: (await repo.getOrderShipping(order.id)).expectedToken,
      mode: "manual",
      amount: "15.00",
      reason: "Correct invoice shipping",
      source: "Invoice 42",
      actor: { id: "forged" },
      ...extra,
    });
  const writes = () =>
    calls.filter(({ sql }) => /^(?:UPDATE|INSERT|DELETE)\b/.test(sql));
  await t.test(
    "input requires a valid order, preview evidence, nonnegative decimal amount and reason",
    async () => {
      const base = await input();
      for (const invalid of [
        {},
        { ...base, orderId: "123 OR TRUE" },
        { ...base, expectedToken: "bad" },
        { ...base, mode: "include" },
        { ...base, amount: "-1.00" },
        { ...base, amount: "1e3" },
        { ...base, amount: "15" },
        { ...base, amount: "100000000.00" },
        { ...base, reason: " " },
        { ...base, source: "a".repeat(251) },
      ])
        assert.throws(() => repo.validateOrderShipping(invalid), ChannelError);
      assert.throws(
        () => repo.validateOrderShipping(base, true),
        /Preview shipping/,
      );
      assert.equal((base as Record<string, unknown>).actor, undefined);
    },
  );
  await t.test(
    "GET and preview are read-only and preview shows authoritative original-date shipping",
    async () => {
      calls.length = 0;
      await repo.getOrderShipping(order.id);
      const history = calls.find(({ sql }) =>
        sql.includes("FROM app_shopify_channels.audit"),
      )!;
      assert.deepEqual(history.values, [
        "dunn-brothers-coffee.myshopify.com",
        order.id,
      ]);
      assert.match(
        history.sql,
        /ORDER BY a\.id DESC LIMIT 1001/,
        "History must sort numeric audit IDs, not the selected text alias (99 before 100)",
      );
      assert.equal(writes().length, 0);
      const draft = await input();
      calls.length = 0;
      const preview = await repo.previewOrderShipping(draft);
      assert.equal(preview.shipping.before.originalInitial, 0);
      assert.equal(preview.shipping.after.initialAmount, 15);
      assert.deepEqual(preview.sales, { before: 100, after: 115 });
      assert.equal(preview.impacts[0].afterShipping, 15);
      assert.equal(writes().length, 0);
      assert.equal(
        calls[0].sql,
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
    },
  );
  await t.test(
    "save changes only reporting, revision and audit; default restores original reporting exactly",
    async () => {
      const before = structuredClone(order);
      const draft = await input(),
        preview = await repo.previewOrderShipping(draft);
      calls.length = 0;
      await repo.saveOrderShipping(
        repo.validateOrderShipping(
          { ...draft, previewToken: preview.previewToken },
          true,
        ),
        actor,
      );
      assert.deepEqual(order.financial_history, before.financial_history);
      const reporting = order.invoice_reporting as Record<string, unknown>,
        old = before.invoice_reporting as Record<string, unknown>;
      for (const key of Object.keys(old))
        assert.deepEqual(reporting[key], old[key]);
      assert.deepEqual(
        (reporting.shippingDecision as { actor: unknown }).actor,
        actor,
      );
      const update = calls.find(({ sql }) =>
        sql.startsWith("UPDATE serving.shopify_orders"),
      )!;
      assert.deepEqual(update.values?.slice(1), [
        "dunn_brothers",
        "dunn-brothers-coffee.myshopify.com",
        "123",
      ]);
      assert(
        !writes().some(({ sql }) =>
          /customer_links|order_overrides|accounts/.test(sql),
        ),
      );
      assert.equal(writes().length, 3);
      const audit = calls.find(({ sql }) =>
        sql.startsWith("INSERT INTO app_shopify_channels.audit"),
      )!;
      assert.equal(audit.values?.[2], actor.id);
      assert.equal(audit.values?.[3], "order_shipping");
      assert.deepEqual(JSON.parse(String(audit.values?.[6])).actor, actor);
      assert.equal(JSON.parse(String(audit.values?.[6])).source, "Invoice 42");
      const restore = await input({ mode: "default" }),
        restored = await repo.previewOrderShipping(restore);
      await repo.saveOrderShipping(
        repo.validateOrderShipping(
          { ...restore, previewToken: restored.previewToken },
          true,
        ),
        actor,
      );
      assert.deepEqual(order, before);
    },
  );
  await t.test(
    "changed input, customer channel or ledger reject stale saves without writes",
    async () => {
      for (const changed of ["input", "classification", "ledger"] as const) {
        const draft = await input(),
          preview = await repo.previewOrderShipping(draft);
        const next = { ...draft, previewToken: preview.previewToken };
        if (changed === "input") next.amount = "20.00";
        if (changed === "classification")
          classification = { ...classification, channel: "wholesale" };
        if (changed === "ledger")
          order = { ...order, payment_status: "refunded" };
        calls.length = 0;
        await assert.rejects(
          repo.saveOrderShipping(repo.validateOrderShipping(next, true), actor),
          (error: unknown) =>
            error instanceof ChannelError && error.status === 409,
        );
        assert.equal(writes().length, 0);
      }
    },
  );
  await t.test(
    "audit and serialization failures roll back, and incomplete history never saves a guessed charge",
    async () => {
      const draft = await input(),
        preview = await repo.previewOrderShipping(draft);
      const save = repo.validateOrderShipping(
        { ...draft, previewToken: preview.previewToken },
        true,
      );
      const before = structuredClone(order);
      failAudit = true;
      await assert.rejects(repo.saveOrderShipping(save, actor), /Audit failed/);
      assert.deepEqual(order, before);
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      failAudit = false;
      serialFailure = true;
      await assert.rejects(
        repo.saveOrderShipping(save, actor),
        (error: unknown) =>
          error instanceof ChannelError && error.status === 409,
      );
      serialFailure = false;
      order = { ...order, financial_history_version: null };
      const incomplete = await input();
      calls.length = 0;
      await assert.rejects(
        repo.previewOrderShipping(incomplete),
        /Complete financial history/,
      );
      assert.equal(writes().length, 0);
      assert.equal((await repo.getOrderShipping(order.id)).canAdjust, false);
    },
  );
});
