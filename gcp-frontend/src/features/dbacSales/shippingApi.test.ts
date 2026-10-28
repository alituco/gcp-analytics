import assert from "node:assert/strict";
import test from "node:test";
import { CustomerMappingError } from "./customerMappingApi";
import {
  getShippingReview,
  previewShippingChange,
  saveShippingChange,
  shippingAmount,
  shippingRequest,
  type ShippingReview,
  type ShippingPreview,
} from "./shippingApi";

const data = {
  order: { id: "123" },
  expectedToken: "a".repeat(64),
  shipping: {},
  history: [],
} as unknown as ShippingReview;
const input = {
  mode: "manual" as const,
  amount: " 0 ",
  reason: " Correct invoice freight ",
  source: " Invoice 1001 ",
};
const preview = {
  orderId: "123",
  expectedToken: data.expectedToken,
  previewToken: "b".repeat(64),
  shipping: { after: {} },
  impacts: [],
} as unknown as ShippingPreview;

test("shipping accepts zero and ordinary money input, while rejecting negative and fractional-cent charges", () => {
  assert.equal(shippingAmount("0"), "0.00");
  assert.equal(shippingAmount("12.6"), "12.60");
  assert.equal(shippingAmount("12.65"), "12.65");
  for (const value of ["", "-1", "12.655", "1e2", "100000000", "Infinity"])
    assert.equal(shippingAmount(value), null);
  assert.deepEqual(shippingRequest(data, input), {
    orderId: "123",
    expectedToken: data.expectedToken,
    mode: "manual",
    amount: "0.00",
    reason: "Correct invoice freight",
    source: "Invoice 1001",
  });
  const restore = shippingRequest(data, {
    ...input,
    mode: "default",
    source: "",
  });
  assert.equal("amount" in restore, false);
  assert.equal("source" in restore, false);
});

test("shipping requires the same order and evidence token before sending its versioned save", async (context) => {
  const calls: { path: string; options: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(
          path.endsWith("/preview") ? preview : { saved: true, orderId: "123" },
        ),
      );
    },
  );
  const result = await previewShippingChange(data, input);
  await saveShippingChange(data, input, result);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/api/dbac/channels/order-shipping/preview");
  assert.equal(calls[1].path, "/api/dbac/channels/order-shipping");
  assert.equal(calls[1].options.credentials, "include");
  assert.deepEqual(JSON.parse(calls[1].options.body as string), {
    ...shippingRequest(data, input),
    previewToken: preview.previewToken,
  });
  await assert.rejects(
    saveShippingChange(data, input, { ...preview, orderId: "other" }),
    /Preview this shipping/,
  );
  assert.equal(calls.length, 2);
});

test("shipping surfaces stale previews and rejects wrong-order or unconfirmed responses", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Order changed" }), { status: 409 }),
  );
  await assert.rejects(
    previewShippingChange(data, input),
    (error) => error instanceof CustomerMappingError && error.status === 409,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ ...preview, orderId: "other" })),
  );
  await assert.rejects(
    previewShippingChange(data, input),
    /could not be confirmed/,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ saved: true, orderId: "other" })),
  );
  await assert.rejects(
    saveShippingChange(data, input, preview),
    /save could not be confirmed/,
  );
});

test("shipping reads authenticate, retain cancellation and validate the selected order", async (context) => {
  const controller = new AbortController();
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options: RequestInit) => {
      assert.equal(path, "/api/dbac/channels/order-shipping?orderId=123");
      assert.equal(options.credentials, "include");
      assert.equal(options.signal, controller.signal);
      return new Response(JSON.stringify(data));
    },
  );
  assert.equal(
    (await getShippingReview("123", controller.signal)).order.id,
    "123",
  );
});
