import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import express from "express";
import type { AddressInfo } from "node:net";

test("overview route enforces admin, authentication, brand and store scope", async (t) => {
  const req = createRequire(__filename);
  let signedIn = true;
  let role = "admin";
  const calls: unknown[][] = [];
  const replacements: [string, unknown][] = [
    [
      "../../middleware/requireAuth",
      {
        requireAuth: (
          _r: unknown,
          s: express.Response,
          next: express.NextFunction,
        ) =>
          signedIn ? next() : s.status(401).json({ error: "unauthorized" }),
      },
    ],
    [
      "../auth/authorization.service",
      {
        requireRequestAuthContext: async () => ({
          role,
          hasBrandAccess: (b: string) => b === "dunn_brothers",
          hasCapability: (c: string) => c === "analytics.read",
          accessibleStoreIdsByBrand: { dunn_brothers: [10, 11] },
        }),
      },
    ],
    [
      "../../repositories/ezcaterOverview.repo",
      {
        getEzcaterOverview: async (...args: unknown[]) => {
          calls.push(args);
          return { totals: {} };
        },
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
  const routeId = req.resolve("../../routes/ezcaterOverview.routes");
  delete req.cache[routeId];
  t.after(() => {
    delete req.cache[routeId];
  });
  const app = express();
  app.use(req(routeId).ezcaterOverviewRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (brand: string, extra = "") =>
    fetch(
      `${base}/catering/${brand}/overview?start=2026-07-01&end=2026-09-17${extra}`,
    );
  assert.equal((await get("rusty_taco")).status, 403);
  assert.equal((await get("mooyah")).status, 403);
  assert.equal((await get("dunn_brothers", "&storeId=999")).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await get("dunn_brothers", "&storeId=10")).status, 200);
  assert.deepEqual(calls[0], [
    "dunn_brothers",
    [10, 11],
    { start: "2026-07-01", end: "2026-09-17", storeIds: [10] },
  ]);
  signedIn = false;
  assert.equal((await get("dunn_brothers")).status, 401);
  signedIn = true;
  role = "viewer";
  assert.equal((await get("dunn_brothers")).status, 403);
  assert.equal(calls.length, 1);
});
