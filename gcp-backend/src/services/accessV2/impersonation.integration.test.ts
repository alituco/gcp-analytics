import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, describe, test } from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/requireAuth";
import { authRoutes } from "../../routes/auth.routes";
import { accessManagementRoutes } from "../../routes/access.routes";
import {
  auditUser,
  blockImpersonatedSecurityActions,
  type ActingRequest,
} from "../auth/impersonation";
import { authenticatedRateKey } from "../auth/authHttp";
import { getAccessExecution } from "./runtime";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
describe(
  "Account switching controls, authority and attribution",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool,
      isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>,
      server: Server,
      base: string;
    let actor: number,
      viewer: number,
      owner: number,
      dbac: number,
      legacy: number,
      plainAdmin: number,
      organization: string,
      store: number;
    const origin = "http://localhost:3040";
    const originalQuery = pool.query,
      originalConnect = pool.connect;
    const previous = {
      AUTH_MODE: process.env.AUTH_MODE,
      AUTH_PUBLIC_ORIGIN: process.env.AUTH_PUBLIC_ORIGIN,
    };
    before(async () => {
      process.env.AUTH_MODE = "legacy";
      process.env.AUTH_PUBLIC_ORIGIN = origin;
      isolated = await createIsolatedAccessTestDatabase("impersonation");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      const franchisee = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Acting synthetic business') RETURNING id",
        )
      ).rows[0].id;
      organization = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Acting test',$1) RETURNING id",
          [franchisee],
        )
      ).rows[0].id;
      store = Number(
        (
          await db.query(
            "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('123','rusty_taco','Acting store',$1) RETURNING id",
            [franchisee],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2020-01-01',true,'Synthetic fixture')",
        [store, organization],
      );
      await db.query(
        "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true) ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=true",
      );
      actor = await user(true);
      viewer = await user();
      owner = await user();
      dbac = await user();
      plainAdmin = await user(false, 1);
      legacy = await user(false, 1);
      await db.query("UPDATE users SET franchisee_id=$2 WHERE id=$1", [
        legacy,
        franchisee,
      ]);
      for (const [id, role] of [
        [viewer, "viewer"],
        [owner, "owner"],
      ] as const) {
        const member = (
          await db.query(
            "INSERT INTO organization_memberships(user_id,organization_id,role,status,store_mode,module_mode) VALUES($1,$2,$3,'active',$4,$5) RETURNING id",
            [
              id,
              organization,
              role,
              role === "owner" ? "all_eligible" : "selected",
              role === "owner" ? "all_approved" : "selected",
            ],
          )
        ).rows[0].id;
        if (role === "viewer") {
          await db.query(
            "INSERT INTO membership_store_selections(membership_id,store_id) VALUES($1,$2)",
            [member, store],
          );
          await db.query(
            "INSERT INTO membership_module_selections(membership_id,module_id) VALUES($1,'daily-sales')",
            [member],
          );
        }
      }
      await db.query(
        "INSERT INTO dbac_access_grants(user_id,access_level) VALUES($1,'manage')",
        [dbac],
      );
      await db.query(
        "CREATE TABLE acting_test_changes(actor_id bigint,effective_id bigint)",
      );
      const app = express(),
        api = express.Router();
      app.use(cookieParser(), express.json());
      api.use(blockImpersonatedSecurityActions);
      api.use(authRoutes, accessManagementRoutes);
      api.get("/rusty/kpis", requireAuth, (req, res) => {
        const request = req as ActingRequest;
        res.json({
          effective: request.auth?.userId,
          actual: request.authActor?.userId,
          rateKey: authenticatedRateKey(req),
          stores: getAccessExecution()?.scopes.rusty_taco?.windows.map(
            (value) => value.storeId,
          ),
        });
      });
      api.post(
        "/dbac/channels/order-pricing",
        requireAuth,
        async (req, res) => {
          const request = req as ActingRequest,
            actual = auditUser(req, request.authz!.user);
          await db.query("INSERT INTO acting_test_changes VALUES($1,$2)", [
            actual.id,
            request.auth!.userId,
          ]);
          res.json({ effective: request.auth!.userId, actual: actual.id });
        },
      );
      app.use("/api", api);
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    });
    after(async () => {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      // Outcome audits are deliberately asynchronous after response completion.
      await new Promise((resolve) => setTimeout(resolve, 50));
      pool.query = originalQuery;
      pool.connect = originalConnect;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
    });
    async function user(platform = false, version = 2) {
      const id = Number(
        (
          await db.query(
            "INSERT INTO users(email,role,is_active,auth_policy) VALUES($1,'admin',true,'legacy') RETURNING id",
            [`acting-${randomUUID()}@example.invalid`],
          )
        ).rows[0].id,
      );
      if (version === 2)
        await db.query(
          "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
          [id],
        );
      if (platform)
        await db.query(
          "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
          [id],
        );
      return id;
    }
    function cookie(id: number) {
      return `${env.COOKIE_NAME}=${jwt.sign({ sub: String(id) }, env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" })}`;
    }
    async function call(
      path: string,
      options: {
        actor?: number;
        target?: number | string;
        method?: string;
        body?: unknown;
        origin?: string | null;
      } = {},
    ) {
      const headers: Record<string, string> = {
        Cookie: cookie(options.actor ?? actor),
        "Content-Type": "application/json",
      };
      if (options.target !== undefined)
        headers["X-Act-As-User"] = String(options.target);
      if (options.origin !== null) headers.Origin = options.origin ?? origin;
      const response = await fetch(`${base}/api${path}`, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
      return {
        status: response.status,
        body: await response.json(),
        cookie: response.headers.get("set-cookie"),
      };
    }
    test("directory and start use the real platform actor while target permissions stay narrow", async () => {
      const directory = await call("/access/admin/accounts?limit=2", {
        target: viewer,
      });
      assert.equal(directory.status, 200);
      assert.equal(directory.body.accounts.length, 2);
      assert(directory.body.nextCursor);
      assert(
        directory.body.accounts.every(
          (value: object) =>
            !Object.keys(value).some((key) => /password|token|hash/i.test(key)),
        ),
      );
      const start = await call("/access/impersonation/start", {
        target: viewer,
        method: "POST",
        body: { targetUserId: owner },
      });
      assert.equal(start.status, 200);
      assert.equal(start.body.impersonation.actor.id, actor);
      assert.equal(start.body.impersonation.targetUserId, owner);
      assert.equal(start.cookie, null);
      const me = await call("/auth/me", { target: viewer });
      assert.equal(me.status, 200);
      assert.equal(me.body.user.id, viewer);
      assert.equal(me.body.user.canSwitchAccounts, true);
      assert.equal(me.body.user.access.canManagePlatform, false);
      assert.equal(me.body.user.canCreatePassword, false);
      assert.equal(me.body.user.authProvider, "impersonation");
      assert.equal(me.body.user.impersonation.actor.id, actor);
      const data = await call("/rusty/kpis", { target: viewer });
      assert.equal(data.status, 200);
      assert.equal(data.body.effective, viewer);
      assert.equal(data.body.actual, actor);
      assert.equal(data.body.rateKey, String(actor));
      assert.deepEqual(data.body.stores, [store]);
      assert.equal(
        (await call("/access/admin/overview", { target: viewer })).status,
        403,
      );
    });
    test("forged selectors and raw legacy admin roles cannot gain platform switching", async () => {
      for (const target of ["0", "01", "1,2", "-1", "9007199254740992", ""])
        assert.equal((await call("/auth/me", { target })).status, 403);
      for (const id of [viewer, plainAdmin])
        assert.equal(
          (await call("/auth/me", { actor: id, target: owner })).status,
          403,
        );
      assert.equal(
        (await call("/access/admin/accounts", { actor: plainAdmin })).status,
        403,
      );
      assert.equal((await call("/auth/me", { target: actor })).status, 403);
    });
    test("full business actions use target capability and audit the actual actor", async () => {
      assert.equal(
        (
          await call("/dbac/channels/order-pricing", {
            target: viewer,
            method: "POST",
            body: {},
          })
        ).status,
        403,
      );
      const result = await call("/dbac/channels/order-pricing", {
        target: dbac,
        method: "POST",
        body: { password: "NEVER-AUDIT", nested: { token: "NEVER-AUDIT" } },
      });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, { effective: dbac, actual: actor });
      const changes = (await db.query("SELECT * FROM acting_test_changes"))
        .rows;
      assert.deepEqual(
        changes.map((row) => [Number(row.actor_id), Number(row.effective_id)]),
        [[actor, dbac]],
      );
      const audit = (
        await db.query(
          "SELECT actor_user_id,details FROM access_audit_events WHERE action='impersonation.request.started' AND target_id=$1",
          [String(dbac)],
        )
      ).rows;
      assert.equal(audit.length, 1);
      assert.equal(Number(audit[0].actor_user_id), actor);
      assert.equal(audit[0].details.effectiveUserId, dbac);
      assert.equal(JSON.stringify(audit).includes("NEVER-AUDIT"), false);
    });
    test("legacy target writes retain the actual v2 actor Origin requirement", async (t) => {
      const priorRequireV2 = process.env.ACCESS_REQUIRE_V2;
      process.env.ACCESS_REQUIRE_V2 = "false"; // Explicitly test the legacy compatibility exception.
      t.after(() => {
        if (priorRequireV2 === undefined) delete process.env.ACCESS_REQUIRE_V2;
        else process.env.ACCESS_REQUIRE_V2 = priorRequireV2;
      });
      for (const suppliedOrigin of [null, "https://untrusted.example.invalid"])
        assert.equal(
          (
            await call("/dbac/channels/order-pricing", {
              target: legacy,
              method: "POST",
              body: {},
              origin: suppliedOrigin,
            })
          ).status,
          403,
        );
      assert.equal(
        (
          await call("/dbac/channels/order-pricing", {
            target: legacy,
            method: "POST",
            body: {},
          })
        ).status,
        200,
      );
    });
    test("missing durable audit prevents the target business action", async () => {
      const before = Number(
        (await db.query("SELECT count(*)::int count FROM acting_test_changes"))
          .rows[0].count,
      );
      await db.query(
        "CREATE FUNCTION reject_acting_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='impersonation.request.started' THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF; RETURN NEW; END $$",
      );
      await db.query(
        "CREATE TRIGGER reject_acting_audit BEFORE INSERT ON access_audit_events FOR EACH ROW EXECUTE FUNCTION reject_acting_audit()",
      );
      try {
        assert.equal(
          (
            await call("/dbac/channels/order-pricing", {
              target: dbac,
              method: "POST",
              body: {},
            })
          ).status,
          503,
        );
      } finally {
        await db.query(
          "DROP TRIGGER reject_acting_audit ON access_audit_events",
        );
        await db.query("DROP FUNCTION reject_acting_audit()");
      }
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*)::int count FROM acting_test_changes",
            )
          ).rows[0].count,
        ),
        before,
      );
    });
    test("control mutations require Origin and invalid/inactive targets never become actor views", async () => {
      for (const path of [
        "/access/impersonation/start",
        "/access/impersonation/stop",
      ])
        assert.equal(
          (
            await call(path, {
              method: "POST",
              body: { targetUserId: viewer },
              origin: null,
            })
          ).status,
          403,
        );
      assert.equal(
        (await call("/auth/me", { target: "999999999999" })).status,
        403,
      );
      await db.query("UPDATE users SET is_active=false WHERE id=$1", [viewer]);
      try {
        assert.equal((await call("/auth/me", { target: viewer })).status, 403);
        assert.equal(
          (
            await call("/access/impersonation/start", {
              method: "POST",
              body: { targetUserId: viewer },
            })
          ).status,
          403,
        );
        const directory = await call("/access/admin/accounts");
        assert.equal(
          directory.body.accounts.find(
            (entry: { id: number }) => entry.id === viewer,
          ).canSwitch,
          false,
        );
      } finally {
        await db.query("UPDATE users SET is_active=true WHERE id=$1", [viewer]);
      }
      const literal = await call("/access/admin/accounts?q=%25");
      assert.equal(literal.status, 200);
      assert.deepEqual(literal.body.accounts, []);
    });
    test("credential, provider and onboarding routes reject switching before handlers", async () => {
      for (const [method, path] of [
        ["POST", "/auth/login"],
        ["POST", "/auth/cognito/password"],
        ["POST", "/auth/cognito/challenge"],
        ["POST", "/auth/cognito/cancel"],
        ["GET", "/auth/cognito/login"],
        ["GET", "/auth/cognito/callback"],
        ["POST", "/auth/google/link"],
        ["POST", "/auth/logout"],
        ["POST", "/access/enrollment/start"],
        ["POST", "/access/enrollment/native-link"],
        ["POST", "/access/invitations/accept"],
      ]) {
        const result = await call(path, { target: viewer, method });
        assert.equal(result.status, 403, path);
        assert.equal(result.body.code, "EXIT_IMPERSONATION_REQUIRED");
        assert.equal(result.cookie, null);
      }
    });
    test("an owner can manage its team but audit provenance remains the platform actor", async () => {
      const result = await call(
        `/access/organizations/${organization}/invitations`,
        {
          target: owner,
          method: "POST",
          body: {
            expectedRevision: Number(
              (
                await db.query(
                  "SELECT revision FROM access_organizations WHERE id=$1",
                  [organization],
                )
              ).rows[0].revision,
            ),
            email: `invite-${randomUUID()}@example.invalid`,
            role: "viewer",
            storeMode: "selected",
            moduleMode: "selected",
            selectedStoreIds: [store],
            selectedModuleIds: ["daily-sales"],
            reason: "Synthetic switched owner",
          },
        },
      );
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const audit = (
        await db.query(
          "SELECT actor_user_id,actor_context_kind,details FROM access_audit_events WHERE action='invitation.create' ORDER BY id DESC LIMIT 1",
        )
      ).rows[0];
      assert.equal(Number(audit.actor_user_id), actor);
      assert.equal(audit.actor_context_kind, "platform");
      assert.equal(audit.details.effectiveUserId, owner);
    });
    test("no target credentials, identity or session is manufactured; exit returns to the real account", async () => {
      const counts = (
        await db.query(
          "SELECT (SELECT count(*)::int FROM user_auth_identities WHERE user_id=$1) identities,(SELECT count(*)::int FROM auth_sessions WHERE user_id=$1) sessions",
          [viewer],
        )
      ).rows[0];
      assert.deepEqual(counts, { identities: 0, sessions: 0 });
      const stop = await call("/access/impersonation/stop", {
        target: viewer,
        method: "POST",
      });
      assert.equal(stop.status, 200);
      assert.equal(stop.cookie, null);
      const own = await call("/auth/me");
      assert.equal(own.body.user.id, actor);
      assert.equal(own.body.user.impersonation, undefined);
      await db.query(
        "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
        [actor],
      );
      try {
        assert.equal((await call("/auth/me", { target: owner })).status, 403);
        assert.equal(
          (
            await call("/access/impersonation/stop", {
              target: owner,
              method: "POST",
            })
          ).status,
          403,
        );
      } finally {
        await db.query(
          "UPDATE platform_admin_assignments SET is_active=true WHERE user_id=$1",
          [actor],
        );
      }
    });
  },
);
