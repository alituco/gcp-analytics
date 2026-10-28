import assert from "node:assert/strict";
import test from "node:test";
import {
  getOrderPricingList,
  getOrderPricingOrder,
  PricingError,
} from "./pricingApi";
import type { DbacFilters } from "./types";

const filters: DbacFilters = {
  start: "2026-09-07",
  end: "2026-10-04",
  fiscalPeriod: "2026-P9",
  dateBasis: "sales",
  workbookHistory: true,
  comparison: "yoy",
  source: "all",
  payments: ["paid", "pending"],
};

test("pricing lists and fresh receipts preserve fiscal scope and cancellation", async (context) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(
          calls.length === 1
            ? {
                filters,
                periodSales: 25,
                channelSales: { fh_roasted: 25 },
                orders: [{ id: "12" }],
              }
            : {
                filters,
                order: { id: "12", items: [], expectedToken: "a".repeat(64) },
              },
        ),
      );
    },
  );
  const controller = new AbortController();
  const list = await getOrderPricingList(filters, controller.signal);
  const receipt = await getOrderPricingOrder(filters, "12", controller.signal);
  assert.equal(list.periodSales, 25);
  assert.equal(receipt.id, "12");
  for (const [index, call] of calls.entries()) {
    const url = new URL(call.path, "http://local");
    assert.equal(
      url.pathname,
      `/api/dbac/channels/order-pricing-${index ? "order" : "list"}`,
    );
    assert.equal(url.searchParams.get("fiscalPeriod"), "2026-P9");
    assert.equal(url.searchParams.get("start"), filters.start);
    assert.equal(url.searchParams.get("end"), filters.end);
    assert.equal(url.searchParams.get("payments"), "paid,pending");
    assert.equal(url.searchParams.get("workbookHistory"), "true");
    assert.equal(url.searchParams.get("orderId"), index ? "12" : null);
    assert.equal(call.options?.credentials, "include");
    assert.equal(call.options?.signal, controller.signal);
    assert.equal(call.options?.method, undefined);
  }
});

test("a receipt for another order or a list without a receipt cannot become editable", async (context) => {
  let body: unknown = {
    order: { id: "13", items: [], expectedToken: "a".repeat(64) },
  };
  context.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify(body)),
  );
  const controller = new AbortController();
  await assert.rejects(
    getOrderPricingOrder(filters, "12", controller.signal),
    /receipt/,
  );
  body = { order: { id: "12", expectedToken: "a".repeat(64) } };
  await assert.rejects(
    getOrderPricingOrder(filters, "12", controller.signal),
    /receipt/,
  );
  body = { orders: [] };
  await assert.rejects(
    getOrderPricingOrder(filters, "12", controller.signal),
    /receipt/,
  );
});

test("pricing read errors retain server status and message without becoming empty values", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Order changed. Reload." }), {
        status: 409,
      }),
  );
  const controller = new AbortController();
  for (const read of [
    () => getOrderPricingList(filters, controller.signal),
    () => getOrderPricingOrder(filters, "12", controller.signal),
  ])
    await assert.rejects(
      read(),
      (error: unknown) =>
        error instanceof PricingError &&
        error.status === 409 &&
        error.message === "Order changed. Reload.",
    );
});

test("reversal prefetch retains its review scope, fiscal quarter and receipt evidence", async (context) => {
  let called = "";
  const reversal = {
    date: "2026-10-13",
    amount: 179.98,
    action: "RETURN",
    reason: null,
    quantity: -2,
    title: "Captured coffee",
    saleId: "sale-1",
  };
  const initialOrder = {
    id: "44996",
    items: [],
    expectedToken: "a".repeat(64),
    invoiceAdjustmentAdded: 179.98,
    invoiceAdjustmentReversed: 179.98,
    currentAdjustment: 0,
    cancelledAt: "2026-10-14T02:00:00Z",
    paymentStatus: "VOIDED",
    fulfillmentStatus: "UNFULFILLED",
    invoiceAdjustmentReversalEvents: [reversal],
  };
  context.mock.method(globalThis, "fetch", async (path: string) => {
    called = path;
    return new Response(
      JSON.stringify({
        filters,
        orders: [
          { id: "45015", invoiceAdjustmentReversed: 0 },
          { id: "44996", invoiceAdjustmentReversed: 179.98 },
        ],
        initialOrder,
      }),
    );
  });
  const controller = new AbortController();
  const result = await getOrderPricingList(
    { ...filters, fiscalHorizon: "quarter" },
    controller.signal,
    { scope: "reversed", channel: "fh_roasted" },
  );
  const params = new URL(called, "http://local").searchParams;
  assert.equal(params.get("reviewScope"), "reversed");
  assert.equal(params.get("reviewChannel"), "fh_roasted");
  assert.equal(params.get("prefetch"), "true");
  assert.equal(params.get("fiscalHorizon"), "quarter");
  assert.equal(params.get("fiscalPeriod"), filters.fiscalPeriod);
  assert.equal(result.initialOrder?.id, "44996");
  assert.equal(result.initialOrder?.cancelledAt, initialOrder.cancelledAt);
  assert.equal(result.initialOrder?.paymentStatus, "VOIDED");
  assert.deepEqual(result.initialOrder?.invoiceAdjustmentReversalEvents, [
    reversal,
  ]);
  assert.equal(result.orders[0].invoiceAdjustmentReversed, 0);
  assert.equal(result.orders[1].invoiceAdjustmentReversed, 179.98);
});
