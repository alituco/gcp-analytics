import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import express from "express";
import type { AddressInfo } from "node:net";

test("authenticated DBAC reads enforce explicit grants, input validation and unavailable-data errors", async (t) => {
  const req = createRequire(__filename);
  let signedIn = true,
    role = "admin",
    brandAccess = true,
    capability = false,
    unavailable = false;
  const calls: unknown[][] = [];
  const replacements: [string, unknown][] = [
    [
      "../../repositories/dbacFiscalPeriods.repo",
      {
        getDbacFiscalPeriods: async () => ({
          today: "2026-10-07",
          periods: [],
        }),
      },
    ],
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
          hasBrandAccess: (brand: string) =>
            brandAccess && brand === "dunn_brothers",
          hasCapability: (name: string) =>
            capability && name === "dbac.sales.read",
        }),
      },
    ],
    [
      "../../repositories/dbacSales.repo",
      {
        getDbacWorkbookExclusions: async (year: number | "all") => ({
          year,
          coverage: { start: "2024-12-29", end: "2026-10-02" },
          total: 1,
          periods: [{ key: `${year}-P7`, orders: [{ number: "#43422" }] }],
        }),
        getDbacSales: async (...args: unknown[]) => {
          calls.push(args);
          if (unavailable)
            throw Object.assign(
              new Error("Shopify serving tables unavailable."),
              { status: 503 },
            );
          return { current: { orders: 1 } };
        },
        getDbacOrders: async (...args: unknown[]) => {
          calls.push(args);
          return { orders: [], total: 0 };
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
  const routeId = req.resolve("../../routes/dbacSales.routes"),
    oldRoute = req.cache[routeId];
  delete req.cache[routeId];
  t.after(() => {
    if (oldRoute) req.cache[routeId] = oldRoute;
    else delete req.cache[routeId];
  });
  const app = express();
  app.use(req(routeId).dbacSalesRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path = "sales", query = "") =>
    fetch(`${base}/dbac/${path}?start=2026-09-01&end=2026-09-30${query}`);
  signedIn = false;
  assert.equal((await get()).status, 401);
  assert.equal((await get("fiscal-periods")).status, 401);
  assert.equal((await get("workbook-exclusions", "&year=2026")).status, 401);
  signedIn = true;
  role = "viewer";
  assert.equal((await get()).status, 403);
  assert.equal((await get("fiscal-periods")).status, 403);
  assert.equal((await get("workbook-exclusions", "&year=2026")).status, 403);
  role = "admin";
  brandAccess = false;
  assert.equal((await get()).status, 403);
  assert.equal((await get("fiscal-periods")).status, 403);
  brandAccess = true;
  capability = false;
  assert.equal((await get()).status, 403);
  assert.equal((await get("fiscal-periods")).status, 403);
  capability = true;
  role = "viewer";
  brandAccess = false;
  const allExclusions = await get("workbook-exclusions");
  assert.equal(allExclusions.status, 200);
  assert.equal((await allExclusions.json()).year, "all");
  assert.equal(
    (await (await get("workbook-exclusions", "&year=all")).json()).year,
    "all",
  );
  assert.equal((await get("workbook-exclusions", "&year=bad")).status, 400);
  assert.equal(
    (await get("workbook-exclusions", "&year=2025&year=2026")).status,
    400,
  );
  const exclusions = await get("workbook-exclusions", "&year=2026");
  assert.equal(exclusions.status, 200);
  assert.equal(exclusions.headers.get("cache-control"), "no-store");
  assert.equal((await exclusions.json()).periods[0].orders[0].number, "#43422");
  const calendar = await get("fiscal-periods");
  assert.equal(calendar.status, 200);
  assert.equal(calendar.headers.get("cache-control"), "no-store");
  assert.equal((await calendar.json()).today, "2026-10-07");
  assert.equal((await get("sales", "&payments=bad")).status, 400);
  assert.equal((await get("orders", "&pageSize=500")).status, 400);
  assert.equal(calls.length, 0);
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    (await get("orders", "&q=%23123&page=2&pageSize=10")).status,
    200,
  );
  assert.deepEqual(calls[1].slice(1), [2, 10, "#123"]);
  unavailable = true;
  assert.equal((await get()).status, 503);
});
