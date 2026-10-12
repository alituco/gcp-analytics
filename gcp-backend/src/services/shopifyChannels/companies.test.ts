import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { SHOP_DOMAIN } from "../dbacSales/filters";

type Row = Record<string, unknown>;
type QueryCall = { sql: string; values?: unknown[] };

test("companies use existing account storage, scoped customer counts and audited assignments", async (t) => {
  const req = createRequire(__filename);
  const calls: QueryCall[] = [];
  let released = 0;
  let revision = 9;
  let accounts: Row[] = [];
  let bindings: Row[] = [];
  let overrides: Row[] = [];
  let evidence: Row[] = [];
  let lockError: Error | null = null;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("FOR UPDATE") && lockError) throw lockError;
      if (sql.includes("AS bindings"))
        return {
          rows: [{ revision, accounts, bindings, overrides, resolutions: [] }],
        };
      if (sql.includes("SELECT revision")) return { rows: [{ revision }] };
      if (sql.includes("FROM app_shopify_channels.accounts"))
        return { rows: accounts };
      if (sql.includes("FROM app_shopify_channels.customer_links"))
        return { rows: bindings };
      if (sql.includes("FROM app_shopify_channels.order_overrides"))
        return { rows: overrides };
      if (sql.includes("FROM serving.shopify_orders"))
        return { rows: evidence };
      return { rows: [] };
    },
    release: () => {
      released++;
    },
  };
  const dbId = req.resolve("../../config/db"),
    oldDb = req.cache[dbId];
  req.cache[dbId] = Object.assign(new Module(dbId), {
    exports: { pool: { connect: async () => client } },
    loaded: true,
  });
  const repoId = req.resolve("../../repositories/shopifyChannels.repo"),
    oldRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (oldDb) req.cache[dbId] = oldDb;
    else delete req.cache[dbId];
    if (oldRepo) req.cache[repoId] = oldRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/shopifyChannels.repo");
  const company = {
    id: "existing-company",
    name: "Coffee Mills",
    channel: "wholesale",
    requireReview: false,
    revision: 1,
    source: "admin",
  };
  const assignment = (overrides: Record<string, unknown> = {}) =>
    repo.validateAssignment({
      target: "account",
      name: "New Company",
      channel: "cpg",
      requireReview: false,
      reason: "Create a company",
      ...overrides,
    });
  const reset = () => {
    calls.length = 0;
    released = 0;
    revision = 9;
    accounts = [];
    bindings = [];
    overrides = [];
    evidence = [];
    lockError = null;
  };
  const writes = () =>
    calls.filter(({ sql }) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql));

  await t.test(
    "the company directory includes empty companies and shop-scoped linked-customer counts",
    async () => {
      reset();
      accounts = [
        { ...company, customerCount: 2 },
        { ...company, id: "empty-company", name: "Empty", customerCount: 0 },
      ];
      const result = await repo.getChannelAccounts();
      assert.equal(result.revision, 9);
      assert.deepEqual(result.accounts, accounts);
      const query = calls.find(({ sql }) => sql.includes('"customerCount"'));
      assert(query);
      assert.match(
        query.sql,
        /WHERE shop_domain=\$1 AND account_id IS NOT NULL/,
      );
      assert.match(
        query.sql,
        /l.shop_domain=a.shop_domain AND l.account_id=a.id/,
      );
      assert.match(query.sql, /WHERE a.shop_domain=\$1/);
      assert.deepEqual(query.values, [SHOP_DOMAIN]);
      assert(
        !calls.some(({ sql }) => /serving\.|shopify_identity\./.test(sql)),
      );
      assert.equal(
        calls[0].sql,
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      assert.equal(calls.at(-1)?.sql, "COMMIT");
      assert.equal(writes().length, 0);
      assert.equal(released, 1);
    },
  );

  await t.test(
    "creation normalizes whitespace and previews zero order impact without loading order history",
    async () => {
      reset();
      accounts = [company];
      const b = assignment({ name: "  New\t Company \n " });
      assert.equal(b.name, "New Company");
      const preview = await repo.previewAssignment(b);
      assert.equal(preview.affectedOrders, 0);
      assert.equal(preview.preservedOverrides, 0);
      assert.equal(preview.merchandiseValue, 0);
      assert.deepEqual(preview.moves, []);
      assert.match(preview.token, /^[a-f0-9]{64}$/);
      assert(
        !calls.some(({ sql }) => /serving\.|shopify_identity\./.test(sql)),
      );
      assert(
        !calls.some(({ sql }) => /customer_links|order_overrides/.test(sql)),
      );
      assert.equal(writes().length, 0);
      assert.equal(released, 1);
    },
  );

  await t.test(
    "saving an empty company creates only its account, revision and authenticated audit event",
    async () => {
      reset();
      const b = assignment();
      const preview = await repo.previewAssignment(b);
      calls.length = 0;
      const result = await repo.saveAssignment(
        b,
        preview.revision,
        preview.token,
        "72",
      );
      assert.equal(result.revision, 10);
      const decision = result.decision as Row;
      assert.equal(decision.name, "New Company");
      assert.equal(decision.channel, "cpg");
      assert.equal(decision.requireReview, false);
      assert.match(String(decision.id), /^[a-f0-9-]{36}$/);
      assert.equal(calls[0].sql, "BEGIN ISOLATION LEVEL REPEATABLE READ");
      const lockIndex = calls.findIndex(({ sql }) =>
        sql.includes("FOR UPDATE"),
      );
      const stateIndex = calls.findIndex(({ sql }) =>
        sql.includes("FROM app_shopify_channels.accounts"),
      );
      assert(lockIndex >= 0 && stateIndex > lockIndex);
      assert.deepEqual(calls[lockIndex].values, [SHOP_DOMAIN]);
      assert.equal(writes().length, 3);
      assert(
        !calls.some(({ sql }) => /serving\.|shopify_identity\./.test(sql)),
      );
      assert(
        !writes().some(({ sql }) => /customer_links|order_overrides/.test(sql)),
      );
      const audit = writes().find(({ sql }) =>
        sql.includes("app_shopify_channels.audit"),
      );
      assert(audit);
      assert.deepEqual(audit.values?.slice(0, 5), [
        SHOP_DOMAIN,
        10,
        "72",
        "account",
        "Create a company",
      ]);
      assert.equal(audit.values?.[5], "null");
      assert.deepEqual(JSON.parse(String(audit.values?.[6])), decision);
      assert.equal(calls.at(-1)?.sql, "COMMIT");
      assert.equal(released, 2);
    },
  );

  await t.test(
    "case and whitespace variants cannot create or rename another company",
    async () => {
      reset();
      accounts = [company, { ...company, id: "other-company", name: "Other" }];
      for (const b of [
        assignment({ name: " coffee   MILLS " }),
        assignment({ accountId: "other-company", name: " COFFEE\tMills " }),
      ]) {
        await assert.rejects(
          repo.previewAssignment(b),
          (e: unknown) => e instanceof repo.ChannelError && e.status === 409,
        );
      }
      assert.equal(writes().length, 0);
      const preview = await repo.previewAssignment(
        assignment({ accountId: company.id, name: " COFFEE\tMills " }),
      );
      assert.equal(preview.affectedOrders, 0);
    },
  );

  await t.test(
    "a duplicate introduced after preview is rejected again inside the locked save",
    async () => {
      reset();
      const b = assignment();
      const preview = await repo.previewAssignment(b);
      accounts = [{ ...company, name: " NEW\tcompany " }];
      calls.length = 0;
      await assert.rejects(
        repo.saveAssignment(b, preview.revision, preview.token, "72"),
        (e: unknown) => e instanceof repo.ChannelError && e.status === 409,
      );
      assert(calls.some(({ sql }) => sql.includes("FOR UPDATE")));
      assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      assert.equal(writes().length, 0);
    },
  );

  await t.test(
    "existing-company changes still preview affected orders and preserve order overrides",
    async () => {
      reset();
      accounts = [company];
      bindings = [
        {
          customerId: "gid://shopify/Customer/17",
          accountId: company.id,
          channel: null,
          requireReview: false,
          acceptedSignals: [],
          source: "admin",
        },
      ];
      overrides = [
        { orderId: "102", accountId: company.id, channel: "wholesale" },
      ];
      const order = {
        orderId: "101",
        orderNumber: "#101",
        date: "2026-10-12",
        customerId: bindings[0].customerId,
        identityPresent: true,
        customerName: "Customer",
        company: null,
        shipping: null,
        billing: null,
        customerTags: [],
        orderTags: [],
        productTitles: [],
        subtotal: "90",
        discounts: "10",
        net: "90",
        identityUpdated: "2026-10-12",
        financialUpdated: "2026-10-12",
      };
      evidence = [order, { ...order, orderId: "102", orderNumber: "#102" }];
      const preview = await repo.previewAssignment(
        assignment({
          accountId: company.id,
          name: company.name,
          channel: "cpg",
        }),
      );
      assert.equal(preview.affectedOrders, 1);
      assert.equal(preview.preservedOverrides, 1);
      assert.equal(preview.merchandiseValue, 100);
      assert.deepEqual(preview.moves, [
        { from: "wholesale", to: "cpg", orders: 1, value: 100 },
      ]);
      assert(
        calls.some(({ sql }) => sql.includes("FROM serving.shopify_orders")),
      );
    },
  );

  await t.test(
    "changed previews and concurrent revision conflicts rollback with no account or audit writes",
    async () => {
      for (const conflict of ["revision", "token", "concurrent"] as const) {
        reset();
        const b = assignment();
        const preview = await repo.previewAssignment(b);
        if (conflict === "revision") revision++;
        if (conflict === "concurrent")
          lockError = Object.assign(new Error("serialization failure"), {
            code: "40001",
          });
        calls.length = 0;
        await assert.rejects(
          repo.saveAssignment(
            b,
            preview.revision,
            conflict === "token" ? "0".repeat(64) : preview.token,
            "72",
          ),
          (e: unknown) => e instanceof repo.ChannelError && e.status === 409,
        );
        assert.equal(writes().length, 0);
        assert.equal(calls.at(-1)?.sql, "ROLLBACK");
        assert.equal(released, 2);
      }
    },
  );
});
