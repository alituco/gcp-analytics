import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import express from "express";
import type { AddressInfo } from "node:net";

test("customer order review enforces explicit DBAC grants and records only the server's actor", async (t) => {
  const req = createRequire(__filename);
  let signedIn = true,
    role = "admin",
    brand = true,
    capability = false,
    manage = false,
    calls = 0;
  const actors: unknown[] = [];
  class ChannelError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  }
  const replacements: [string, unknown][] = [
    ["../../repositories/shopifyChannels.repo", { ChannelError }],
    [
      "../../repositories/dbacCustomerOrderReview.repo",
      {
        validateCustomerOrderId: (v: unknown) => {
          if (typeof v !== "string" || !/^\d+$/.test(v))
            throw new ChannelError("invalid");
          return v;
        },
        getCustomerOrderReview: async () => {
          calls++;
          return { state: "included" };
        },
        validateCustomerOrderReview: (v: unknown) => v,
        saveCustomerOrderReview: async (_input: unknown, actor: unknown) => {
          calls++;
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
          user: { id: 72, email: "admin@example.com", full_name: "Real Admin" },
          role,
          hasBrandAccess: () => brand,
          hasCapability: (name: string) =>
            capability &&
            (name === "dbac.sales.read" ||
              (name === "dbac.sales.manage" && manage)),
        }),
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
  const app = express();
  app.use(
    express.json(),
    req("../../routes/shopifyCustomerOrderReview.routes")
      .shopifyCustomerOrderReviewRoutes,
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dbac/channels/customer-order-review`;
  const get = () => fetch(`${base}?orderId=123`),
    post = () =>
      fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: "123",
          actor: { id: "forged", email: "forged@example.com" },
        }),
      });
  signedIn = false;
  assert.equal((await get()).status, 401);
  assert.equal((await post()).status, 401);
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
    assert.equal((await get()).status, 403);
    assert.equal((await post()).status, 403);
  }
  assert.equal(calls, 0);
  capability = true;
  role = "viewer";
  brand = false;
  assert.equal((await post()).status, 403);
  manage = true;
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await post()).status, 200);
  assert.deepEqual(actors, [
    { id: "72", name: "Real Admin", email: "admin@example.com" },
  ]);
  assert.equal((await fetch(`${base}?orderId=bad`)).status, 400);
});
