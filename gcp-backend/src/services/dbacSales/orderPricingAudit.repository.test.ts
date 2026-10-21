import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { BRAND, SHOP_DOMAIN } from "./filters";
import type { OrderRow } from "./summary";

test("pricing audit reads are order scoped, bounded, attributed and snapshot consistent without writing", async (t) => {
  const req = createRequire(__filename);
  const stamp = "2026-10-20T05:15:00Z";
  const order = {
    id: "123",
    currency: "USD",
    invoice_reporting: {},
  } as OrderRow;
  type AuditRow = {
    id: string;
    actor: string | null;
    savedAt: string;
    source: string;
    before: unknown;
    after: unknown;
  };
  const calls: { sql: string; values?: unknown[] }[] = [];
  const users = [
    { id: "72", name: "Review Admin", email: "admin@example.test" },
  ];
  let currentReporting: unknown = {},
    auditRows: AuditRow[] = [],
    currentExists = true,
    auditFailure = false,
    releases = 0;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("FROM serving.shopify_orders"))
        return {
          rows: currentExists ? [{ invoice_reporting: currentReporting }] : [],
        };
      if (sql.includes("FROM app_shopify_channels.audit")) {
        if (auditFailure) throw new Error("History unavailable");
        return { rows: auditRows };
      }
      if (sql.includes("FROM public.users")) return { rows: users };
      return { rows: [] };
    },
    release() {
      releases++;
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
    ["../../repositories/shopifyChannels.repo", { ChannelError }],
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
  const repoId = req.resolve("../../repositories/dbacOrderPricingAudit.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const { readOrderPricingAudit } = req(
    repoId,
  ) as typeof import("../../repositories/dbacOrderPricingAudit.repo");
  const reset = (reporting: unknown = {}) => {
    order.invoice_reporting = structuredClone(reporting);
    currentReporting = structuredClone(reporting);
    currentExists = true;
    auditFailure = false;
    auditRows = [];
    calls.length = 0;
  };
  const audit = (
    id: string,
    actor: string | null,
    before: unknown,
    after: unknown,
  ): AuditRow => ({
    id,
    actor,
    savedAt: stamp,
    source: `Confirmed invoice ${id}`,
    before,
    after,
  });
  const assertReadOnly = () => {
    assert.equal(
      calls[0].sql,
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    assert(!calls.some(({ sql }) => /^(?:UPDATE|INSERT|DELETE)\b/.test(sql)));
  };

  await t.test(
    "manual, discount, reset and legacy changes keep their amounts, currencies, sources and actor identities",
    async () => {
      reset();
      const keep = {
        pricingDecision: { mode: "keep_discount", currency: "USD" },
      };
      const manual = {
        pricingDecision: {
          mode: "manual_amount",
          amount: "100.00",
          currency: "USD",
        },
      };
      auditRows = [
        audit("5", "72", manual, {}),
        audit("4", "deleted-user", keep, manual),
        audit("3", null, null, keep),
        audit(
          "2",
          "workbook-import",
          {},
          { merchandiseResolution: { amount: "40.00", currency: "CAD" } },
        ),
        audit(
          "1",
          "72",
          { pricingDecision: { mode: "unexpected" } },
          { pricingDecision: [] },
        ),
      ];
      const beforeReleases = releases;
      const result = await readOrderPricingAudit(order);
      assert.deepEqual(result.pricingSavedBy, users[0]);
      assert.equal(result.pricingSavedAt, stamp);
      assert.deepEqual(
        result.pricingHistory.map(({ before, after }) => ({ before, after })),
        [
          {
            before: {
              mode: "manual_amount",
              amount: "100.00",
              currency: "USD",
            },
            after: { mode: "default" },
          },
          {
            before: { mode: "keep_discount", currency: "USD" },
            after: { mode: "manual_amount", amount: "100.00", currency: "USD" },
          },
          {
            before: { mode: "default" },
            after: { mode: "keep_discount", currency: "USD" },
          },
          {
            before: { mode: "default" },
            after: { mode: "manual_amount", amount: "40.00", currency: "CAD" },
          },
          { before: { mode: "unavailable" }, after: { mode: "unavailable" } },
        ],
      );
      assert.deepEqual(
        result.pricingHistory.map(({ actor }) => actor),
        [
          users[0],
          { id: "deleted-user", name: null, email: null },
          { id: "unknown", name: null, email: null },
          { id: "workbook-import", name: null, email: null },
          users[0],
        ],
      );
      assert.equal(result.pricingHistory[1].source, "Confirmed invoice 4");
      assert.equal(result.pricingHistoryHasMore, false);
      const orderRead = calls.find(({ sql }) =>
        sql.includes("FROM serving.shopify_orders"),
      )!;
      assert.deepEqual(orderRead.values, [BRAND, SHOP_DOMAIN, order.id]);
      assert.match(
        orderRead.sql,
        /brand_id=\$1 AND shop_domain=\$2 AND order_id=\$3/,
      );
      const historyRead = calls.find(({ sql }) =>
        sql.includes("FROM app_shopify_channels.audit"),
      )!;
      assert.deepEqual(historyRead.values, [SHOP_DOMAIN, order.id]);
      assert.match(
        historyRead.sql,
        /action IN \('order_pricing','missing_merchandise_price'\)/,
      );
      assert.match(
        historyRead.sql,
        /a\.before_value->>'orderId'=\$2 OR a\.after_value->>'orderId'=\$2/,
      );
      assert.match(
        historyRead.sql,
        /ORDER BY a\.id DESC LIMIT 51/,
        "Sort the numeric audit column, not the selected text ID alias",
      );
      assert.equal(calls.at(-1)?.sql, "COMMIT");
      assert.equal(releases, beforeReleases + 1);
      assertReadOnly();
    },
  );

  await t.test(
    "the 51st row is only a more-history sentinel and its actor is not loaded",
    async () => {
      reset();
      auditRows = Array.from({ length: 51 }, (_, i) =>
        audit(String(51 - i), i === 50 ? "hidden-actor" : "72", {}, {}),
      );
      const result = await readOrderPricingAudit(order);
      assert.equal(result.pricingHistory.length, 50);
      assert.equal(result.pricingHistory[0].id, "51");
      assert.equal(result.pricingHistory.at(-1)?.id, "2");
      assert.equal(result.pricingHistoryHasMore, true);
      const userRead = calls.find(({ sql }) =>
        sql.includes("FROM public.users"),
      )!;
      assert.deepEqual(userRead.values, [["72"]]);
      assert.match(userRead.sql, /u.id::text=ANY\(\$1::text\[\]\)/);
      assertReadOnly();
    },
  );

  await t.test(
    "stored manual decisions and legacy imports retain saver and save time with no audit history",
    async () => {
      for (const key of ["pricingDecision", "merchandiseResolution"]) {
        reset({
          [key]: {
            mode: "manual_amount",
            amount: "100.00",
            currency: "USD",
            actor: "import-service",
            savedAt: stamp,
          },
        });
        const result = await readOrderPricingAudit(order);
        assert.deepEqual(result.pricingSavedBy, {
          id: "import-service",
          name: null,
          email: null,
        });
        assert.equal(result.pricingSavedAt, stamp);
        assert.deepEqual(result.pricingHistory, []);
        assert.equal(result.pricingHistoryHasMore, false);
        assert.deepEqual(
          calls.find(({ sql }) => sql.includes("FROM public.users"))?.values,
          [["import-service"]],
        );
        assertReadOnly();
      }
      reset();
      const empty = await readOrderPricingAudit(order);
      assert.equal(empty.pricingSavedBy, null);
      assert.equal(empty.pricingSavedAt, null);
      assert(!calls.some(({ sql }) => sql.includes("FROM public.users")));
    },
  );

  await t.test(
    "concurrent pricing or legacy resolution changes fail with 409 before reading history",
    async () => {
      for (const key of ["pricingDecision", "merchandiseResolution"]) {
        reset({ [key]: { mode: "manual_amount", amount: "100.00" } });
        currentReporting = {
          [key]: { mode: "manual_amount", amount: "200.00" },
        };
        const beforeReleases = releases;
        await assert.rejects(
          readOrderPricingAudit(order),
          (error: unknown) =>
            error instanceof ChannelError && error.status === 409,
        );
        assert(
          !calls.some(({ sql }) =>
            sql.includes("FROM app_shopify_channels.audit"),
          ),
        );
        assert.equal(calls.at(-1)?.sql, "ROLLBACK");
        assert.equal(releases, beforeReleases + 1);
        assertReadOnly();
      }
      reset();
      currentExists = false;
      await assert.rejects(
        readOrderPricingAudit(order),
        (error: unknown) =>
          error instanceof ChannelError && error.status === 409,
      );
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
    },
  );

  await t.test(
    "JSONB key ordering and unrelated order metadata do not look like a concurrent pricing change",
    async () => {
      reset({
        pricingDecision: {
          mode: "manual_amount",
          amount: "100.00",
          actor: "72",
        },
      });
      currentReporting = {
        shippingDecision: { amount: "5.00" },
        pricingDecision: {
          actor: "72",
          amount: "100.00",
          mode: "manual_amount",
        },
      };
      assert.equal(
        (await readOrderPricingAudit(order)).pricingSavedBy?.id,
        "72",
      );
      assert.equal(calls.at(-1)?.sql, "COMMIT");
      assertReadOnly();
    },
  );

  await t.test(
    "query errors roll back and release the read-only connection",
    async () => {
      reset();
      auditFailure = true;
      const beforeReleases = releases;
      await assert.rejects(readOrderPricingAudit(order), /History unavailable/);
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      assert.equal(releases, beforeReleases + 1);
      assertReadOnly();
    },
  );
});
