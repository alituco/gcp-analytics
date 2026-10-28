import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import express from "express";
import type { AddressInfo } from "node:net";

test("order destination reads and writes require explicit DBAC grants and use only the authenticated account", async (t) => {
  const req = createRequire(__filename);
  let signedIn = true,
    role = "admin",
    brand = true,
    capability = false,
    manage = false;
  const calls: { kind: string; input: unknown; actor?: unknown }[] = [];
  class ChannelError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  }
  for (const [name, value] of [
    ["../../repositories/shopifyChannels.repo", { ChannelError }],
    [
      "../../repositories/dbacCustomerOrderRouting.repo",
      {
        validateCustomerOrderRoutingId: (value: unknown) => {
          if (typeof value !== "string" || !/^\d{1,25}$/.test(value))
            throw new ChannelError("Choose an order");
          return value;
        },
        getCustomerOrderRouting: async (input: unknown) => {
          calls.push({ kind: "get", input });
          return { order: {}, routing: {} };
        },
        validateCustomerOrderRouting: (value: unknown) => value,
        saveCustomerOrderRouting: async (input: unknown, actor: unknown) => {
          calls.push({ kind: "save", input, actor });
          return { saved: true };
        },
      },
    ],
    [
      "../../middleware/requireAuth",
      {
        requireAuth: (
          _request: unknown,
          response: express.Response,
          next: express.NextFunction,
        ) => (signedIn ? next() : response.sendStatus(401)),
      },
    ],
    [
      "../auth/authorization.service",
      {
        requireRequestAuthContext: async () => ({
          user: {
            id: 72,
            email: "review@example.test",
            first_name: "Actual",
            last_name: "Admin",
          },
          role,
          hasBrandAccess: () => brand,
          hasCapability: (name: string) =>
            capability &&
            (name === "dbac.sales.read" ||
              (name === "dbac.sales.manage" && manage)),
        }),
      },
    ],
  ] as [string, unknown][]) {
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
  const routerId = req.resolve(
      "../../routes/shopifyCustomerOrderRouting.routes",
    ),
    oldRouter = req.cache[routerId];
  delete req.cache[routerId];
  t.after(() => {
    if (oldRouter) req.cache[routerId] = oldRouter;
    else delete req.cache[routerId];
  });
  const app = express();
  app.use(express.json(), req(routerId).shopifyCustomerOrderRoutingRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dbac/channels/customer-order-routing`;
  const get = () => fetch(`${base}?orderId=123`);
  const post = () =>
    fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: "123",
        mode: "channel",
        channel: "ecomm",
        reason: "Personal purchase",
        actor: { id: "forged" },
      }),
    });
  signedIn = false;
  assert.equal((await get()).status, 401);
  assert.equal((await post()).status, 401);
  signedIn = true;
  for (const change of [
    () => {
      role = "viewer";
    },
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
  assert.equal(calls.length, 0);
  capability = true;
  role = "viewer";
  brand = false;
  assert.equal((await post()).status, 403);
  manage = true;
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await post()).status, 200);
  assert.deepEqual(calls[1].actor, {
    id: "72",
    name: "Actual Admin",
    email: "review@example.test",
  });
  assert.equal((await fetch(`${base}?orderId=123%20OR%20TRUE`)).status, 400);
});
