import assert from "node:assert/strict";
import test from "node:test";
import {
  getWorkbookOrderReview,
  saveWorkbookOrderReview,
  WorkbookReviewError,
  type WorkbookOrderReviewData,
} from "./workbookReviewApi";

test("review requests use the specific order and retain authenticated cancellation", async (context) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  const data = {
    order: { id: "123" },
    impacts: [],
    history: [],
    expectedToken: "revision",
  } as unknown as WorkbookOrderReviewData;
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(
          options?.method === "POST" ? { saved: true, orderId: "123" } : data,
        ),
      );
    },
  );
  const controller = new AbortController();
  await getWorkbookOrderReview("123", controller.signal);
  assert.equal(
    new URL(calls[0].path, "http://local").searchParams.get("orderId"),
    "123",
  );
  assert.equal(calls[0].options?.credentials, "include");
  assert.equal(calls[0].options?.signal, controller.signal);
  await saveWorkbookOrderReview(data, "exclude", " Shipping-label order ");
  assert.deepEqual(JSON.parse(calls[1].options?.body as string), {
    orderId: "123",
    expectedToken: "revision",
    mode: "exclude",
    reason: "Shipping-label order",
  });
  assert.equal(calls[1].options?.credentials, "include");
});
test("stale saves preserve a distinguishable conflict and cannot claim success", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ error: "Order changed. Reload before saving." }),
        { status: 409 },
      ),
  );
  await assert.rejects(
    saveWorkbookOrderReview(
      {
        order: { id: "123" },
        expectedToken: "revision",
      } as WorkbookOrderReviewData,
      "include",
      "Valid sale",
    ),
    (error) =>
      error instanceof WorkbookReviewError &&
      error.status === 409 &&
      error.message.includes("Reload"),
  );
});
test("wrong-order responses and unconfirmed saves are rejected", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          order: { id: "456" },
          impacts: [],
          history: [],
          saved: true,
          orderId: "456",
        }),
      ),
  );
  await assert.rejects(
    getWorkbookOrderReview("123", new AbortController().signal),
    /could not be loaded/,
  );
  await assert.rejects(
    saveWorkbookOrderReview(
      {
        order: { id: "123" },
        expectedToken: "revision",
      } as WorkbookOrderReviewData,
      "reopen",
      "Needs review",
    ),
    /could not be confirmed/,
  );
});
