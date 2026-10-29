import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import express from "express";
import type { AddressInfo } from "node:net";
test("every category read and write requires the appropriate DBAC capability", async (t) => {
  const req = createRequire(__filename);
  let signedIn = true,
    role = "admin",
    brand = true,
    capability = false,
    manage = false,
    calls = 0;
  const actors: string[] = [];
  const workbookActors: unknown[] = [];
  const ongoingActors: unknown[] = [];
  const customerQueries: unknown[][] = [];
  const auditCustomerIds: unknown[] = [];
  const pricingOrderIds: unknown[] = [];
  const pricingListOptions: unknown[] = [];
  let pricingLists = 0;
  const replacements: [string, unknown][] = [
    [
      "../../repositories/dbacOngoingReview.repo",
      {
        getOngoingReview: async () => ({ periods: [] }),
        getOngoingOrderReview: async () => ({ order: {} }),
        validateOngoingOrderId: (value: unknown) => value,
        validateOngoingReview: (value: unknown) => value,
        saveOngoingOrderReview: async (_value: unknown, actor: unknown) => {
          ongoingActors.push(actor);
          return { saved: true };
        },
      },
    ],
    [
      "../../repositories/shopifyCustomers.repo",
      {
        customerId: (v: unknown) => v,
        customerPage: () => ({ page: 1, pageSize: 20 }),
        getCustomers: async (...args: unknown[]) => {
          customerQueries.push(args);
          return { customers: [] };
        },
        getCustomerOrders: async () => ({ orders: [] }),
      },
    ],
    [
      "../../repositories/dbacWorkbookReview.repo",
      {
        getWorkbookReview: async () => ({ order: {} }),
        validateWorkbookOrderId: (v: unknown) => v,
        validateWorkbookReview: (v: unknown) => v,
        saveWorkbookReview: async (_v: unknown, actor: unknown) => {
          workbookActors.push(actor);
          return { saved: true };
        },
      },
    ],
    [
      "../../repositories/dbacOrderPricing.repo",
      {
        getOrderPricing: async () => ({ orders: [] }),
        validatePricingListOptions: (query: Record<string, unknown>) =>
          query.prefetch === "true"
            ? {
                scope: query.reviewScope,
                channel: query.reviewChannel,
                orderId: query.focusOrderId,
              }
            : undefined,
        getOrderPricingList: async (_filters: unknown, initial: unknown) => {
          pricingLists++;
          pricingListOptions.push(initial);
          return { orders: [] };
        },
        validatePricingOrderId: (v: unknown) => v,
        getOrderPricingOrder: async (_filters: unknown, orderId: unknown) => {
          pricingOrderIds.push(orderId);
          return { order: {} };
        },
        validateOrderPricing: (v: unknown) => v,
        saveOrderPricing: async (_v: unknown, actor: string) => {
          actors.push(actor);
          return { saved: true };
        },
      },
    ],
    [
      "../../repositories/dbacMissingPrices.repo",
      {
        getMissingPrices: async () => ({ orders: [] }),
        validatePriceResolution: (v: unknown) => v,
        saveMissingPrice: async (_v: unknown, actor: string) => {
          actors.push(actor);
          return { saved: true };
        },
      },
    ],
    [
      "../../middleware/requireAuth",
      {
        requireAuth: (
          _r: unknown,
          res: express.Response,
          next: express.NextFunction,
        ) => (signedIn ? next() : res.sendStatus(401)),
      },
    ],
    [
      "../auth/authorization.service",
      {
        requireRequestAuthContext: async () => ({
          user: {
            id: 72,
            first_name: "Review",
            last_name: "Admin",
            email: "review@example.test",
          },
          role,
          hasBrandAccess: () => brand,
          hasCapability: (name: string) =>
            capability &&
            (name === "dbac.sales.read" ||
              (name === "dbac.sales.manage" && manage)),
        }),
      },
    ],
    [
      "../../repositories/shopifyChannels.repo",
      {
        ChannelError: class extends Error {},
        getChannelAccounts: async () => {
          calls++;
          return { accounts: [] };
        },
        validateAuditCustomerId: (value: unknown) => value,
        getChannelAudit: async (customerId: unknown) => {
          auditCustomerIds.push(customerId);
          return [];
        },
        getChannelReview: async () => ({ groups: [] }),
        lookupChannelOrder: async () => ({ orders: [] }),
        previewAssignment: async () => ({ token: "preview" }),
        validateAssignment: (v: unknown) => v,
        saveAssignment: async (
          _v: unknown,
          _r: unknown,
          _p: unknown,
          actor: string,
        ) => {
          actors.push(actor);
          return {};
        },
      },
    ],
  ];
  for (const [name, value] of replacements) {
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
  const id = req.resolve("../../routes/shopifyChannels.routes"),
    old = req.cache[id];
  delete req.cache[id];
  t.after(() => {
    if (old) req.cache[id] = old;
    else delete req.cache[id];
  });
  const app = express();
  app.use(express.json(), req(id).shopifyChannelsRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dbac/channels`;
  const paths = [
    "ongoing-review",
    "ongoing-order-review?orderId=123",
    "ongoing-order-review",
    "customers?q=123",
    "customers?accountId=company-1&filter=all",
    "customer-orders?customerId=123",
    "accounts",
    "audit",
    "audit?customerId=gid%3A%2F%2Fshopify%2FCustomer%2F17",
    "review",
    "lookup",
    "preview",
    "assignments",
    "missing-prices?start=2026-09-01&end=2026-09-30",
    "missing-prices",
    "order-pricing?start=2026-09-01&end=2026-09-30",
    "order-pricing-list?start=2026-09-01&end=2026-09-30",
    "order-pricing-list?start=2026-09-01&end=2026-09-30&prefetch=true&reviewScope=missing&reviewChannel=fh_roasted&focusOrderId=123",
    "order-pricing-order?start=2026-09-01&end=2026-09-30&orderId=123",
    "order-pricing",
    "workbook-review?orderId=123",
    "workbook-review",
  ];
  const call = (p: string) =>
    fetch(
      `${base}/${p}`,
      [
        "preview",
        "assignments",
        "missing-prices",
        "order-pricing",
        "workbook-review",
        "ongoing-order-review",
      ].includes(p)
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: "test", actor: "forged" }),
          }
        : {},
    );
  signedIn = false;
  for (const p of paths) assert.equal((await call(p)).status, 401);
  signedIn = true;
  for (const change of [
    () => (role = "viewer"),
    () => {
      role = "admin";
      brand = false;
    },
    () => {
      brand = true;
      capability = false;
    },
  ]) {
    change();
    for (const p of paths) assert.equal((await call(p)).status, 403);
  }
  assert.equal(calls, 0);
  assert.deepEqual(pricingOrderIds, []);
  assert.equal(pricingLists, 0);
  capability = true;
  role = "viewer";
  brand = false;
  for (const p of [
    "preview",
    "assignments",
    "missing-prices",
    "order-pricing",
    "workbook-review",
    "ongoing-order-review",
  ]) {
    assert.equal((await call(p)).status, 403);
  }
  assert.deepEqual(actors, []);
  assert.deepEqual(workbookActors, []);
  assert.deepEqual(ongoingActors, []);
  manage = true;
  for (const p of paths) {
    const result = await call(p);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
  }
  assert.deepEqual(actors, ["72", "72", "72"]);
  assert.deepEqual(workbookActors, [
    { id: "72", name: "Review Admin", email: "review@example.test" },
  ]);
  assert.deepEqual(ongoingActors, [
    { id: "72", name: "Review Admin", email: "review@example.test" },
  ]);
  assert.deepEqual(customerQueries, [
    ["123", { page: 1, pageSize: 20 }, undefined, undefined],
    [undefined, { page: 1, pageSize: 20 }, "all", "company-1"],
  ]);
  assert.deepEqual(pricingOrderIds, ["123"]);
  assert.deepEqual(auditCustomerIds, [undefined, "gid://shopify/Customer/17"]);
  assert.equal(pricingLists, 2);
  assert.deepEqual(pricingListOptions, [
    undefined,
    { scope: "missing", channel: "fh_roasted", orderId: "123" },
  ]);
});
