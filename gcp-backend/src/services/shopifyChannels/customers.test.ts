import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { BRAND, SHOP_DOMAIN } from "../dbacSales/filters";

type Row = Record<string, unknown>;
type QueryCall = { sql: string; values?: unknown[] };

test("customer lookup and order management validate identifiers and keep captured data scoped", async (t) => {
  const req = createRequire(__filename);
  const calls: QueryCall[] = [];
  const evidenceCalls: { client: unknown; ids: string[] }[] = [];
  const reviewCalls: {
    order: Row;
    items: Row[];
    classification: unknown;
    calendar: unknown;
  }[] = [];
  let released = 0;
  let queryRows: (sql: string, values?: unknown[]) => Row[] = () => [];
  let evidence: Row[] = [];
  const calendar = [{ year: 2026, number: 10 }];
  const channelState = { revision: 9 };
  const reviewResults = new Map<string, Row>();
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return { rows: queryRows(sql, values) };
    },
    release: () => {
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
  const replacements: [string, unknown][] = [
    ["../../config/db", { pool: { connect: async () => client } }],
    [
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError,
        loadChannelState: async (connection: unknown) => {
          assert.equal(connection, client);
          return channelState;
        },
        loadEvidence: async (connection: unknown, ids: string[]) => {
          evidenceCalls.push({ client: connection, ids });
          return evidence.filter((row) => ids.includes(String(row.orderId)));
        },
      },
    ],
    [
      "./classifier",
      {
        classify: (row: Row, state: unknown) => {
          assert.equal(state, channelState);
          return { channel: row.channel, customerId: row.customerId };
        },
      },
    ],
    [
      "../../repositories/dbacFiscalPeriods.repo",
      {
        readDbacFiscalPeriods: async (connection: unknown) => {
          assert.equal(connection, client);
          return calendar;
        },
      },
    ],
    [
      "../dbacSales/customerOrderReview",
      {
        buildCustomerOrderReview: (
          order: Row,
          items: Row[],
          classification: unknown,
          periods: unknown,
        ) => {
          reviewCalls.push({ order, items, classification, calendar: periods });
          const result = reviewResults.get(String(order.id));
          assert(result, "Only the requested customer's page may be reviewed");
          return result;
        },
      },
    ],
  ];
  for (const [name, value] of replacements) {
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
  const repoId = req.resolve("../../repositories/shopifyCustomers.repo"),
    previousRepo = req.cache[repoId];
  delete req.cache[repoId];
  t.after(() => {
    if (previousRepo) req.cache[repoId] = previousRepo;
    else delete req.cache[repoId];
  });
  const repo = req(
    repoId,
  ) as typeof import("../../repositories/shopifyCustomers.repo");
  const reset = () => {
    calls.length = 0;
    evidenceCalls.length = 0;
    reviewCalls.length = 0;
    reviewResults.clear();
    evidence = [];
    released = 0;
    queryRows = () => [];
  };
  const assertReadOnly = (ending = "COMMIT") => {
    assert.equal(
      calls[0].sql,
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    assert.equal(calls.at(-1)?.sql, ending);
    assert.equal(released, 1);
    assert(
      !calls.some(({ sql }) =>
        /^\s*(?:INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i.test(sql),
      ),
    );
  };
  const customer = {
    id: "gid://shopify/Customer/17",
    name: "Captured Customer",
    email: null,
    company: null,
    accountId: null,
    accountName: null,
    channel: null,
    requireReview: false,
    mapping: null,
    orderCount: 0,
    lastOrderDate: null,
  };

  await t.test(
    "numeric IDs and customer GIDs normalize without accepting order IDs or URLs",
    () => {
      assert.equal(repo.customerId(" 17 "), customer.id);
      assert.equal(repo.customerId(` ${customer.id} `), customer.id);
      assert.equal(
        repo.customerId("9".repeat(25)),
        `gid://shopify/Customer/${"9".repeat(25)}`,
      );
      for (const value of [
        undefined,
        null,
        17,
        [],
        "",
        " ",
        "-17",
        "1.7",
        "1e3",
        "17 OR 1=1",
        "9".repeat(26),
        "gid://shopify/Order/17",
        "https://example.test/customers/17",
        "gid://shopify/Customer/17/extra",
      ])
        assert.throws(() => repo.customerId(value), ChannelError);
      assert.equal(calls.length, 0);
    },
  );

  await t.test(
    "pagination has bounded positive integer defaults and rejects ambiguous values",
    () => {
      assert.deepEqual(repo.customerPage({}), { page: 1, pageSize: 20 });
      assert.deepEqual(repo.customerPage({ page: "10000", pageSize: "50" }), {
        page: 10000,
        pageSize: 50,
      });
      for (const value of [
        null,
        1,
        ["1"],
        "",
        "0",
        "-1",
        "1.5",
        "1e2",
        " 2",
        "9007199254740992",
      ])
        for (const key of ["page", "pageSize"])
          assert.throws(
            () => repo.customerPage({ [key]: value }),
            ChannelError,
          );
      assert.throws(() => repo.customerPage({ page: "10001" }), ChannelError);
      assert.throws(() => repo.customerPage({ pageSize: "51" }), ChannelError);
    },
  );

  await t.test(
    "search distinguishes empty search, exact IDs and literal text",
    () => {
      assert.deepEqual(repo.customerSearch(undefined), {
        kind: "empty",
        value: null,
      });
      assert.deepEqual(repo.customerSearch("   "), {
        kind: "empty",
        value: null,
      });
      assert.deepEqual(repo.customerSearch("#44596"), {
        kind: "order",
        value: "#44596",
      });
      assert.deepEqual(repo.customerSearch(" 17 "), {
        kind: "id",
        value: customer.id,
      });
      assert.deepEqual(repo.customerSearch(customer.id), {
        kind: "id",
        value: customer.id,
      });
      assert.deepEqual(repo.customerSearch(" Example "), {
        kind: "text",
        value: "%Example%",
      });
      assert.deepEqual(repo.customerSearch("A%_\\B"), {
        kind: "text",
        value: String.raw`%A\%\_\\B%`,
      });
      assert.equal(repo.customerSearch("x".repeat(200)).kind, "text");
      for (const value of [
        null,
        17,
        [],
        "x",
        "x".repeat(201),
        "gid://shopify/Order/17",
        "9".repeat(26),
      ])
        assert.throws(() => repo.customerSearch(value), ChannelError);
    },
  );

  await t.test(
    "company filters accept application text IDs and reject ambiguous input before reading",
    () => {
      reset();
      const uuid = "c3e12bb0-f5a4-4a0e-a2a7-f2b03f4e2215";
      assert.equal(repo.customerAccountId(undefined), null);
      assert.equal(repo.customerAccountId(uuid), uuid);
      assert.equal(repo.customerAccountId(" company-1 "), "company-1");
      for (const value of [
        null,
        1,
        [uuid],
        {},
        "",
        " ",
        "x".repeat(101),
        "id\u0000",
      ])
        assert.throws(
          () => repo.getCustomers("", { page: 1, pageSize: 20 }, "all", value),
          ChannelError,
        );
      assert.equal(calls.length, 0);
    },
  );

  await t.test(
    "company customer pages retain links without profiles and use the same scoped count and page",
    async () => {
      reset();
      const linked = {
        ...customer,
        name: customer.id,
        accountId: "company-1",
        accountName: "Company One",
        channel: "wholesale",
        mapping: {
          accountId: "company-1",
          channel: null,
          requireReview: false,
        },
      };
      queryRows = (sql) =>
        sql.startsWith("SELECT count(*)")
          ? [{ total: 3 }]
          : sql.startsWith("SELECT coalesce(c.entity_id")
            ? [linked]
            : [];
      const result = await repo.getCustomers(
        "",
        { page: 2, pageSize: 1 },
        "all",
        "company-1",
      );
      assert.deepEqual(result, {
        customers: [linked],
        total: 3,
        page: 2,
        pageSize: 1,
        hasMore: true,
      });
      const selects = calls.filter(({ sql }) => sql.startsWith("SELECT"));
      assert.equal(selects.length, 2);
      for (const { sql, values } of selects) {
        assert.match(sql, /FROM app_shopify_channels\.customer_links l/);
        assert.match(
          sql,
          /LEFT JOIN shopify_identity\.customers c ON c\.shop_domain=l\.shop_domain AND c\.entity_id=l\.customer_id/,
        );
        assert.match(
          sql,
          /a\.shop_domain=l\.shop_domain AND a\.id=l\.account_id/,
        );
        assert.match(sql, /WHERE l\.shop_domain=\$1/);
        assert.match(sql, /AND \(TRUE\) AND l\.account_id=\$3/);
        assert.deepEqual(values?.slice(0, 3), [
          SHOP_DOMAIN,
          BRAND,
          "company-1",
        ]);
      }
      assert.match(
        selects[1].sql,
        /coalesce\(c\.entity_id,l\.customer_id\) AS id/,
      );
      assert.match(
        selects[1].sql,
        /i\.shop_domain=l\.shop_domain AND i\.customer_id=coalesce\(c\.entity_id,l\.customer_id\)/,
      );
      assert.match(selects[1].sql, /LIMIT \$4 OFFSET \$5/);
      assert.deepEqual(selects[1].values, [
        SHOP_DOMAIN,
        BRAND,
        "company-1",
        1,
        1,
      ]);
      assertReadOnly();
    },
  );

  await t.test(
    "company scoping remains outside every search alternative and customer filter",
    async () => {
      for (const q of ["", "Example", customer.id, "#44596"])
        for (const filter of ["all", "mapped", "unmapped"]) {
          reset();
          queryRows = (sql) =>
            sql.startsWith("SELECT count(*)") ? [{ total: 0 }] : [];
          const account = "company' OR 1=1 --";
          await repo.getCustomers(
            q,
            { page: 1, pageSize: 20 },
            filter,
            account,
          );
          const selects = calls.filter(({ sql }) => sql.startsWith("SELECT"));
          const accountParameter = q === "" ? 3 : q === "Example" ? 4 : 5;
          for (const { sql, values } of selects) {
            assert(!sql.includes(account));
            assert.match(sql, /WHERE l\.shop_domain=\$1/);
            assert(sql.includes(`) AND l.account_id=$${accountParameter}`));
            assert.equal(values?.[accountParameter - 1], account);
          }
          if (q === customer.id) {
            assert.match(
              selects[0].sql,
              /coalesce\(c\.entity_id,l\.customer_id\)=\$3 OR EXISTS/,
            );
            assert.equal(selects[0].values?.[3], "#17");
          }
          assertReadOnly();
        }
    },
  );

  await t.test(
    "blank search lists only unmapped customers with bounded paging and shop-qualified joins",
    async () => {
      reset();
      const mapped = {
        ...customer,
        accountId: "account-1",
        mapping: {
          accountId: "account-1",
          channel: null,
          requireReview: false,
        },
      };
      queryRows = (sql) =>
        sql.startsWith("SELECT count(*)")
          ? [{ total: 5 }]
          : /SELECT c\.entity_id AS id/.test(sql)
            ? [mapped]
            : [];
      const result = await repo.getCustomers("", { page: 2, pageSize: 2 });
      assert.deepEqual(result, {
        customers: [mapped],
        total: 5,
        page: 2,
        pageSize: 2,
        hasMore: true,
      });
      const selects = calls.filter(({ sql }) =>
        sql.includes("FROM shopify_identity.customers c"),
      );
      assert.equal(selects.length, 2);
      for (const { sql } of selects) {
        assert.match(sql, /WHERE c\.shop_domain=\$1/);
        assert.match(sql, /l\.customer_id IS NULL/);
        assert.match(
          sql,
          /l\.shop_domain=c\.shop_domain AND l\.customer_id=c\.entity_id/,
        );
        assert.match(
          sql,
          /a\.shop_domain=l\.shop_domain AND a\.id=l\.account_id/,
        );
      }
      assert.deepEqual(selects[0].values, [SHOP_DOMAIN, BRAND]);
      assert.deepEqual(selects[1].values, [SHOP_DOMAIN, BRAND, 2, 2]);
      assert.match(
        selects[1].sql,
        /stats\.shop_domain=c\.shop_domain AND stats\.customer_id=c\.entity_id/,
      );
      assert.match(selects[1].sql, /o\.shop_domain=i\.shop_domain/);
      assert.match(selects[1].sql, /o\.brand_id=\$2/);
      assert.match(selects[1].sql, /o\.is_test IS NOT TRUE/);
      assert.match(selects[1].sql, /GROUP BY i\.shop_domain,i\.customer_id/);
      assert.match(selects[1].sql, /WITH customer_order_stats AS MATERIALIZED/);
      assert.match(
        selects[1].sql,
        /coalesce\(stats\."orderCount",0\)::integer AS "orderCount"/,
      );
      assert.match(
        selects[1].sql,
        /ORDER BY stats\."lastOrderDate"::date DESC NULLS LAST,lower\(coalesce\(c\.payload->>'displayName',c\.entity_id\)\),c\.entity_id/,
      );
      assert(!selects[1].sql.includes("LATERAL"));
      assert.match(selects[1].sql, /LIMIT \$3 OFFSET \$4/);
      assertReadOnly();
    },
  );

  await t.test(
    "exact captured customer lookup includes an unmapped profile with zero orders",
    async () => {
      reset();
      queryRows = (sql) =>
        sql.startsWith("SELECT count(*)")
          ? [{ total: 1 }]
          : sql.startsWith("SELECT c.entity_id")
            ? [customer]
            : [];
      const result = await repo.getCustomers("17", { page: 1, pageSize: 20 });
      assert.deepEqual(result.customers, [customer]);
      assert.equal(result.total, 1);
      assert.equal(result.hasMore, false);
      const selects = calls.filter(({ sql }) =>
        sql.includes("FROM shopify_identity.customers c"),
      );
      for (const { sql, values } of selects) {
        assert.match(sql, /c\.entity_id=\$3/);
        assert.match(sql, /o\.order_name=\$4/);
        assert(!sql.includes("l.customer_id IS NOT NULL"));
        assert.deepEqual(values?.slice(0, 3), [
          SHOP_DOMAIN,
          BRAND,
          customer.id,
        ]);
      }
      assert.match(selects[1].sql, /LEFT JOIN LATERAL/);
      assert.match(
        selects[1].sql,
        /coalesce\(stats\."orderCount",0\)::integer AS "orderCount"/,
      );
      assertReadOnly();
    },
  );

  await t.test(
    "text searches escape wildcards and remain query parameters",
    async () => {
      reset();
      queryRows = (sql) =>
        sql.startsWith("SELECT count(*)") ? [{ total: 0 }] : [];
      const query = "A%_\\B' OR 1=1 --";
      const result = await repo.getCustomers(query, { page: 1, pageSize: 20 });
      assert.deepEqual(result.customers, []);
      assert.equal(result.hasMore, false);
      for (const { sql, values } of calls.filter(({ sql }) =>
        sql.includes("FROM shopify_identity.customers c"),
      )) {
        assert.match(sql, /ILIKE \$3/);
        assert(!sql.includes(query));
        assert.equal(values?.[2], String.raw`%A\%\_\\B' OR 1=1 --%`);
      }
      assertReadOnly();
    },
  );

  await t.test(
    "mapped filter and order lookup use bounded shop-qualified queries",
    async () => {
      reset();
      queryRows = (sql) =>
        sql.startsWith("SELECT count(*)") ? [{ total: 0 }] : [];
      await repo.getCustomers("", { page: 1, pageSize: 20 }, "mapped");
      assert(
        calls.some(({ sql }) => sql.includes("l.customer_id IS NOT NULL")),
      );
      reset();
      queryRows = (sql) =>
        sql.startsWith("SELECT count(*)") ? [{ total: 0 }] : [];
      await repo.getCustomers("#44596", { page: 1, pageSize: 20 });
      const selects = calls.filter(({ sql }) =>
        sql.includes("FROM shopify_identity.customers c"),
      );
      for (const { sql, values } of selects) {
        assert.match(sql, /EXISTS/);
        assert.match(sql, /i\.customer_id=c\.entity_id/);
        assert.match(sql, /o\.brand_id=\$2/);
        assert.match(sql, /o\.order_name=\$4/);
        assert.equal(values?.[3], "#44596");
        assert(!sql.includes("AND l.customer_id IS NULL"));
      }
      assertReadOnly();
      assert.throws(
        () => repo.getCustomers("", { page: 1, pageSize: 20 }, "invalid"),
        ChannelError,
      );
    },
  );

  await t.test(
    "customer order pages retain exclusions and pair each receipt only with its own items and identity",
    async () => {
      reset();
      const orders = [
        {
          id: "202",
          name: "#202",
          date: "2026-10-08",
          invoice_reporting: { salesInclusion: { mode: "exclude" } },
        },
        {
          id: "201",
          name: "#201",
          date: "2026-10-07",
          invoice_reporting: null,
        },
      ];
      evidence = orders.map((order) => ({
        orderId: order.id,
        customerId: customer.id,
        channel: "wholesale",
      }));
      evidence.push({
        orderId: "999",
        customerId: "gid://shopify/Customer/99",
        channel: "cpg",
      });
      const items = [
        { order_id: "202", line_id: "a" },
        { order_id: "201", line_id: "b" },
      ];
      for (const order of orders) {
        const excluded = order.id === "202";
        reviewResults.set(order.id, {
          order: {
            id: order.id,
            number: order.name,
            date: order.date,
            channel: "wholesale",
            currency: "USD",
            recordedSales: 50,
            currentSales: excluded ? 0 : 50,
            shopifyUrl: null,
          },
          state: { state: excluded ? "excluded" : "included", stale: false },
          reviewSource: excluded ? "customer" : "automatic",
          decision: excluded
            ? {
                reason: "Duplicate receipt",
                actor: { id: "72", name: null, email: null },
                savedAt: "2026-10-09T00:00:00Z",
              }
            : null,
        });
      }
      queryRows = (sql) => {
        if (sql.startsWith("SELECT c.entity_id"))
          return [{ ...customer, orderCount: 5 }];
        if (sql.startsWith("SELECT o.order_id")) return orders;
        if (sql.includes("FROM serving.shopify_order_items")) return items;
        return [];
      };
      const result = await repo.getCustomerOrders(customer.id, {
        page: 2,
        pageSize: 2,
      });
      assert.equal(result.total, 5);
      assert.equal(result.hasMore, true);
      assert.deepEqual(
        result.orders.map((order) => order.id),
        ["202", "201"],
      );
      assert.equal(result.orders[0].recordedSales, 50);
      assert.equal(result.orders[0].countedSales, 0);
      assert.equal(result.orders[0].reason, "Duplicate receipt");
      assert.equal(result.orders[1].countedSales, 50);
      assert.equal(result.orders[1].reason, null);
      const orderQuery = calls.find(({ sql }) =>
        sql.startsWith("SELECT o.order_id"),
      )!;
      assert.deepEqual(orderQuery.values, [
        SHOP_DOMAIN,
        BRAND,
        customer.id,
        2,
        2,
      ]);
      assert.match(
        orderQuery.sql,
        /o\.shop_domain=i\.shop_domain AND o\.order_id=split_part\(i\.entity_id,'\/',5\)/,
      );
      assert.match(
        orderQuery.sql,
        /WHERE i\.shop_domain=\$1 AND i\.customer_id=\$3 AND o\.brand_id=\$2 AND o\.is_test IS NOT TRUE/,
      );
      assert.match(
        orderQuery.sql,
        /ORDER BY o\.order_date DESC,o\.order_id DESC LIMIT \$4 OFFSET \$5/,
      );
      assert(!orderQuery.sql.split("WHERE")[1].includes("invoice_reporting"));
      assert.deepEqual(evidenceCalls, [{ client, ids: ["202", "201"] }]);
      const itemQuery = calls.find(({ sql }) =>
        sql.includes("FROM serving.shopify_order_items"),
      )!;
      assert.deepEqual(itemQuery.values, [BRAND, SHOP_DOMAIN, ["202", "201"]]);
      assert.match(
        itemQuery.sql,
        /WHERE brand_id=\$1 AND shop_domain=\$2 AND order_id=ANY\(\$3::text\[\]\)/,
      );
      assert.equal(reviewCalls.length, 2);
      for (const [index, call] of reviewCalls.entries()) {
        assert.equal(call.order, orders[index]);
        assert.deepEqual(call.items, [items[index]]);
        assert.deepEqual(call.classification, {
          channel: "wholesale",
          customerId: customer.id,
        });
        assert.equal(call.calendar, calendar);
      }
      assertReadOnly();
    },
  );

  await t.test(
    "a captured customer with no orders gets an empty usable page",
    async () => {
      reset();
      queryRows = (sql) =>
        sql.startsWith("SELECT c.entity_id") ? [customer] : [];
      const result = await repo.getCustomerOrders(customer.id, {
        page: 1,
        pageSize: 20,
      });
      assert.deepEqual(result, {
        customer,
        orders: [],
        total: 0,
        page: 1,
        pageSize: 20,
        hasMore: false,
      });
      assert.equal(reviewCalls.length, 0);
      assert(
        !calls.some(({ sql }) =>
          sql.includes("FROM serving.shopify_order_items"),
        ),
      );
      assertReadOnly();
    },
  );

  await t.test(
    "an unknown customer rolls back without looking up another customer's orders",
    async () => {
      reset();
      await assert.rejects(
        repo.getCustomerOrders(customer.id, { page: 1, pageSize: 20 }),
        (error: unknown) =>
          error instanceof ChannelError && error.status === 404,
      );
      const lookup = calls.find(({ sql }) =>
        sql.startsWith("SELECT c.entity_id"),
      )!;
      assert.deepEqual(lookup.values, [SHOP_DOMAIN, BRAND, customer.id]);
      assert.match(lookup.sql, /WHERE c\.shop_domain=\$1 AND c\.entity_id=\$3/);
      assert(!calls.some(({ sql }) => sql.startsWith("SELECT o.order_id")));
      assert.equal(evidenceCalls.length, 0);
      assertReadOnly("ROLLBACK");
    },
  );

  await t.test(
    "missing private schema returns an unavailable error and releases the connection",
    async () => {
      reset();
      queryRows = (sql) => {
        if (sql.startsWith("SELECT"))
          throw Object.assign(new Error("private schema unavailable"), {
            code: "42501",
          });
        return [];
      };
      await assert.rejects(
        repo.getCustomers("", { page: 1, pageSize: 20 }),
        (error: unknown) =>
          error instanceof ChannelError && error.status === 503,
      );
      assertReadOnly("ROLLBACK");
    },
  );
});
