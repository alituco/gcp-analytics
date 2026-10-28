import test from "node:test";
import assert from "node:assert/strict";
import { channelApi } from "./channelApi";
import { getDbacSales, getDbacOrders } from "./api";
import { orderNumberQuery } from "./channelMapping";
test("classification requests authenticate and preserve preview revision and cancellation", async (t) => {
  const calls: { path: string; options: RequestInit }[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify({ orders: [], groups: [], accounts: [] }),
      );
    },
  );
  const c = new AbortController();
  await channelApi.lookup("#43166", c.signal);
  await channelApi.review(2, "Company & Co", c.signal);
  const a = {
    target: "customer" as const,
    customerId: "gid://shopify/Customer/1",
    accountId: "account",
    channel: null,
    reason: "Confirmed account default",
  };
  await channelApi.save(a, {
    revision: 7,
    token: "a".repeat(64),
    affectedOrders: 3,
    preservedOverrides: 1,
    merchandiseValue: 100,
    moves: [],
  });
  assert(calls.every((c) => c.options.credentials === "include"));
  assert.equal(calls[0].options.signal, c.signal);
  assert.equal(
    new URL(calls[0].path, "http://test").searchParams.get("q"),
    "#43166",
  );
  assert.equal(
    new URL(calls[1].path, "http://test").searchParams.get("q"),
    "Company & Co",
  );
  assert.deepEqual(JSON.parse(String(calls[2].options.body)), {
    ...a,
    expectedRevision: 7,
    previewToken: "a".repeat(64),
  });
  assert.equal(calls[2].options.method, "POST");
});
test("category filters reach both reporting and the orders drawer; source stays independent", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    calls.push(path);
    return new Response("{}");
  });
  const filters = {
    start: "2026-01-01",
    end: "2026-01-31",
    comparison: "prior" as const,
    payments: [],
    source: "subscriptions" as const,
    businessChannel: "wholesale" as const,
  };
  await getDbacSales(filters, new AbortController().signal);
  await getDbacOrders(filters, 1, new AbortController().signal);
  for (const path of calls) {
    const q = new URL(path, "http://test").searchParams;
    assert.equal(q.get("businessChannel"), "wholesale");
    assert.equal(q.get("source"), "subscriptions");
  }
});
test("stale preview conflicts are shown as errors and lookup IDs are never guessed from names", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ error: "Refresh the preview before saving." }),
        { status: 409 },
      ),
  );
  await assert.rejects(
    channelApi.preview({
      target: "order",
      orderId: "1",
      channel: "cpg",
      reason: "x",
    }),
    /Refresh the preview/,
  );
  assert.equal(orderNumberQuery(" #43166 "), "43166");
  assert.equal(orderNumberQuery("Customer 43166"), null);
});
test("customer removal previews and saves the same clear request with version checks", async (t) => {
  const calls: { path: string; options: RequestInit }[] = [];
  const preview = {
    revision: 9,
    token: "b".repeat(64),
    affectedOrders: 2,
    preservedOverrides: 1,
    merchandiseValue: 200,
    moves: [{ from: "fh_roasted", to: "ecomm", orders: 2, value: 200 }],
  };
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(path.endsWith("/preview") ? preview : { revision: 10 }),
      );
    },
  );
  const removal = {
    target: "customer" as const,
    customerId: "gid://shopify/Customer/123",
    clear: true,
    reason: "Wrong company",
  };
  const result = await channelApi.preview(removal);
  assert.deepEqual(result, preview);
  assert.equal(calls.length, 1);
  assert(calls[0].path.endsWith("/preview"));
  await channelApi.save(removal, result);
  assert.deepEqual(JSON.parse(String(calls[1].options.body)), {
    ...removal,
    expectedRevision: 9,
    previewToken: "b".repeat(64),
  });
});
test("mapping history requests the selected customer without losing authentication or cancellation", async (t) => {
  let called: { path: string; options: RequestInit } | undefined;
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      called = { path, options };
      return new Response(JSON.stringify({ events: [] }));
    },
  );
  const controller = new AbortController();
  await channelApi.audit(controller.signal, "gid://shopify/Customer/123");
  assert.equal(
    new URL(called!.path, "http://test").searchParams.get("customerId"),
    "gid://shopify/Customer/123",
  );
  assert.equal(called!.options.credentials, "include");
  assert.equal(called!.options.signal, controller.signal);
});
