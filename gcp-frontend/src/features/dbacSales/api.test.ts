import assert from "node:assert/strict";
import test from "node:test";
import { getDbacOrders, getDbacSales } from "./api";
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
