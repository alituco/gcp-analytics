import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import type { AddressInfo } from "node:net";
import test from "node:test";
import jwt from "jsonwebtoken";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import cookieParser from "cookie-parser";
import { pool } from "../../config/db";
import type { DbUser } from "../../repositories/users.repo";

test("real authenticated APIs isolate DBAC grants and reporting profiles without changing restaurant scope", async (t) => {
  const priorRequireV2 = process.env.ACCESS_REQUIRE_V2;
  process.env.ACCESS_REQUIRE_V2 = "false"; // Exercise the explicit legacy-authorization compatibility mode.
  t.after(() => {
    if (priorRequireV2 === undefined) delete process.env.ACCESS_REQUIRE_V2;
    else process.env.ACCESS_REQUIRE_V2 = priorRequireV2;
  });

  const req = createRequire(__filename);
  const user: DbUser = {
    id: 72,
    email: "account@example.test",
    role: "admin",
    password_hash: "unused",
    franchisee_id: 200,
    is_active: true,
    authorization_version: 1,
    access_profile: "standard",
  };
  let grant: "read" | "manage" | null = null;
  let missingGrantTable = false;
  let grantQueries = 0;
  let userLookupError: Error | null = null;
  const restaurantInputs: unknown[] = [];
  let dbacReads = 0;
  let managementWrites = 0;
  const priorAdminRoles = process.env.AUTH_ADMIN_ROLES;
  process.env.AUTH_ADMIN_ROLES = "admin";
  t.after(() => {
    if (priorAdminRoles === undefined) delete process.env.AUTH_ADMIN_ROLES;
    else process.env.AUTH_ADMIN_ROLES = priorAdminRoles;
  });

  // Keep JWT verification, active-user lookup, grant lookup, profile middleware,
  // route registration and restaurant controllers real. Stub only data sources.
  t.mock.method(pool, "query", async (query: unknown, values?: unknown[]) => {
    const sql = String(query);
    if (/FROM public\.dbac_access_grants/i.test(sql)) {
      grantQueries++;
      if (missingGrantTable)
        throw Object.assign(new Error("missing"), { code: "42P01" });
      return { rows: grant ? [{ access_level: grant }] : [] };
    }
    if (/FROM public\.platform_admin_assignments/i.test(sql))
      return { rows: [] };
    if (/FROM\s+users\b/i.test(sql)) {
      if (userLookupError) throw userLookupError;
      return { rows: [user] };
    }
    if (/ORDER BY brand_key/i.test(sql)) {
      return {
        rows: [{ brand_key: "dunn_brothers" }, { brand_key: "rusty_taco" }],
      };
    }
    if (/\)\s+base\s+LEFT\s+JOIN\s+public\.store_site_profile/i.test(sql)) {
      assert.equal(values?.[0], 200);
      return {
        rows: [
          {
            id: 300,
            store_key: "001",
            brand_key: values?.[1],
            display_name: "Existing store 1",
            owner_franchisee_id: 200,
            is_active: true,
            comp: true,
            tags: [],
          },
          {
            id: 301,
            store_key: "002",
            brand_key: values?.[1],
            display_name: "Existing store 2",
            owner_franchisee_id: 200,
            is_active: true,
            comp: false,
            tags: ["test"],
          },
        ],
      };
    }
    if (/FROM franchisees/i.test(sql))
      return { rows: [{ name: "Existing franchisee" }] };
    throw new Error(`Unexpected database query: ${sql}`);
  });

  const stubs: [string, unknown][] = [
    [
      "../dunn/dunnDailySales.service",
      {
        getDunnKpis: async (...input: unknown[]) => {
          restaurantInputs.push(input);
          return { netSales: 100 };
        },
        getDunnHourlySales: async (input: unknown) => {
          restaurantInputs.push(input);
          return { hours: [] };
        },
      },
    ],
    [
      "../dunn/dunnWeeklySales.service",
      {
        getDunnWeeklySummary: async (input: unknown) => {
          restaurantInputs.push(input);
          return { weeks: [] };
        },
        getDunnStoreWeeklyHistory: async (input: unknown) => {
          restaurantInputs.push(input);
          return { storeId: 1 };
        },
      },
    ],
    [
      "../../repositories/dbacSales.repo",
      {
        getDbacSales: async () => {
          dbacReads++;
          return { orders: 1 };
        },
      },
    ],
    [
      "../../repositories/shopifyChannels.repo",
      {
        getChannelAccounts: async () => ({ accounts: [] }),
        previewAssignment: async () => {
          managementWrites++;
          return { previewToken: "test" };
        },
        validateAssignment: (input: unknown) => input,
      },
    ],
  ];
  for (const [name, value] of stubs) {
    const id = req.resolve(name);
    const old = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (old) req.cache[id] = old;
      else delete req.cache[id];
    });
  }
  const { env } = req("../../config/env") as typeof import("../../config/env");
  const { createApp } = req("../../app") as typeof import("../../app");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  // Token role/email are intentionally stale. Database identity/grants win.
  const cookie = `${env.COOKIE_NAME}=${jwt.sign({ sub: user.id, role: "admin", email: "stale@example.test" }, env.JWT_SECRET)}`;
  const call = (path: string, method = "GET", body: unknown = {}) =>
    fetch(`${base}${path}`, {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      ...(method === "POST" || method === "PUT"
        ? { body: JSON.stringify(body) }
        : {}),
    });
  const sales = "/dbac/sales?start=2026-09-01&end=2026-09-30";
  assert.equal((await fetch(`${base}${sales}`)).status, 401);
  assert.equal(
    (await call(sales)).status,
    200,
    "administrators can read DBAC without a stored grant",
  );
  assert.equal(
    (await call("/dbac/channels/preview", "POST")).status,
    200,
    "administrators can manage DBAC without a stored grant",
  );
  const existingStores = await (
    await call("/stores?brand=dunn_brothers")
  ).json();

  grant = "read";
  assert.equal((await call(sales)).status, 200);
  assert.equal(
    (await call("/dbac/channels/preview", "POST")).status,
    200,
    "a stored read grant does not limit administrators",
  );
  missingGrantTable = true;
  assert.equal((await call(sales)).status, 200);
  assert.equal(
    (await call("/dbac/channels/preview", "POST")).status,
    200,
    "administrator access does not depend on the grants table",
  );
  assert.equal(grantQueries, 0, "administrators never query explicit grants");
  missingGrantTable = false;
  user.role = "viewer";
  grant = null;
  managementWrites = 0;
  dbacReads = 0;
  assert.equal(
    (await call(sales)).status,
    403,
    "an ordinary restaurant user without a grant cannot open Shopify",
  );
  const standardBaseline = await (await call("/auth/me")).json();
  assert.equal(standardBaseline.user.accessProfile, "standard");
  const standardBrands = await (await call("/auth/brands")).json();
  assert.deepEqual(standardBrands.brands, ["dunn_brothers", "rusty_taco"]);
  const rustyStores = await (await call("/stores?brand=rusty_taco")).json();
  assert.equal(
    (await call("/dunn/kpis?asOf=2026-09-30&storeIds=1")).status,
    200,
  );

  grant = "read";
  assert.equal((await call(sales)).status, 200);
  assert.equal((await call("/dbac/channels/accounts")).status, 200);
  assert.equal((await call("/dbac/channels/preview", "POST")).status, 403);
  assert.equal(managementWrites, 0);
  const additiveRead = await (await call("/auth/me")).json();
  assert.equal(additiveRead.user.accessProfile, "standard");
  assert.equal(additiveRead.user.role, "viewer");
  assert.deepEqual(
    additiveRead.user.capabilities,
    [...standardBaseline.user.capabilities, "dbac.sales.read"].sort(),
  );
  assert.deepEqual(await (await call("/auth/brands")).json(), standardBrands);
  assert.deepEqual(
    await (await call("/stores?brand=dunn_brothers")).json(),
    existingStores,
  );
  assert.deepEqual(
    await (await call("/stores?brand=rusty_taco")).json(),
    rustyStores,
  );

  grant = "manage";
  assert.equal((await call(sales)).status, 200);
  assert.equal((await call("/dbac/channels/preview", "POST")).status, 200);
  assert.equal(managementWrites, 1);
  const additiveManage = await (await call("/auth/me")).json();
  assert.equal(additiveManage.user.accessProfile, "standard");
  assert.equal(additiveManage.user.role, "viewer");
  assert.deepEqual(
    additiveManage.user.capabilities,
    [
      ...standardBaseline.user.capabilities,
      "dbac.sales.read",
      "dbac.sales.manage",
    ].sort(),
  );
  assert.equal((await call("/dunn/admin/lto-campaigns")).status, 403);
  assert.equal(
    (
      await call("/store-site-profiles/300", "PUT", {
        brandKey: "dunn_brothers",
      })
    ).status,
    403,
  );

  grant = null;
  assert.equal((await call(sales)).status, 403);
  assert.equal((await call("/dbac/channels/preview", "POST")).status, 403);
  const additiveRevoked = await (await call("/auth/me")).json();
  assert.equal(additiveRevoked.user.accessProfile, "standard");
  assert.deepEqual(
    additiveRevoked.user.capabilities,
    standardBaseline.user.capabilities,
  );
  assert.deepEqual(await (await call("/auth/brands")).json(), standardBrands);
  assert.deepEqual(
    await (await call("/stores?brand=dunn_brothers")).json(),
    existingStores,
  );
  assert.deepEqual(
    await (await call("/stores?brand=rusty_taco")).json(),
    rustyStores,
  );
  assert.equal(
    (await call("/dunn/kpis?asOf=2026-09-30&storeIds=1")).status,
    200,
  );
  assert.deepEqual(restaurantInputs[0], restaurantInputs[1]);
  missingGrantTable = true;
  assert.equal((await call(sales)).status, 403);
  assert.deepEqual(
    (await (await call("/auth/me")).json()).user.capabilities,
    standardBaseline.user.capabilities,
  );
  missingGrantTable = false;
  grant = "read";
  user.is_active = false;
  assert.equal((await call(sales)).status, 403);
  user.is_active = true;

  restaurantInputs.length = 0;
  managementWrites = 0;
  dbacReads = 0;
  user.access_profile = "dbac_reporting";
  grantQueries = 0;
  const me = await (await call("/auth/me")).json();
  assert.equal(
    grantQueries,
    1,
    "authorization is reused only within this request",
  );
  assert.equal(me.user.accessProfile, "dbac_reporting");
  assert.equal(me.user.role, "viewer");
  assert.deepEqual(me.user.accessibleBrands, ["dunn_brothers", "rusty_taco"]);
  assert.deepEqual(me.user.capabilities, ["analytics.read", "dbac.sales.read"]);
  assert.equal((await call(sales)).status, 200);
  assert.deepEqual(await (await call("/auth/brands")).json(), {
    brands: ["dunn_brothers"],
  });
  assert.deepEqual(
    await (await call("/stores?brand=dunn_brothers")).json(),
    existingStores,
  );
  assert.equal((await call("/stores?brand=rusty_taco")).status, 403);
  assert.equal(
    (await call("/stores?brand=dunn_brothers&brand=rusty_taco")).status,
    403,
  );

  // These use actual controllers and their existing franchisee/store checks.
  assert.equal(
    (await call("/dunn/kpis?asOf=2026-09-30&storeIds=1")).status,
    200,
  );
  assert.equal(
    (await call("/dunn/weekly-summary?asOf=2026-09-30")).status,
    200,
  );
  assert.equal((await call("/dunn/hourly-sales?asOf=2026-09-30")).status, 200);
  assert.equal(
    (await call("/dunn/store-weekly-history?storeId=1")).status,
    200,
  );
  assert.deepEqual(restaurantInputs, [
    ["2026-09-30", "1D", [1], [1]],
    { weeks: 12, asOf: "2026-09-30", storeIds: [1, 2] },
    {
      asOf: "2026-09-30",
      period: "WTD",
      allowedStoreIdNums: [1, 2],
      selectedStoreIdNum: null,
    },
    { storeId: 1, weeks: 12, asOf: undefined, storeIds: [1, 2] },
  ]);
  for (const path of [
    "/dunn/kpis?asOf=2026-09-30&storeIds=999",
    "/dunn/weekly-summary?storeIds=999",
    "/dunn/hourly-sales?asOf=2026-09-30&store=999",
    "/dunn/store-weekly-history?storeId=999",
  ]) {
    assert.equal((await call(path)).status, 403, path);
  }
  assert.equal(restaurantInputs.length, 4);

  // Real legacy and newer protected routes must reject direct API bypasses.
  for (const [path, method] of [
    ["/dunn/reciprofity/recipes", "GET"],
    ["/dunn/reciprofity/recipes/1/tags", "PUT"],
    ["/dunn/export/daily-sales-traffic/stores", "GET"],
    ["/dunn/export/daily-sales-traffic", "POST"],
    ["/dunn/plum/labor-trend", "GET"],
    ["/dunn/plum/labor-trends", "POST"],
    ["/dunn/hot-cold-analysis", "GET"],
    ["/dunn/admin/lto-campaigns", "GET"],
    ["/dunn/historical-checks", "GET"],
    ["/store-site-profiles", "GET"],
    ["/store-site-profiles/300/tags", "PUT"],
    ["/dunn/cogs/items", "GET"],
    ["/reports/daily-flash", "GET"],
    ["/rusty/kpis", "GET"],
  ])
    assert.equal((await call(path, method)).status, 403, `${method} ${path}`);

  assert.equal((await call("/dbac/channels/accounts")).status, 200);
  assert.equal((await call("/dbac/channels/accounts", "HEAD")).status, 200);
  assert.equal((await call("/dbac/channels/preview", "POST")).status, 403);
  assert.equal(managementWrites, 0);
  grant = "manage";
  assert.equal((await call("/dbac/channels/preview", "POST")).status, 200);
  assert.equal(managementWrites, 1);
  // Elevating DBAC management does not open unrelated restaurant management.
  assert.equal((await call("/dunn/reciprofity/recipes")).status, 403);

  grant = null;
  assert.equal(
    (await call(sales)).status,
    403,
    "revocation applies with the same JWT on the next request",
  );
  const revoked = await (await call("/auth/me")).json();
  assert.equal(revoked.user.accessProfile, "dbac_reporting");
  assert.deepEqual(revoked.user.capabilities, ["analytics.read"]);
  for (const path of [
    "/dunn/reciprofity/recipes",
    "/dunn/export/daily-sales-traffic/stores",
    "/dunn/plum/labor-trend",
    "/dunn/hot-cold-analysis",
    "/dunn/admin/lto-campaigns",
  ]) {
    assert.equal(
      (await call(path)).status,
      403,
      `revocation preserves restrictions: ${path}`,
    );
  }
  assert.equal(
    (await call("/dunn/kpis?asOf=2026-09-30&storeIds=1")).status,
    200,
  );
  assert.equal(
    (await call("/dunn/weekly-summary?asOf=2026-09-30")).status,
    200,
  );
  assert.equal((await call("/dunn/hourly-sales?asOf=2026-09-30")).status, 200);
  assert.deepEqual(
    await (await call("/stores?brand=dunn_brothers")).json(),
    existingStores,
  );
  missingGrantTable = true;
  assert.equal(
    (await call(sales)).status,
    403,
    "non-admin reporting accounts without grant storage deny safely",
  );
  missingGrantTable = false;
  grant = "manage";
  user.role = "admin";
  user.is_active = false;
  assert.equal((await call(sales)).status, 403);
  assert.equal((await call("/stores?brand=dunn_brothers")).status, 403);
  assert.equal(dbacReads, 1);

  // Exercise the actual middleware with a legacy consumer of req.auth and an
  // Express error handler, so a rejected lookup cannot hang or escape next().
  const { requireAuth } = req(
    "../../middleware/requireAuth",
  ) as typeof import("../../middleware/requireAuth");
  const legacyApp = express();
  legacyApp.use(cookieParser());
  legacyApp.get("/api/legacy-admin", requireAuth, (request, response) => {
    response.json((request as Request & { auth?: unknown }).auth);
  });
  const forwardedErrors: unknown[] = [];
  legacyApp.use(
    (
      error: unknown,
      _request: Request,
      response: Response,
      _next: NextFunction,
    ) => {
      void _next; // Express recognizes error handlers by their four arguments.
      forwardedErrors.push(error);
      response.status(503).json({ error: "authorization_unavailable" });
    },
  );
  const legacyServer = legacyApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => legacyServer.once("listening", resolve));
  t.after(() => legacyServer.close());
  const legacyUrl = `http://127.0.0.1:${(legacyServer.address() as AddressInfo).port}/api/legacy-admin`;
  user.is_active = true;
  user.role = "viewer";
  user.access_profile = "standard";
  grant = null;
  const freshIdentity = await fetch(legacyUrl, { headers: { Cookie: cookie } });
  assert.equal(freshIdentity.status, 200);
  assert.deepEqual(await freshIdentity.json(), {
    userId: user.id,
    email: user.email,
    role: "viewer",
  });
  userLookupError = new Error("database unavailable");
  const failedLookup = await fetch(legacyUrl, { headers: { Cookie: cookie } });
  assert.equal(failedLookup.status, 503);
  assert.deepEqual(await failedLookup.json(), {
    error: "Authentication temporarily unavailable",
    code: "TEMPORARILY_UNAVAILABLE",
  });
  assert.deepEqual(
    forwardedErrors,
    [],
    "auth failures are sanitized before reaching generic error logging",
  );
});
