import assert from "node:assert/strict";
import test from "node:test";
import { getDbacOrders, getDbacSales, getFiscalCalendar } from "./api";
import type { DbacFilters } from "./types";

const filters: DbacFilters = {
  start: "2026-09-01",
  end: "2026-09-30",
  source: "all",
  comparison: "prior",
  payments: [],
};

test("requests forward authentication, cancellation, filters and server-side order search", async (context) => {
  const calls: { path: string; options: RequestInit | undefined }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(JSON.stringify({ orders: [], total: 0 }), {
        status: 200,
      });
    },
  );
  const controller = new AbortController();
  await getDbacSales(filters, controller.signal);
  await getDbacOrders(filters, 3, controller.signal, " #1000 ");
  assert.equal(calls[0].options?.credentials, "include");
  assert.equal(calls[0].options?.signal, controller.signal);
  const params = new URL(calls[1].path, "http://local.invalid").searchParams;
  assert.equal(params.get("page"), "3");
  assert.equal(params.get("pageSize"), "50");
  assert.equal(params.get("payments"), "");
  assert.equal(params.get("q"), "#1000");

  await getDbacSales({ ...filters, dateBasis: "invoice" }, controller.signal);
  await getDbacOrders(
    { ...filters, dateBasis: "invoice" },
    1,
    controller.signal,
  );
  for (const call of calls.slice(2))
    assert.equal(
      new URL(call.path, "http://local.invalid").searchParams.get("dateBasis"),
      "invoice",
    );

  const draftFilters: DbacFilters = { ...filters, source: "draft_orders" };
  await getDbacSales(draftFilters, controller.signal);
  await getDbacOrders(draftFilters, 1, controller.signal);
  for (const call of calls.slice(4)) {
    assert.equal(
      new URL(call.path, "http://local.invalid").searchParams.get("source"),
      "draft_orders",
    );
  }

  const quarterFilters: DbacFilters = {
    ...filters,
    start: "2026-07-06",
    end: "2026-10-04",
    fiscalPeriod: "2026-P8",
    fiscalHorizon: "quarter",
  };
  await getDbacSales(quarterFilters, controller.signal);
  await getDbacOrders(quarterFilters, 1, controller.signal);
  for (const call of calls.slice(6)) {
    const params = new URL(call.path, "http://local.invalid").searchParams;
    assert.equal(params.get("start"), "2026-07-06");
    assert.equal(params.get("end"), "2026-10-04");
    assert.equal(params.get("fiscalPeriod"), "2026-P8");
    assert.equal(params.get("fiscalHorizon"), "quarter");
  }
});

test("API failures preserve a readable error without silently replacing totals", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Source metadata unavailable" }), {
        status: 400,
      }),
  );
  await assert.rejects(
    getDbacSales(filters, new AbortController().signal),
    /Source metadata unavailable/,
  );
});

test("missing-price requests retain fiscal scope and use a versioned save without forging an actor", async (context) => {
  const { getMissingPrices, saveMissingPrice } = await import("./api");
  const calls: { path: string; options?: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(
          options?.method === "POST"
            ? { saved: true, orderId: "123", amount: "192.20" }
            : { orders: [] },
        ),
        { status: 200 },
      );
    },
  );
  await getMissingPrices(
    { ...filters, fiscalPeriod: "2025-P9" },
    new AbortController().signal,
  );
  assert.equal(
    new URL(calls[0].path, "http://local").searchParams.get("fiscalPeriod"),
    "2025-P9",
  );
  await saveMissingPrice(
    {
      id: "123",
      number: "#44379",
      date: "2026-09-10",
      customer: "Example",
      currency: "USD",
      shipping: 29.05,
      expectedToken: "version",
      canResolve: true,
      shopifyUrl: "https://admin.shopify.com",
    },
    "192.20",
    "Confirmed order note",
  );
  assert.equal(calls[1].options?.credentials, "include");
  assert.deepEqual(JSON.parse(calls[1].options?.body as string), {
    orderId: "123",
    expectedToken: "version",
    amount: "192.20",
    source: "Confirmed order note",
  });
});

test("read-only reporting requests never issue API writes", async (context) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      assert.equal(options?.method ?? "GET", "GET");
      return new Response(JSON.stringify({ orders: [], periods: [] }), {
        status: 200,
      });
    },
  );
  const signal = new AbortController().signal;
  await getFiscalCalendar(signal);
  await getDbacSales(filters, signal);
  await getDbacOrders(
    { ...filters, businessChannel: "unclassified" },
    1,
    signal,
    "#1000",
  );
  assert.deepEqual(
    calls.map((call) => call.path.split("?")[0]),
    ["/api/dbac/fiscal-periods", "/api/dbac/sales", "/api/dbac/orders"],
  );
  assert.ok(calls.every((call) => call.options?.credentials === "include"));
});
