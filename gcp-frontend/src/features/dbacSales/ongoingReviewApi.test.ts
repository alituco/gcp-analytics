import assert from "node:assert/strict";
import test from "node:test";
import {
  ongoingReviewApi,
  OngoingReviewError,
  type OngoingOrderReviewData,
} from "./ongoingReviewApi";

const review = {
  order: { id: "gid://shopify/Order/123", items: [] },
  state: "pending",
  expectedToken: "review-version",
  history: [],
} as unknown as OngoingOrderReviewData;

test("category-review flags retain their rule separately from large E-commerce orders", async (context) => {
  context.mock.method(globalThis, "fetch", async (path: string) => {
    const category = {
      ...review,
      order: { ...review.order, channel: "unclassified" },
      rule: "category_review",
      why: "Channel needs review",
      reasons: ["business_tags"],
    };
    return new Response(
      JSON.stringify(
        path.includes("ongoing-order-review")
          ? category
          : {
              startDate: "2026-10-03",
              endDate: "2026-10-12",
              pendingCount: 2,
              reviewedCount: 0,
              periods: [
                {
                  key: "FY2026:P10",
                  orders: [
                    {
                      id: "123",
                      rule: "category_review",
                      merchandiseValue: 60,
                      why: "Channel needs review",
                    },
                    {
                      id: "456",
                      rule: "high_value_unmapped",
                      merchandiseValue: 250,
                      why: "Products over $200",
                    },
                  ],
                },
              ],
            },
      ),
    );
  });
  const queue = await ongoingReviewApi.list();
  assert.equal(queue.periods[0].orders[0].rule, "category_review");
  assert.equal(queue.periods[0].orders[0].merchandiseValue, 60);
  assert.equal(queue.periods[0].orders[1].rule, "high_value_unmapped");
  const detail = await ongoingReviewApi.order(review.order.id);
  assert.equal(detail.order.channel, "unclassified");
  assert.equal(detail.rule, "category_review");
  assert.equal(detail.why, "Channel needs review");
});

test("ongoing review uses the current fiscal queue and an encoded authoritative order ID", async (context) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify(
          path.includes("ongoing-order-review")
            ? review
            : {
                startDate: "2026-10-03",
                endDate: "2026-10-12",
                pendingCount: 1,
                reviewedCount: 0,
                periods: [{ key: "FY2026:P10", orders: [] }],
              },
        ),
      );
    },
  );
  const controller = new AbortController();
  const queue = await ongoingReviewApi.list(controller.signal);
  const order = await ongoingReviewApi.order(
    review.order.id,
    controller.signal,
  );
  assert.equal(queue.pendingCount, 1);
  assert.equal(order.order.id, review.order.id);
  assert.equal(calls[0].path, "/api/dbac/channels/ongoing-review");
  assert.equal(
    new URL(calls[1].path, "http://local").searchParams.get("orderId"),
    review.order.id,
  );
  for (const call of calls) {
    assert.equal(call.options?.credentials, "include");
    assert.equal(call.options?.signal, controller.signal);
  }
});

test("dismiss and reopen send an audited versioned decision without changing sales or forging the reviewer", async (context) => {
  const bodies: unknown[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (_path: string, options?: RequestInit) => {
      const body = JSON.parse(options?.body as string);
      bodies.push(body);
      assert.equal(options?.method, "POST");
      assert.equal(options?.credentials, "include");
      return new Response(
        JSON.stringify({
          saved: true,
          orderId: review.order.id,
          state: body.mode === "dismiss" ? "reviewed" : "pending",
        }),
      );
    },
  );
  const saved = await ongoingReviewApi.save(
    review,
    "dismiss",
    " Confirmed E-commerce order ",
  );
  assert.equal(saved.state, "reviewed");
  await ongoingReviewApi.save(review, "reopen", "Needs further review");
  assert.deepEqual(bodies, [
    {
      orderId: review.order.id,
      expectedToken: "review-version",
      mode: "dismiss",
      reason: "Confirmed E-commerce order",
    },
    {
      orderId: review.order.id,
      expectedToken: "review-version",
      mode: "reopen",
      reason: "Needs further review",
    },
  ]);
});

test("stale order reviews remain a distinguishable conflict instead of an apparent successful dismissal", async (context) => {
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
    ongoingReviewApi.save(review, "dismiss", "Confirmed E-commerce order"),
    (error) =>
      error instanceof OngoingReviewError &&
      error.status === 409 &&
      /Reload/.test(error.message),
  );
});

test("a queue load failure cannot become an empty queue", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "Customer capture unavailable" }), {
        status: 503,
      }),
  );
  await assert.rejects(
    ongoingReviewApi.list(),
    (error) => error instanceof OngoingReviewError && error.status === 503,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ periods: [], pendingCount: null, reviewedCount: 0 }),
      ),
  );
  await assert.rejects(ongoingReviewApi.list(), /could not be loaded/);
});

test("a wrong order or an unconfirmed save cannot show a resolved flag", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          ...review,
          order: { ...review.order, id: "another-order" },
        }),
      ),
  );
  await assert.rejects(
    ongoingReviewApi.order(review.order.id),
    /could not be loaded/,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          saved: true,
          orderId: review.order.id,
          state: "pending",
        }),
      ),
  );
  await assert.rejects(
    ongoingReviewApi.save(review, "dismiss", "Confirmed E-commerce order"),
    /could not be confirmed/,
  );
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          saved: true,
          orderId: "another-order",
          state: "reviewed",
        }),
      ),
  );
  await assert.rejects(
    ongoingReviewApi.save(review, "dismiss", "Confirmed E-commerce order"),
    /could not be confirmed/,
  );
});
