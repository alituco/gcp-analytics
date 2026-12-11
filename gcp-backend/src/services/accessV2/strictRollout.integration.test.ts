import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import type { Server } from "node:http";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/requireAuth";
import { me } from "../../controllers/auth.controller";
import { getStores } from "../../controllers/stores.controller";
import { getAccessExecution } from "./runtime";
import { type ActingRequest } from "../auth/impersonation";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
test(
  "strict rollout blocks unmigrated direct and switched accounts; old cookies obey V2 brand releases and preserved corporate grants",
  { skip: !accessDatabaseConfigured },
  async () => {
    const previous = {
      AUTH_MODE: process.env.AUTH_MODE,
      AUTH_PUBLIC_ORIGIN: process.env.AUTH_PUBLIC_ORIGIN,
      ACCESS_REQUIRE_V2: process.env.ACCESS_REQUIRE_V2,
    };
    process.env.AUTH_MODE = "legacy";
    process.env.AUTH_PUBLIC_ORIGIN = "http://localhost:3040";
    delete process.env.ACCESS_REQUIRE_V2; // The safe behavior must be the default.
    const isolated = await createIsolatedAccessTestDatabase("strict_rollout");
    const db = createAccessTestPool(isolated.databaseUrl);
    const originalQuery = pool.query,
      originalConnect = pool.connect;
    pool.query = db.query.bind(db);
    pool.connect = db.connect.bind(db);
    let server: Server | undefined;
    try {
      const groups = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Strict member'),('Other franchisee') RETURNING id",
        )
      ).rows.map((r) => r.id);
      const organization = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Strict member',$1) RETURNING id",
          [groups[0]],
        )
      ).rows[0].id;
      const stores = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('8101','rusty_taco','My Rusty',$1),('8102','dunn_brothers','My Dunn',$1),('8103','rusty_taco','Other Rusty',$2),('8104','dunn_brothers','Other Dunn',$2) RETURNING id,brand_key",
          groups,
        )
      ).rows;
      const users = (
        await db.query(
          "INSERT INTO users(email,role,auth_policy,franchisee_id) VALUES('strict-platform@example.invalid','admin','legacy',NULL),('strict-franchisee@example.invalid','admin','legacy',$1),('strict-corporate@example.invalid','admin','legacy',NULL),('strict-unknown@example.invalid','admin','legacy',$1) RETURNING id",
          [groups[0]],
        )
      ).rows.map((r) => Number(r.id));
      const [platform, franchisee, corporate, unknown] = users;
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [platform],
      );
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
        [platform],
      );
      await db.query(
        "INSERT INTO brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',false),('rusty_taco','weekly-sales',false),('rusty_taco','hourly-sales',false),('dunn_brothers','daily-sales',true),('dunn_brothers','weekly-sales',true),('dunn_brothers','hourly-sales',true),('dunn_brothers','dunn-hot-cold-analysis',true)",
      );
      const cookies = new Map(
        users.map((id) => [
          id,
          `${env.COOKIE_NAME}=${jwt.sign({ sub: String(id), role: "admin", brands: ["rusty_taco", "dunn_brothers"], authorization_version: 1 }, env.JWT_SECRET, { expiresIn: "1h" })}`,
        ]),
      );
      const app = express();
      app.use(cookieParser(), express.json());
      app.get("/api/auth/me", requireAuth, me);
      app.get("/api/stores", requireAuth, getStores);
      const paths = [
        "/rusty/kpis",
        "/rusty/weekly-summary",
        "/rusty/hourly-sales",
        "/dunn/kpis",
        "/dunn/weekly-summary",
        "/dunn/hourly-sales",
        "/dunn/hot-cold-analysis",
        "/rusty/franchisee-scorecard",
        "/rusty/royalty",
        "/store-site-profiles",
        "/dunn/historical-checks",
        "/dbac/sales",
      ];
      for (const path of paths)
        app.get(`/api${path}`, requireAuth, (req, res) => {
          const auth = req as ActingRequest;
          res.json({
            effectiveUserId: auth.auth!.userId,
            role: auth.auth!.role,
            stores:
              getAccessExecution()?.scopes.dunn_brothers?.windows.map(
                (w) => w.storeId,
              ) ?? [],
          });
        });
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const request = async (
        id: number,
        path: string,
        target?: number,
        context?: string,
      ) => {
        const response = await fetch(`${base}/api${path}`, {
          headers: {
            Cookie: cookies.get(id)!,
            ...(target === undefined
              ? {}
              : { "X-Act-As-User": String(target) }),
            ...(context === undefined ? {} : { "X-Access-Context": context }),
          },
        });
        return { status: response.status, body: await response.json() };
      };
      for (const context of [
        undefined,
        "account",
        "platform",
        `organization:${organization}`,
      ]) {
        for (const path of ["/auth/me", "/rusty/kpis", "/dbac/sales"]) {
          for (const response of [
            await request(unknown, path, undefined, context),
            await request(platform, path, unknown, context),
          ]) {
            assert.equal(response.status, 403);
            assert.equal(response.body.code, "ACCESS_MIGRATION_REQUIRED");
          }
        }
      }
      // Model reviewed migration grants while retaining the exact pre-migration
      // JWT and legacy role column: neither is allowed to determine authority.
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced'),($2,'v2_enforced')",
        [franchisee, corporate],
      );
      await db.query(
        "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'viewer','all_eligible','all_approved')",
        [franchisee, organization],
      );
      const profile = (
        await db.query(
          "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,'corporate_viewer','all') RETURNING id",
          [corporate],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO staff_module_grants(profile_id,module_id,action) VALUES($1,'daily-sales','read'),($1,'daily-sales','export'),($1,'store-profiles','read')",
        [profile],
      );
      await db.query(
        "INSERT INTO dbac_access_grants(user_id,access_level) VALUES($1,'read')",
        [corporate],
      );
      const expectedDunn = [
        "daily-sales",
        "dunn-hot-cold-analysis",
        "hourly-sales",
        "weekly-sales",
      ];
      for (const switched of [false, true]) {
        const call = (path: string, context?: string) =>
          request(
            switched ? platform : franchisee,
            path,
            switched ? franchisee : undefined,
            context,
          );
        for (const context of [
          undefined,
          "account",
          `organization:${organization}`,
        ]) {
          const me = await call("/auth/me", context);
          assert.equal(me.status, 200);
          assert.equal(me.body.user.role, "viewer");
          assert.deepEqual(
            me.body.user.access.effectiveModulesByBrand.rusty_taco ?? [],
            [],
          );
          assert.deepEqual(
            [
              ...me.body.user.access.effectiveModulesByBrand.dunn_brothers,
            ].sort(),
            expectedDunn,
          );
          for (const path of [
            "/rusty/kpis",
            "/rusty/weekly-summary",
            "/rusty/hourly-sales",
            "/rusty/franchisee-scorecard",
            "/rusty/royalty",
            "/store-site-profiles?brand=dunn_brothers",
            "/dunn/historical-checks",
            "/dbac/sales",
          ])
            assert.equal((await call(path, context)).status, 403, path);
          for (const path of [
            "/dunn/kpis",
            "/dunn/weekly-summary",
            "/dunn/hourly-sales",
            "/dunn/hot-cold-analysis",
          ]) {
            const allowed = await call(path, context);
            assert.equal(allowed.status, 200, path);
            assert.equal(allowed.body.effectiveUserId, franchisee);
            assert.deepEqual(allowed.body.stores, [Number(stores[1].id)]);
          }
        }
        assert.equal((await call("/rusty/kpis", "platform")).status, 403);
      }
      for (const switched of [false, true]) {
        const call = (path: string) =>
          request(
            switched ? platform : corporate,
            path,
            switched ? corporate : undefined,
          );
        const me = await call("/auth/me");
        assert.equal(me.status, 200);
        assert.deepEqual(
          [...me.body.user.access.effectiveModulesByBrand.rusty_taco].sort(),
          ["daily-sales", "export-data", "store-profiles"],
        );
        assert.deepEqual(
          [...me.body.user.access.effectiveModulesByBrand.dunn_brothers].sort(),
          ["daily-sales", "export-data", "store-profiles"],
        );
        assert.equal((await call("/rusty/kpis")).status, 200);
        assert.equal((await call("/dbac/sales")).status, 200);
        const roster = await call(
          "/stores?brand=rusty_taco&accessModule=daily-sales",
        );
        assert.equal(roster.status, 200);
        assert.deepEqual(
          roster.body.stores
            .map((s: { id: number }) => Number(s.id))
            .sort((a: number, b: number) => a - b),
          [Number(stores[0].id), Number(stores[2].id)],
        );
      }
      assert.equal((await request(unknown, "/auth/me")).status, 403);
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int count FROM brand_module_approvals WHERE brand_key='rusty_taco' AND enabled",
          )
        ).rows[0].count,
        0,
      );
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int count FROM staff_module_grants WHERE profile_id=$1",
            [profile],
          )
        ).rows[0].count,
        3,
      );
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      pool.query = originalQuery;
      pool.connect = originalConnect;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await db.end();
      await isolated.cleanup();
    }
  },
);
