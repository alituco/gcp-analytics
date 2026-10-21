import assert from "node:assert/strict";
import test from "node:test";
import {
  getCustomerOrderRouting,
  saveCustomerOrderRouting,
  excludeAndReviewOrder,
  restoreAndReopenOrder,
  type CustomerOrderRoutingData,
} from "./customerOrderRoutingApi";
import { CustomerMappingError } from "./customerMappingApi";
import type { OngoingOrderReviewData } from "./ongoingReviewApi";

const data = {
  order: { id: "123" },
  expectedToken: "a".repeat(64),
  routing: { scenarios: {} },
  history: [],
} as unknown as CustomerOrderRoutingData;
const review = {
  order: { id: "123" },
  expectedToken: "b".repeat(64),
} as OngoingOrderReviewData;

test("order destination saves one atomic decision using the reviewed token and trimmed reason", async (context) => {
  const calls: { path: string; options: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      calls.push({ path, options });
      return new Response(JSON.stringify({ saved: true, orderId: "123" }));
    },
  );
  await saveCustomerOrderRouting(
    data,
    "channel",
    "ecomm",
    " Personal apparel purchase ",
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/dbac/channels/customer-order-routing");
  assert.equal(calls[0].options.credentials, "include");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body as string), {
    orderId: "123",
    expectedToken: data.expectedToken,
    mode: "channel",
    channel: "ecomm",
    reason: "Personal apparel purchase",
  });
});

test("follow-customer and do-not-count decisions do not accidentally send a channel override", async (context) => {
  const bodies: unknown[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (_path: string, options: RequestInit) => {
      bodies.push(JSON.parse(options.body as string));
      return new Response(JSON.stringify({ saved: true, orderId: "123" }));
    },
  );
  for (const mode of ["customer", "exclude"] as const) {
    await saveCustomerOrderRouting(data, mode, "ecomm", " Reviewed decision ");
    assert.deepEqual(bodies.at(-1), {
      orderId: "123",
      expectedToken: data.expectedToken,
      mode,
      reason: "Reviewed decision",
    });
  }
});

test("stale destination saves preserve the conflict status for mandatory reload", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          error: "This order changed. Reload it before saving.",
        }),
        { status: 409 },
      ),
  );
  await assert.rejects(
    saveCustomerOrderRouting(data, "channel", "ecomm", "Reviewed order"),
    (error) => error instanceof CustomerMappingError && error.status === 409,
  );
});

test("order destination reads preserve cancellation and reject a mismatched order or an unconfirmed save", async (context) => {
  const controller = new AbortController();
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      assert.equal(options.credentials, "include");
      if (options.method === "POST")
        return new Response(
          JSON.stringify({ saved: true, orderId: "different" }),
        );
      assert.equal(options.signal, controller.signal);
      assert.equal(
        path,
        "/api/dbac/channels/customer-order-routing?orderId=123",
      );
      return new Response(
        JSON.stringify({ ...data, order: { id: "different" } }),
      );
    },
  );
  await assert.rejects(
    getCustomerOrderRouting("123", controller.signal),
    /could not be loaded/,
  );
  await assert.rejects(
    saveCustomerOrderRouting(data, "exclude", "ecomm", "Test order"),
    /save could not be confirmed/,
  );
});

test("review exclusion saves both decisions in one request with both evidence tokens and no customer or channel change", async (context) => {
  const bodies: unknown[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      assert.equal(path, "/api/dbac/channels/customer-order-routing");
      assert.equal(options.credentials, "include");
      bodies.push(JSON.parse(options.body as string));
      return new Response(
        JSON.stringify({ saved: true, orderId: "123", reviewed: true }),
      );
    },
  );
  await excludeAndReviewOrder(data, review, " Test order — no actual sale ");
  assert.deepEqual(bodies, [
    {
      orderId: "123",
      expectedToken: data.expectedToken,
      reviewExpectedToken: review.expectedToken,
      mode: "exclude",
      reason: "Test order — no actual sale",
    },
  ]);
  await assert.rejects(
    excludeAndReviewOrder(
      { ...data, order: { ...data.order, id: "different" } },
      review,
      "Test order",
    ),
    /Reload this order/,
  );
  assert.equal(bodies.length, 1);
});

test("review exclusion rejects partial save confirmation and preserves stale-order conflicts", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ saved: true, orderId: "123" })),
  );
  await assert.rejects(
    excludeAndReviewOrder(data, review, "Test order"),
    /exclusion could not be confirmed/,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Order changed" }), { status: 409 }),
  );
  await assert.rejects(
    excludeAndReviewOrder(data, review, "Test order"),
    (error) => error instanceof CustomerMappingError && error.status === 409,
  );
});

test("undo exclusion requests restoration and reopening together without changing a channel or customer mapping", async (context) => {
  const bodies: unknown[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (_path: string, options: RequestInit) => {
      assert.equal(options.credentials, "include");
      bodies.push(JSON.parse(options.body as string));
      return new Response(
        JSON.stringify({ saved: true, orderId: "123", reviewed: false }),
      );
    },
  );
  await restoreAndReopenOrder(data, review, " Undo accidental exclusion ");
  assert.deepEqual(bodies, [
    {
      orderId: "123",
      expectedToken: data.expectedToken,
      reviewExpectedToken: review.expectedToken,
      mode: "restore",
      reason: "Undo accidental exclusion",
    },
  ]);
});

test("undo exclusion requires confirmation that the flag was reopened and retains stale-save errors", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ saved: true, orderId: "123", reviewed: true }),
      ),
  );
  await assert.rejects(
    restoreAndReopenOrder(data, review, "Undo exclusion"),
    /restoration could not be confirmed/,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Order changed" }), { status: 409 }),
  );
  await assert.rejects(
    restoreAndReopenOrder(data, review, "Undo exclusion"),
    (error) => error instanceof CustomerMappingError && error.status === 409,
  );
});
