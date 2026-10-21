import assert from "node:assert/strict";
import test from "node:test";
import {
  customerAssignment,
  customerOrderImpact,
  newCompanyAssignment,
  removeCustomerAssignment,
} from "./customerMappingPresentation";
import {
  customerMappingApi,
  CustomerMappingError,
  type CustomerOrderReviewData,
  type MappedCustomer,
} from "./customerMappingApi";
import type { ChannelAccount } from "./channelMapping";

test("company linking uses the authoritative customer ID and inherits company channel without changing its review policy", () => {
  const customer = {
    id: "gid://shopify/Customer/123",
    name: "Same name",
  } as MappedCustomer;
  const company = {
    id: "company-1",
    name: "Coffee",
    channel: "wholesale",
    requireReview: true,
  } as ChannelAccount;
  assert.deepEqual(
    customerAssignment(customer, company, "fh_roasted", false, " Confirmed "),
    {
      target: "customer",
      customerId: customer.id,
      accountId: "company-1",
      channel: null,
      requireReview: false,
      reason: "Confirmed",
    },
  );
  assert.equal(company.requireReview, true);
  assert.deepEqual(
    customerAssignment(customer, null, "cpg", true, "Confirmed"),
    {
      target: "customer",
      customerId: customer.id,
      channel: "cpg",
      requireReview: true,
      reason: "Confirmed",
    },
  );
});
test("new companies automatically classify orders by default", () => {
  assert.deepEqual(
    newCompanyAssignment(" Coffee Company ", "wholesale", " Confirmed "),
    {
      target: "account",
      name: "Coffee Company",
      channel: "wholesale",
      requireReview: false,
      reason: "Confirmed",
    },
  );
});
test("removing a customer mapping clears only the authoritative customer link", () => {
  const customer = {
    id: "gid://shopify/Customer/123",
    accountId: "company-1",
    channel: "fh_roasted",
    mapping: { accountId: "company-1", channel: null, requireReview: true },
  } as MappedCustomer;
  const before = structuredClone(customer);
  assert.deepEqual(removeCustomerAssignment(customer, " Wrong company "), {
    target: "customer",
    customerId: "gid://shopify/Customer/123",
    clear: true,
    reason: "Wrong company",
  });
  assert.deepEqual(customer, before);
});
test("default order impact preserves historical exclusions while explicit include can add a zero-dollar order", () => {
  const period = {
    current: 0,
    include: 0,
    exclude: 0,
    default: 0,
    orders: 1,
    currentOrders: 0,
    defaultOrders: 0,
  } as CustomerOrderReviewData["impacts"][number];
  assert.deepEqual(customerOrderImpact(period, "include"), {
    sales: 0,
    delta: 0,
    orderDelta: 1,
  });
  assert.deepEqual(customerOrderImpact(period, "default"), {
    sales: 0,
    delta: 0,
    orderDelta: 0,
  });
  assert.deepEqual(
    customerOrderImpact(
      { ...period, current: 10.1, include: 10.1, currentOrders: 1 },
      "exclude",
    ),
    { sales: 0, delta: -10.1, orderDelta: -1 },
  );
  assert.equal(
    customerOrderImpact({ ...period, include: null }, "include").sales,
    null,
  );
});
test("customer queries encode IDs and preserve search, pagination, credentials and cancellation", async (context) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify({ customers: [], orders: [], total: 0 }),
      );
    },
  );
  const controller = new AbortController();
  await customerMappingApi.customers(" Brown & Co ", 2, controller.signal);
  await customerMappingApi.orders(
    "gid://shopify/Customer/123",
    3,
    controller.signal,
  );
  const query = new URL(calls[0].path, "http://local").searchParams;
  assert.equal(query.get("q"), "Brown & Co");
  assert.equal(query.get("filter"), "unmapped");
  await customerMappingApi.customers("#44596", 1, controller.signal, "mapped");
  const orderSearch = new URL(calls[2].path, "http://local").searchParams;
  assert.equal(orderSearch.get("q"), "#44596");
  assert.equal(orderSearch.get("filter"), "mapped");
  assert.equal(query.get("page"), "2");
  assert.equal(
    new URL(calls[1].path, "http://local").searchParams.get("customerId"),
    "gid://shopify/Customer/123",
  );
  assert.equal(calls[1].options?.credentials, "include");
  assert.equal(calls[1].options?.signal, controller.signal);
});
test("order review saves are versioned, do not forge actor and reject unconfirmed or stale responses", async (context) => {
  const order = {
    order: { id: "456" },
    expectedToken: "version",
  } as CustomerOrderReviewData;
  let body: unknown;
  context.mock.method(
    globalThis,
    "fetch",
    async (_path: string, options?: RequestInit) => {
      body = JSON.parse(options?.body as string);
      return new Response(JSON.stringify({ saved: true, orderId: "456" }));
    },
  );
  await customerMappingApi.saveReview(order, "exclude", " Duplicate ");
  assert.deepEqual(body, {
    orderId: "456",
    expectedToken: "version",
    mode: "exclude",
    reason: "Duplicate",
  });
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Order changed" }), { status: 409 }),
  );
  await assert.rejects(
    customerMappingApi.saveReview(order, "default", "Reset"),
    (error) => error instanceof CustomerMappingError && error.status === 409,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ saved: true, orderId: "999" })),
  );
  await assert.rejects(
    customerMappingApi.saveReview(order, "include", "Valid sale"),
    /could not be confirmed/,
  );
});
