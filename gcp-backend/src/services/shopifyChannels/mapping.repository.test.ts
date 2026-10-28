import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { SHOP_DOMAIN } from "../dbacSales/filters";

type Row = Record<string, unknown>;
type Call = { sql: string; values?: unknown[] };

test("customer unlink previews the actual fallback and saves only the customer link with an audit", async (t) => {
  const req = createRequire(__filename);
  const calls: Call[] = [];
  const customerId = "gid://shopify/Customer/17";
  const otherCustomerId = "gid://shopify/Customer/18";
  const address = {
    address1: "100 Main St",
    zip: "55101",
    countryCodeV2: "US",
  };
  const company = {
    id: "company-one",
    name: "Company One",
    channel: "wholesale",
    requireReview: false,
    revision: 1,
    source: "admin",
  };
  const binding = {
    customerId,
    accountId: company.id,
    channel: null,
    requireReview: false,
    acceptedSignals: [],
    source: "admin",
  };
  const overrides = [{ orderId: "103", accountId: null, channel: "cpg" }];
  let bindings: Row[] = [binding];
  let revision = 9;
  let sharesAddress = false;
  const evidence = [
    {
      orderId: "101",
      orderNumber: "#101",
      date: "2026-09-20",
      customerId,
      identityPresent: true,
      customerName: "Buyer",
      company: null,
      shipping: address,
      billing: null,
      customerTags: [],
      orderTags: [],
      productTitles: ["Coffee"],
      subtotal: "100",
      discounts: "0",
      net: "100",
      identityUpdated: "2026-10-12",
      financialUpdated: "2026-10-12",
    },
    {
      orderId: "102",
      orderNumber: "#102",
      date: "2026-10-12",
      customerId,
      identityPresent: true,
      customerName: "Buyer",
      company: null,
      shipping: address,
      billing: null,
      customerTags: [],
      orderTags: [],
      productTitles: ["Coffee"],
      subtotal: "250",
      discounts: "0",
      net: "250",
      identityUpdated: "2026-10-12",
      financialUpdated: "2026-10-12",
    },
    {
      orderId: "103",
      orderNumber: "#103",
      date: "2026-10-12",
      customerId,
      identityPresent: true,
      customerName: "Buyer",
      company: null,
      shipping: address,
      billing: null,
      customerTags: [],
      orderTags: [],
      productTitles: ["Coffee"],
      subtotal: "20",
      discounts: "0",
      net: "20",
      identityUpdated: "2026-10-12",
      financialUpdated: "2026-10-12",
    },
  ];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("AS bindings"))
        return {
          rows: [
            {
              revision,
              accounts: [company],
              bindings,
              overrides,
              resolutions: [],
            },
          ],
        };
      if (sql.includes("FROM shopify_identity.customers"))
        return { rows: [{ entity_id: customerId }] };
      if (sql.includes("SELECT split_part(entity_id"))
        return { rows: evidence.map((order) => ({ id: order.orderId })) };
      if (sql.includes("JOIN app_shopify_channels.customer_links"))
        return {
          rows:
            values?.length === 2 && !sharesAddress
              ? []
              : [{ account_id: company.id, shipping: address, billing: null }],
        };
      if (sql.includes("FROM serving.shopify_orders"))
        return { rows: evidence };
      return { rows: [] };
    },
    release() {},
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
  const assignment = repo.validateAssignment({
    target: "customer",
    customerId,
    clear: true,
    reason: "  Customer no longer buys for this company  ",
  });
  const writes = () =>
    calls.filter(({ sql }) => /^(?:INSERT|UPDATE|DELETE)\b/.test(sql));

  await t.test(
    "a required reason is retained and preview does not mutate any data",
    async () => {
      assert.throws(
        () =>
          repo.validateAssignment({
            target: "customer",
            customerId,
            clear: true,
            reason: " ",
          }),
        repo.ChannelError,
      );
      assert.equal(
        assignment.reason,
        "Customer no longer buys for this company",
      );
      const preview = await repo.previewAssignment(assignment);
      assert.equal(preview.affectedOrders, 2);
      assert.equal(preview.preservedOverrides, 1);
      assert.equal(preview.merchandiseValue, 350);
      assert.deepEqual(preview.moves, [
        { from: "wholesale", to: "ecomm", orders: 2, value: 350 },
      ]);
      assert.equal(writes().length, 0);
      assert.deepEqual(bindings, [binding]);
      assert.equal(calls.at(-1)?.sql, "COMMIT");
    },
  );

  await t.test(
    "unlink deletes only this customer link and keeps individual order decisions and company records",
    async () => {
      calls.length = 0;
      const preview = await repo.previewAssignment(assignment);
      calls.length = 0;
      const saved = await repo.saveAssignment(
        assignment,
        preview.revision,
        preview.token,
        "72",
      );
      assert.deepEqual(saved, { revision: 10, decision: null });
      const mutations = writes();
      assert.equal(mutations.length, 3);
      assert.deepEqual(
        mutations.find(({ sql }) => sql.startsWith("DELETE"))?.values,
        [SHOP_DOMAIN, customerId],
      );
      assert(
        !mutations.some(({ sql }) =>
          /order_overrides|serving\.|accounts|review_resolutions/.test(sql),
        ),
      );
      const audit = mutations.find(({ sql }) =>
        sql.startsWith("INSERT INTO app_shopify_channels.audit"),
      );
      assert(audit);
      assert.deepEqual(audit.values?.slice(0, 5), [
        SHOP_DOMAIN,
        10,
        "72",
        "customer",
        assignment.reason,
      ]);
      assert.deepEqual(JSON.parse(String(audit.values?.[5])), binding);
      assert.equal(audit.values?.[6], "null");
      assert.equal(calls.at(-1)?.sql, "COMMIT");
    },
  );

  await t.test(
    "another linked customer's address still supports the historical suggestion after unlink",
    async () => {
      calls.length = 0;
      bindings = [binding, { ...binding, customerId: otherCustomerId }];
      sharesAddress = true;
      const preview = await repo.previewAssignment(assignment);
      assert.deepEqual(preview.moves, [
        { from: "wholesale", to: "unclassified", orders: 1, value: 100 },
        { from: "wholesale", to: "ecomm", orders: 1, value: 250 },
      ]);
      const addressRead = calls.find(({ sql }) =>
        sql.includes("l.customer_id<>$2"),
      );
      assert.deepEqual(addressRead?.values, [SHOP_DOMAIN, customerId]);
      assert.equal(writes().length, 0);
    },
  );

  await t.test(
    "changed revision, order details or fallback moves require a fresh preview before unlink",
    async () => {
      for (const change of ["revision", "order", "address"] as const) {
        revision = 9;
        sharesAddress = true;
        evidence[0].subtotal = "100";
        const preview = await repo.previewAssignment(assignment);
        if (change === "revision") revision++;
        if (change === "order") evidence[0].subtotal = "110";
        if (change === "address") sharesAddress = false;
        calls.length = 0;
        await assert.rejects(
          repo.saveAssignment(
            assignment,
            preview.revision,
            preview.token,
            "72",
          ),
          (error: unknown) =>
            error instanceof repo.ChannelError && error.status === 409,
        );
        assert.equal(writes().length, 0);
        assert.equal(calls.at(-1)?.sql, "ROLLBACK");
      }
    },
  );
});

