import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, describe, test } from "node:test";
import type { Server } from "node:http";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/requireAuth";
import { me } from "../../controllers/auth.controller";
import { getStores } from "../../controllers/stores.controller";
import { runPlumManualIngestion } from "../../controllers/rusty.controller";
import { getAccessExecution } from "./runtime";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
describe(
  "Access enforcement through real cookies, middleware and PostgreSQL",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    let server: Server;
    let base: string;
    let userId: number;
    let org: string;
    let member: string;
    let mine: number;
    let cookie: string;
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const originalOrigin = process.env.AUTH_PUBLIC_ORIGIN;
    before(async () => {
      process.env.AUTH_PUBLIC_ORIGIN = "http://localhost:3040";
      isolated = await createIsolatedAccessTestDatabase("http");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.connect = db.connect.bind(db);
      pool.query = db.query.bind(db);
      const groups = await db.query(
        "INSERT INTO franchisees(name) VALUES('Mine'),('Other') RETURNING id",
      );
      const stores = await db.query(
        "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('001','rusty_taco','Mine',$1),('002','rusty_taco','Other',$2) RETURNING id",
        groups.rows.map((r) => r.id),
      );
      mine = Number(stores.rows[0].id);
      const person = await db.query(
        "INSERT INTO users(email,password_hash,role,franchisee_id) VALUES('access-http@example.invalid',NULL,'admin',$1) RETURNING id",
        [groups.rows[0].id],
      );
      userId = Number(person.rows[0].id);
      org = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Mine',$1) RETURNING id",
          [groups.rows[0].id],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [userId],
      );
      member = (
        await db.query(
          "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'owner','all_eligible','all_approved') RETURNING id",
          [userId, org],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true) ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=true",
      );
      await db.query(
        "INSERT INTO store_ownership_periods(store_id,organization_id,is_current,evidence) VALUES($1,$2,true,'Synthetic ownership fixture')",
        [mine, org],
      );
      await db.query(
        "INSERT INTO dbac_access_grants(user_id,access_level) VALUES($1,'read')",
        [userId],
      );
      const app = express();
      app.use(cookieParser());
      app.get("/api/auth/me", requireAuth, me);
      app.post(
        "/api/rusty/plum/manual-ingestion",
        express.json(),
        requireAuth,
        runPlumManualIngestion,
      );
      app.post(
        `/api/access/organizations/${org}/invitations`,
        requireAuth,
        (_req, res) => res.json({ reached: true }),
      );
      app.get("/api/stores", requireAuth, getStores);
      for (const path of [
        "/api/rusty/plum/settings",
        "/api/dbac/sales",
        "/api/new-unclassified-route",
      ])
        app.get(path, requireAuth, (_req, res) =>
          res.json({ context: getAccessExecution()?.context?.kind }),
        );
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      cookie = `${env.COOKIE_NAME}=${jwt.sign({ sub: userId, role: "admin" }, env.JWT_SECRET, { expiresIn: "5m" })}`;
    });
    after(async () => {
      if (originalOrigin === undefined) delete process.env.AUTH_PUBLIC_ORIGIN;
      else process.env.AUTH_PUBLIC_ORIGIN = originalOrigin;
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      pool.connect = originalConnect;
      pool.query = originalQuery;
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
    });
    const get = (path: string, context?: string) =>
      fetch(`${base}${path}`, {
        headers: {
          Cookie: cookie,
          ...(context ? { "X-Access-Context": context } : {}),
        },
      });
    test("a signed old admin cookie cannot restore legacy stores or admin capabilities", async () => {
      const bootstrap = await get("/api/auth/me");
      assert.equal(bootstrap.status, 200);
      const payload = await bootstrap.json();
      assert.equal(payload.user.role, "viewer");
      assert.deepEqual(payload.user.accessibleBrands, ["rusty_taco"]);
      assert.deepEqual(payload.user.capabilities.sort(), [
        "analytics.read",
        "dbac.sales.read",
      ]);
      assert.equal(payload.user.access.selectedContext, "account");
      const accountRoster = await get(
        "/api/stores?brand=rusty_taco&accessModule=daily-sales",
      );
      assert.equal(accountRoster.status, 200);
      assert.deepEqual(
        (await accountRoster.json()).stores.map((s: { id: number }) =>
          Number(s.id),
        ),
        [mine],
      );
      assert.equal((await get("/api/stores?brand=rusty_taco")).status, 403);
      const scoped = await get(
        "/api/stores?brand=rusty_taco",
        `organization:${org}`,
      );
      assert.equal(scoped.status, 200);
      assert.equal(scoped.headers.get("cache-control"), "private, no-store");
      assert.deepEqual(
        (await scoped.json()).stores.map((s: { id: number }) => Number(s.id)),
        [mine],
      );
      assert.equal(
        (await get("/api/rusty/plum/settings", `organization:${org}`)).status,
        403,
      );
      assert.equal(
        (await get("/api/rusty/plum/settings", "platform")).status,
        403,
      );
      assert.equal(
        (await get("/api/new-unclassified-route", `organization:${org}`))
          .status,
        403,
      );
    });
    test("MOOYAH Run follows the current platform assignment and selected context on the same cookie", async () => {
      const run = (context?: string) =>
        fetch(`${base}/api/rusty/plum/manual-ingestion`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: "http://localhost:3040",
            "Content-Type": "application/json",
            ...(context ? { "X-Access-Context": context } : {}),
          },
          // A validation failure proves the authorized request reached the controller
          // without creating a job or contacting Plum.
          body: JSON.stringify({ brandKey: "mooyah", targetDate: "invalid" }),
        });
      assert.equal((await run()).status, 403);
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id, is_active) VALUES ($1, true)",
        [userId],
      );
      try {
        const allowed = await run("platform");
        assert.equal(allowed.status, 400);
        assert.equal(
          (await allowed.json()).detail,
          "targetDate must be YYYY-MM-DD",
        );
        assert.equal((await run(`organization:${org}`)).status, 403);
      } finally {
        await db.query(
          "UPDATE platform_admin_assignments SET is_active = false WHERE user_id = $1",
          [userId],
        );
      }
      assert.equal((await run()).status, 403);
    });
    test("old-session v2 mutations still require the configured browser origin", async () => {
      const request = (origin?: string) =>
        fetch(`${base}/api/access/organizations/${org}/invitations`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            "X-Access-Context": `organization:${org}`,
            ...(origin ? { Origin: origin } : {}),
          },
        });
      assert.equal((await request()).status, 403);
      assert.equal(
        (await request("https://untrusted.example.invalid")).status,
        403,
      );
      assert.equal((await request("http://localhost:3040")).status, 200);
    });
    test("DBAC uses its own context and revocation is checked with the same existing cookie", async () => {
      assert.equal(
        (await get("/api/dbac/sales", `organization:${org}`)).status,
        403,
      );
      const allowed = await get("/api/dbac/sales", "dbac");
      assert.equal(allowed.status, 200);
      assert.equal((await allowed.json()).context, "dbac");
      await db.query("DELETE FROM dbac_access_grants WHERE user_id=$1", [
        userId,
      ]);
      assert.equal((await get("/api/dbac/sales", "dbac")).status, 403);
    });
    test("removing a module or membership closes data immediately, without logging in again", async () => {
      await db.query(
        "UPDATE public.brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco' AND module_id='daily-sales'",
      );
      assert.equal(
        (await get("/api/stores?brand=rusty_taco", `organization:${org}`))
          .status,
        403,
      );
      await db.query(
        "UPDATE public.brand_module_approvals SET enabled=true WHERE brand_key='rusty_taco' AND module_id='daily-sales'",
      );
      await db.query(
        "UPDATE organization_memberships SET status='revoked' WHERE id=$1",
        [member],
      );
      assert.equal(
        (await get("/api/stores?brand=rusty_taco", `organization:${org}`))
          .status,
        403,
      );
      assert.equal(
        (await get("/api/auth/me", `organization:${org}`)).status,
        403,
      );
      const bootstrap = await (await get("/api/auth/me")).json();
      assert.equal(bootstrap.user.access.selectedContext, "account");
      assert.deepEqual(bootstrap.user.access.contexts, []);
    });
    test("global inactivity closes both existing-session bootstrap and data", async () => {
      await db.query("UPDATE users SET is_active=false WHERE id=$1", [userId]);
      assert.equal((await get("/api/auth/me")).status, 403);
      assert.equal(
        (await get("/api/stores?brand=rusty_taco", `organization:${org}`))
          .status,
        403,
      );
    });
  },
);
