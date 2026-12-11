import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, afterEach, before, describe, test } from "node:test";
import type { Pool } from "pg";
import express, { type Request } from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/requireAuth";
import { hashToken, randomToken } from "../auth/cognito/crypto";
import type { RequestAuthContext } from "../auth/authorization.service";
import { createAccessDeliveryGuard } from "./delivery";
import { getAccessExecution } from "./runtime";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

// The HTTP middleware must create these values from the authenticated actor and
// target grants. Tests mutate them only after capture to exercise the final fence.
type BoundRequest = Request & {
  auth?: { userId: number };
  authActor?: { userId: number };
  authSession?: { sessionId: string };
  authz?: RequestAuthContext;
  cookies: Record<string, string>;
};
type Actor = {
  userId: number;
  token: string;
  cookie: string;
  sessionId?: string;
};
type Target = { userId: number; membershipId: string };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

requireAccessDatabaseWhenConfigured();
describe(
  "Impersonated artifact delivery binds both principals",
  {
    skip: !accessDatabaseConfigured,
    concurrency: false,
    timeout: 40_000,
  },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    let server: Server;
    let base: string;
    let organizationId: string;
    let selectedStore: number;
    let actorOnlyStore: number;
    let activeRequest: BoundRequest;
    let generated = deferred();
    let release = deferred();
    let generationCount = 0;
    let externalCalls = 0;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalFetch = globalThis.fetch;
    const origin = "http://localhost:3040";
    const issuer =
      "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_SYNTHETIC";
    const testEnv = {
      AUTH_MODE: "hybrid",
      AUTH_PUBLIC_ORIGIN: origin,
      COGNITO_REGION: "us-west-2",
      COGNITO_USER_POOL_ID: "us-west-2_SYNTHETIC",
      COGNITO_CLIENT_ID: "synthetic-impersonation-client",
      COGNITO_CLIENT_SECRET: "synthetic-only",
      COGNITO_DOMAIN: "https://synthetic.example.invalid",
      COGNITO_CALLBACK_URL: `${origin}/api/auth/cognito/callback`,
      COGNITO_LOGOUT_URL: `${origin}/`,
      AUTH_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
    };
    const previousEnv = Object.fromEntries(
      Object.keys(testEnv).map((key) => [key, process.env[key]]),
    );

    before(async () => {
      Object.assign(process.env, testEnv);
      isolated = await createIsolatedAccessTestDatabase("act_as_delivery");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      globalThis.fetch = (input, init) => {
        const url = new URL(
          input instanceof globalThis.Request ? input.url : String(input),
        );
        if (url.origin !== base) {
          externalCalls++;
          throw new Error(
            "Provider or external traffic is prohibited in this synthetic test",
          );
        }
        return originalFetch(input, init);
      };
      const owner = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Synthetic delivery owner') RETURNING id",
        )
      ).rows[0].id;
      organizationId = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Synthetic delivery business',$1) RETURNING id",
          [owner],
        )
      ).rows[0].id;
      const stores = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('940001','rusty_taco','Target store',$1),('940002','rusty_taco','Actor-only store',$1) RETURNING id",
          [owner],
        )
      ).rows;
      selectedStore = Number(stores[0].id);
      actorOnlyStore = Number(stores[1].id);
      for (const store of stores)
        await db.query(
          "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2024-01-01',true,'Synthetic impersonation delivery fixture')",
          [store.id, organizationId],
        );
      await db.query(
        "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true) ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=true",
      );
      const app = express();
      app.use(cookieParser(), express.json());
      app.post(
        "/api/rusty/export/daily-sales-traffic",
        requireAuth,
        async (req, res, next) => {
          try {
            activeRequest = req as BoundRequest;
            const execution = getAccessExecution();
            const targetId = Number(req.headers["x-act-as-user"]);
            assert(activeRequest.authz);
            assert.equal(activeRequest.authz.user.id, targetId);
            assert.equal(activeRequest.auth?.userId, targetId);
            assert(activeRequest.authActor);
            assert.notEqual(activeRequest.authActor.userId, targetId);
            const storeIds = execution
              ? [
                  ...new Set(
                    execution.scopes.rusty_taco!.windows.map(
                      (window) => window.storeId,
                    ),
                  ),
                ]
              : activeRequest.authz.accessibleStoreIdsByBrand.rusty_taco;
            assert.deepEqual(storeIds, [selectedStore]);
            assert(!storeIds.includes(actorOnlyStore));
            const guard = createAccessDeliveryGuard(req);
            const artifact = `SYNTHETIC-IMPERSONATED-CSV target=${targetId};stores=${storeIds.join(",")}`;
            generationCount++;
            generated.resolve();
            await release.promise;
            if (!(await guard(res))) return;
            res.type("text/csv").attachment("synthetic.csv").send(artifact);
          } catch (error) {
            next(error);
          }
        },
      );
      app.use(
        (
          _error: unknown,
          _req: Request,
          res: express.Response,
          _next: express.NextFunction,
        ) => {
          void _next; // Express identifies error middleware by its four arguments.
          res.status(500).json({ code: "SYNTHETIC_HANDLER_FAILURE" });
        },
      );
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    });
    afterEach(() => release.resolve());
    after(async () => {
      release.resolve();
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      }
      globalThis.fetch = originalFetch;
      pool.query = originalQuery;
      pool.connect = originalConnect;
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
      assert.equal(externalCalls, 0);
    });

    async function person(policy: "legacy" | "cognito") {
      const id = Number(
        (
          await db.query(
            "INSERT INTO users(email,password_hash,role,auth_policy) VALUES($1,NULL,'viewer',$2) RETURNING id",
            [`impersonation-${randomUUID()}@example.invalid`, policy],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [id],
      );
      return id;
    }
    async function actor(opaque = true, platform = true): Promise<Actor> {
      const userId = await person(opaque ? "cognito" : "legacy");
      if (platform)
        await db.query(
          "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
          [userId],
        );
      let token = jwt.sign({ sub: userId }, env.JWT_SECRET, {
        expiresIn: "5m",
      });
      let sessionId: string | undefined;
      if (opaque) {
        token = `s1.${randomToken()}`;
        sessionId = randomUUID();
        const identity = (
          await db.query(
            "INSERT INTO user_auth_identities(user_id,issuer,subject,provider,verified_email) SELECT id,$2,$3,'cognito',email FROM users WHERE id=$1 RETURNING id",
            [userId, issuer, randomUUID()],
          )
        ).rows[0].id;
        await db.query(
          "INSERT INTO auth_sessions(id,token_hash,user_id,identity_id,refresh_token_enc,access_expires_at,expires_at) VALUES($1,$2,$3,$4,'synthetic-unused-refresh-token',now()+interval '1 hour',now()+interval '1 day')",
          [sessionId, hashToken(token), userId, identity],
        );
      }
      return {
        userId,
        token,
        sessionId,
        cookie: `${env.COOKIE_NAME}=${token}`,
      };
    }
    async function target(): Promise<Target> {
      const userId = await person("cognito");
      const membershipId = (
        await db.query(
          "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'viewer','selected','selected') RETURNING id",
          [userId, organizationId],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO membership_store_selections(membership_id,store_id) VALUES($1,$2)",
        [membershipId, selectedStore],
      );
      await db.query(
        "INSERT INTO membership_module_selections(membership_id,module_id) VALUES($1,'daily-sales')",
        [membershipId],
      );
      return { userId, membershipId };
    }
    async function legacyTarget() {
      const franchiseeId = Number(
        (
          await db.query(
            "INSERT INTO franchisees(name) VALUES($1) RETURNING id",
            [`Synthetic legacy target ${randomUUID()}`],
          )
        ).rows[0].id,
      );
      const userId = Number(
        (
          await db.query(
            "INSERT INTO users(email,password_hash,role,auth_policy,franchisee_id) VALUES($1,NULL,'viewer','cognito',$2) RETURNING id",
            [`legacy-target-${randomUUID()}@example.invalid`, franchiseeId],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO franchisee_store_access(franchisee_id,store_id) VALUES($1,$2)",
        [franchiseeId, selectedStore],
      );
      return { userId, franchiseeId };
    }
    function request(who: Actor, targetId: number) {
      return fetch(`${base}/api/rusty/export/daily-sales-traffic`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Cookie: who.cookie,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Act-As-User": String(targetId),
        },
        body: JSON.stringify({}),
      });
    }
    async function pending(who: Actor, as: Pick<Target, "userId">) {
      generated = deferred();
      release = deferred();
      const response = request(who, as.userId);
      await Promise.race([
        generated.promise,
        response.then(async (r) => {
          throw new Error(
            `Request ended before generation: ${r.status} ${await r.clone().text()}`,
          );
        }),
      ]);
      return { response };
    }
    async function deny(response: Promise<globalThis.Response>) {
      release.resolve();
      const result = await response;
      assert.equal(result.status, 403);
      assert.equal(result.headers.get("cache-control"), "private, no-store");
      assert.match(result.headers.get("vary") ?? "", /X-Act-As-User/i);
      assert.equal(result.headers.get("content-disposition"), null);
      assert.match(
        result.headers.get("content-type") ?? "",
        /application\/json/,
      );
      const body = await result.text();
      assert.doesNotMatch(
        body,
        /SYNTHETIC-IMPERSONATED-CSV|password|refresh_token/i,
      );
      assert.equal(JSON.parse(body).code, "ACCESS_CHANGED");
    }

    for (const opaque of [true, false])
      test(`${opaque ? "opaque" : "legacy"} actor delivers only target stores without a target identity or session`, async () => {
        const who = await actor(opaque);
        const as = await target();
        const { response } = await pending(who, as);
        release.resolve();
        const result = await response;
        assert.equal(result.status, 200);
        assert.equal(result.headers.get("cache-control"), "private, no-store");
        assert.match(result.headers.get("vary") ?? "", /X-Act-As-User/i);
        assert.equal(
          await result.text(),
          `SYNTHETIC-IMPERSONATED-CSV target=${as.userId};stores=${selectedStore}`,
        );
        const absent = (
          await db.query(
            "SELECT (SELECT count(*)::int FROM auth_sessions WHERE user_id=$1) AS sessions,(SELECT count(*)::int FROM user_auth_identities WHERE user_id=$1) AS identities",
            [as.userId],
          )
        ).rows[0];
        assert.deepEqual(absent, { sessions: 0, identities: 0 });
      });
    for (const change of [
      "unchanged",
      "actor-revoked",
      "target-scope-revoked",
    ] as const) {
      test(`legacy authorization target ${change} retains the dual-principal delivery boundary`, async (t) => {
        const priorRequireV2 = process.env.ACCESS_REQUIRE_V2;
        process.env.ACCESS_REQUIRE_V2 = "false"; // Explicitly test the legacy compatibility exception.
        t.after(() => {
          if (priorRequireV2 === undefined)
            delete process.env.ACCESS_REQUIRE_V2;
          else process.env.ACCESS_REQUIRE_V2 = priorRequireV2;
        });
        const who = await actor();
        const as = await legacyTarget();
        const { response } = await pending(who, as);
        assert.equal(activeRequest.authz!.accessV2, undefined);
        assert.equal(activeRequest.authz!.user.authorization_version, 1);
        if (change === "actor-revoked") {
          await db.query(
            "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
            [who.userId],
          );
        } else if (change === "target-scope-revoked") {
          await db.query(
            "UPDATE franchisee_store_access SET expires_at=clock_timestamp()-interval '1 second' WHERE franchisee_id=$1 AND store_id=$2",
            [as.franchiseeId, selectedStore],
          );
        }
        if (change !== "unchanged") return deny(response);
        release.resolve();
        const result = await response;
        assert.equal(result.status, 200);
        assert.equal(
          await result.text(),
          `SYNTHETIC-IMPERSONATED-CSV target=${as.userId};stores=${selectedStore}`,
        );
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS count FROM auth_sessions WHERE user_id=$1",
              [as.userId],
            )
          ).rows[0].count,
          0,
        );
      });
    }
    for (const change of [
      "platform",
      "actor-disabled",
      "actor-session-revoked",
      "actor-session-expired",
      "target-disabled",
      "target-membership",
      "target-module",
    ] as const)
      test(`${change} during generation prevents delivery`, async () => {
        const who = await actor();
        const as = await target();
        const { response } = await pending(who, as);
        switch (change) {
          case "platform":
            await db.query(
              "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
              [who.userId],
            );
            break;
          case "actor-disabled":
            await db.query("UPDATE users SET is_active=false WHERE id=$1", [
              who.userId,
            ]);
            break;
          case "actor-session-revoked":
            await db.query(
              "UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1",
              [who.sessionId],
            );
            break;
          case "actor-session-expired":
            await db.query(
              "UPDATE auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
              [who.sessionId],
            );
            break;
          case "target-disabled":
            await db.query("UPDATE users SET is_active=false WHERE id=$1", [
              as.userId,
            ]);
            break;
          case "target-membership":
            await db.query(
              "UPDATE organization_memberships SET status='revoked' WHERE id=$1",
              [as.membershipId],
            );
            break;
          case "target-module":
            await db.query(
              "DELETE FROM membership_module_selections WHERE membership_id=$1",
              [as.membershipId],
            );
            break;
        }
        await deny(response);
      });
    test("legacy actor cutoff prevents delivery even when the target is still authorized", async () => {
      const who = await actor(false);
      const as = await target();
      const { response } = await pending(who, as);
      await db.query(
        "UPDATE users SET legacy_auth_valid_after=clock_timestamp() WHERE id=$1",
        [who.userId],
      );
      await deny(response);
    });
    for (const change of [
      "replace-header",
      "remove-header",
      "target",
      "actor",
      "cookie",
      "session",
    ] as const)
      test(`changing bound ${change} cannot repurpose generated target bytes`, async () => {
        const who = await actor();
        const as = await target();
        const otherActor = await actor();
        const otherTarget = await target();
        const { response } = await pending(who, as);
        switch (change) {
          case "replace-header":
            activeRequest.headers["x-act-as-user"] = String(otherTarget.userId);
            break;
          case "remove-header":
            delete activeRequest.headers["x-act-as-user"];
            break;
          case "target":
            activeRequest.auth!.userId = otherTarget.userId;
            break;
          case "actor":
            activeRequest.authActor = {
              ...activeRequest.authActor!,
              userId: otherActor.userId,
            };
            break;
          case "cookie":
            activeRequest.cookies[env.COOKIE_NAME] = otherActor.token;
            break;
          case "session":
            activeRequest.authSession!.sessionId = otherActor.sessionId!;
            break;
        }
        await deny(response);
      });
    test("a nonplatform actor cannot use the target header to start generation", async () => {
      const who = await actor(true, false);
      const as = await target();
      const beforeCount = generationCount;
      const result = await request(who, as.userId);
      assert.equal(result.status, 403);
      assert.equal(generationCount, beforeCount);
      assert.doesNotMatch(await result.text(), /SYNTHETIC-IMPERSONATED-CSV/);
    });
  },
);