test("mapping history scopes customers before limiting and resolves accounts without losing imported or deleted identities", async (t) => {
  const req = createRequire(__filename);
  const calls: Call[] = [];
  const events = [
    {
      id: "3",
      actor: "72",
      actorDetails: {
        id: "72",
        name: "Review Admin",
        email: "review@example.test",
      },
      before: { customerId: "gid://shopify/Customer/17" },
      after: null,
    },
    {
      id: "2",
      actor: "999",
      actorDetails: { id: "999", name: null, email: null },
    },
    {
      id: "1",
      actor: "workbook-import",
      actorDetails: { id: "workbook-import", name: null, email: null },
    },
  ];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return {
        rows: sql.includes("FROM app_shopify_channels.audit a") ? events : [],
      };
    },
    release() {},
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
  assert.equal(repo.validateAuditCustomerId(undefined), undefined);
  const id = "gid://shopify/Customer/17";
  assert.equal(repo.validateAuditCustomerId(id), id);
  for (const invalid of [
    null,
    17,
    [],
    "17",
    "",
    "gid://shopify/Order/17",
    "gid://shopify/Customer/17' OR TRUE",
    `gid://shopify/Customer/${"9".repeat(26)}`,
  ])
    assert.throws(
      () => repo.validateAuditCustomerId(invalid),
      repo.ChannelError,
    );
  assert.deepEqual(await repo.getChannelAudit(), events);
  let query = calls.find(({ sql }) =>
    sql.includes("FROM app_shopify_channels.audit a"),
  )!;
  assert.deepEqual(query.values, [SHOP_DOMAIN]);
  assert.match(query.sql, /LEFT JOIN public\.users u ON u\.id::text=a\.actor/);
  for (const name of ["full_name", "name", "first_name", "last_name"])
    assert(query.sql.includes(`to_jsonb(u)->>'${name}'`));
  assert.match(query.sql, /'id',a\.actor/);
  assert.match(query.sql, /'email',nullif\(btrim\(u\.email\),''\)/);
  calls.length = 0;
  await repo.getChannelAudit(id);
  query = calls.find(({ sql }) =>
    sql.includes("FROM app_shopify_channels.audit a"),
  )!;
  assert.deepEqual(query.values, [SHOP_DOMAIN, id]);
  assert.match(
    query.sql,
    /a\.before_value->>'customerId'=\$2 OR a\.after_value->>'customerId'=\$2/,
  );
  assert(query.sql.indexOf("customerId") < query.sql.indexOf("LIMIT 100"));
  assert(!calls.some(({ sql }) => /^(?:UPDATE|INSERT|DELETE)\b/.test(sql)));
});
