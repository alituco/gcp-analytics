import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { after, afterEach, before, describe, test } from "node:test";
import type { Server } from "node:http";
import type { Pool } from "pg";
import express, { type Request } from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/requireAuth";
import { hashToken, randomToken } from "../auth/cognito/crypto";
import { ACCESS_MANIFEST } from "./manifest";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

const localRequire = createRequire(__filename);
const savedModules = new Map<string, NodeModule | undefined>();
function replaceLeaf(path: string, overrides: object) {
  const id = localRequire.resolve(path);
  const original = localRequire(path);
  savedModules.set(id, localRequire.cache[id]);
  localRequire.cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports: { ...original, ...overrides },
  } as NodeModule;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
requireAccessDatabaseWhenConfigured();
describe(
  "Delayed artifact delivery uses fresh PostgreSQL authority",
  { skip: !accessDatabaseConfigured, concurrency: false, timeout: 30_000 },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    let server: Server;
    let base: string;
    let activeRequest: Request;
    let generated = deferred();
    let release = deferred();
    let rustyStore: number;
    let oldOrg: string;
    let newOrg: string;
    let newLegacyOwner: number;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const fixtureOrigin = "http://localhost:3040";
    const fixtureIssuer =
      "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_SYNTHETIC";
    const testEnv = {
      AUTH_MODE: "hybrid",
      AUTH_PUBLIC_ORIGIN: fixtureOrigin,
      COGNITO_REGION: "us-west-2",
      COGNITO_USER_POOL_ID: "us-west-2_SYNTHETIC",
      COGNITO_CLIENT_ID: "synthetic-client",
      COGNITO_CLIENT_SECRET: "synthetic-only",
      COGNITO_DOMAIN: "https://synthetic.example.invalid",
      COGNITO_CALLBACK_URL: `${fixtureOrigin}/api/auth/cognito/callback`,
      COGNITO_LOGOUT_URL: `${fixtureOrigin}/`,
      AUTH_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
    };
    const previousEnv = Object.fromEntries(
      Object.keys(testEnv).map((key) => [key, process.env[key]]),
    );
    before(async () => {
      Object.assign(process.env, testEnv);
      isolated = await createIsolatedAccessTestDatabase("delivery");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      const owners = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Prior synthetic owner'),('New synthetic owner') RETURNING id",
        )
      ).rows;
      newLegacyOwner = Number(owners[1].id);
      const orgs = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Prior',$1),('New',$2) RETURNING id",
          [owners[0].id, owners[1].id],
        )
      ).rows;
      oldOrg = orgs[0].id;
      newOrg = orgs[1].id;
      const stores = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('001','rusty_taco','Rusty synthetic',$1),('109','dunn_brothers','Dunn synthetic',$1) RETURNING id",
          [owners[0].id],
        )
      ).rows;
      rustyStore = Number(stores[0].id);
      for (const store of stores)
        await db.query(
          "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2024-01-01',true,'Synthetic fixture')",
          [store.id, oldOrg],
        );
      await db.query(
        "CREATE TABLE dunn_item_sales_groups(id bigint PRIMARY KEY,brand_key text,name text,version integer,items jsonb,default_store_ids jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),created_by_email text,updated_by_email text,archived_at timestamptz)",
      );
      await db.query(
        "INSERT INTO dunn_item_sales_groups(id,brand_key,name,version,items,default_store_ids,created_by_email,updated_by_email) VALUES(1,'dunn_brothers','Synthetic approved',1,$1,'[109]','fixture@example.invalid','fixture@example.invalid')",
        [
          JSON.stringify([
            { itemId: "10", itemName: "Coffee", buttonNames: ["Coffee"] },
          ]),
        ],
      );
      const waitForRelease = async () => {
        generated.resolve();
        await release.promise;
      };
      replaceLeaf("../reports/dailyFlash.service", {
        buildDailyFlashData: async () => ({ synthetic: true }),
      });
      replaceLeaf("../reports/dailyFlash.template", {
        generateDailyFlashPdf: async () => {
          await waitForRelease();
          return Buffer.from("%PDF-SYNTHETIC-PRIVATE");
        },
      });
      replaceLeaf("../dunn/itemSales/itemSales.service", {
        buildDunnItemSalesCsv: async () => {
          await waitForRelease();
          return {
            csv: "SYNTHETIC-PRIVATE-CSV",
            filename: "fixture.csv",
            rowCount: 1,
            availableThrough: "2026-11-01",
            generatedAt: "2026-11-01T00:00:00Z",
            warnings: [],
          };
        },
      });
      replaceLeaf("../../repositories/dunnItemSales.repo", {
        listDunnItemSalesStores: async () => [
          { id: 109, name: "Dunn synthetic" },
        ],
      });
      const reports = localRequire("../../controllers/reports.controller");
      const items = localRequire("../../controllers/dunnItemSales.controller");
      const app = express();
      app.use(cookieParser(), express.json());
      app.get("/api/reports/daily-flash", requireAuth, (req, res) => {
        activeRequest = req;
        return reports.getDailyFlashPdf(req, res);
      });
      app.post("/api/dunn/item-sales/export", requireAuth, (req, res) => {
        activeRequest = req;
        return items.postDunnItemSalesExport(req, res);
      });
      const { createAccessDeliveryGuard } = localRequire("./delivery");
      app.post(
        "/api/rusty/export/daily-sales-traffic",
        requireAuth,
        async (req, res) => {
          activeRequest = req;
          const guard = createAccessDeliveryGuard(req);
          await waitForRelease();
          if (!(await guard(res))) return;
          res.send("SYNTHETIC-PRIVATE-ACCOUNT-EXPORT");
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
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      for (const [id, mod] of savedModules) {
        if (mod) localRequire.cache[id] = mod;
        else delete localRequire.cache[id];
      }
      pool.query = originalQuery;
      pool.connect = originalConnect;
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
    });
    async function account(opaque = false) {
      const userId = Number(
        (
          await db.query(
            "INSERT INTO users(email,password_hash,role,auth_policy) VALUES($1,NULL,'viewer',$2) RETURNING id",
            [
              `delivery-${randomUUID()}@example.invalid`,
              opaque ? "cognito" : "legacy",
            ],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [userId],
      );
      const profileId = (
        await db.query(
          "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,'corporate_viewer','all') RETURNING id",
          [userId],
        )
      ).rows[0].id;
      for (const module of ["daily-reports", "item-sales"])
        for (const action of ["read", "export"])
          await db.query(
            "INSERT INTO staff_module_grants(profile_id,module_id,action) VALUES($1,$2,$3)",
            [profileId, module, action],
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
            [userId, fixtureIssuer, randomUUID()],
          )
        ).rows[0].id;
        await db.query(
          "INSERT INTO auth_sessions(id,token_hash,user_id,identity_id,refresh_token_enc,access_expires_at,expires_at) VALUES($1,$2,$3,$4,'not-a-real-refresh-token',now()+interval '1 hour',now()+interval '1 day')",
          [sessionId, hashToken(token), userId, identity],
        );
      }
      return {
        userId,
        profileId,
        sessionId,
        cookie: `${env.COOKIE_NAME}=${token}`,
      };
    }
    async function platformAdmin(opaque = false) {
      const who = await account(opaque);
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
        [who.userId],
      );
      return who;
    }
    async function pending(cookie: string, csv = false) {
      generated = deferred();
      release = deferred();
      const response = fetch(
        `${base}${csv ? "/api/dunn/item-sales/export" : "/api/reports/daily-flash?asOf=2026-11-01&storeIds=1"}`,
        {
          signal: AbortSignal.timeout(10_000),
          method: csv ? "POST" : "GET",
          headers: {
            Cookie: cookie,
            "X-Access-Context": csv ? "staff" : "platform",
            Origin: fixtureOrigin,
            "Content-Type": "application/json",
          },
          ...(csv
            ? {
                body: JSON.stringify({
                  groupId: 1,
                  groupVersion: 1,
                  storeIds: [109],
                  startDate: "2026-11-01",
                  endDate: "2026-11-01",
                }),
              }
            : {}),
        },
      );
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
    async function denied(
      pendingResponse: Promise<globalThis.Response>,
      status = 403,
    ) {
      release.resolve();
      const response = await pendingResponse;
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.match(response.headers.get("vary") ?? "", /Cookie/);
      assert.match(response.headers.get("vary") ?? "", /X-Access-Context/);
      assert.equal(response.headers.get("content-disposition"), null);
      assert.match(
        response.headers.get("content-type") ?? "",
        /application\/json/,
      );
      const body = await response.text();
      assert.doesNotMatch(
        body,
        /SYNTHETIC-PRIVATE|staff_access_profiles|password|token/i,
      );
      assert.equal(
        JSON.parse(body).code,
        status === 403 ? "ACCESS_CHANGED" : "TEMPORARILY_UNAVAILABLE",
      );
    }
    test("unchanged opaque-session authority delivers the completed PDF privately", async () => {
      const who = await platformAdmin(true);
      const { response } = await pending(who.cookie);
      release.resolve();
      const result = await response;
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("cache-control"), "private, no-store");
      assert.equal(await result.text(), "%PDF-SYNTHETIC-PRIVATE");
    });
    test("account export discards bytes when one of two organization contributors is revoked", async () => {
      const who = await account(true);
      const secondStore = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('002','rusty_taco','Second synthetic',$1) RETURNING id",
          [newLegacyOwner],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2024-01-01',true,'Synthetic account fixture')",
        [secondStore, newOrg],
      );
      for (const orgId of [oldOrg, newOrg]) {
        await db.query(
          "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true) ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=true",
        );
        await db.query(
          "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'owner','all_eligible','all_approved')",
          [who.userId, orgId],
        );
      }
      generated = deferred();
      release = deferred();
      const response = fetch(`${base}/api/rusty/export/daily-sales-traffic`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Cookie: who.cookie,
          Origin: fixtureOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ storeIds: [rustyStore, secondStore] }),
      });
      await Promise.race([
        generated.promise,
        response.then(async (r) => {
          throw new Error(
            `Account request ended before generation: ${r.status}`,
          );
        }),
      ]);
      await db.query(
        "UPDATE organization_memberships SET status='revoked' WHERE user_id=$1 AND organization_id=$2",
        [who.userId, newOrg],
      );
      await denied(response);
    });
    test("revoking platform access discards an in-flight PDF even with stale staff grants", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      await db.query(
        "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
        [who.userId],
      );
      await denied(response);
    });
    test("global account disable while generation waits discards its bytes", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      await db.query("UPDATE users SET is_active=false WHERE id=$1", [
        who.userId,
      ]);
      await denied(response);
    });
    test("a committed ownership transfer invalidates the original snapshot before delivery", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "UPDATE store_ownership_periods SET is_current=false,end_business_date='2026-11-01' WHERE store_id=$1 AND is_current",
          [rustyStore],
        );
        await client.query(
          "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2026-11-01',true,'Synthetic transfer')",
          [rustyStore, newOrg],
        );
        await client.query(
          "UPDATE stores SET owner_franchisee_id=$2 WHERE id=$1",
          [rustyStore, newLegacyOwner],
        );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      await denied(response);
    });
    test("opaque-session logout while generation waits discards its bytes", async () => {
      const who = await platformAdmin(true);
      const { response } = await pending(who.cookie);
      await db.query(
        "UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1",
        [who.sessionId],
      );
      await denied(response);
    });
    test("expired opaque sessions cannot receive completed artifacts", async () => {
      const who = await platformAdmin(true);
      const { response } = await pending(who.cookie);
      await db.query(
        "UPDATE auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [who.sessionId],
      );
      await denied(response);
    });
    test("a legacy credential cutoff also closes a staged-v2 in-flight export", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      await db.query(
        "UPDATE users SET legacy_auth_valid_after=clock_timestamp() WHERE id=$1",
        [who.userId],
      );
      await denied(response);
    });
    test("a new otherwise-authorized context cannot repurpose an in-flight artifact", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      activeRequest.headers["x-access-context"] = "account";
      await denied(response);
    });
    test("readiness removed during generation prevents delivery", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      const prior = ACCESS_MANIFEST["daily-reports"].readiness.rusty_taco;
      try {
        Object.assign(ACCESS_MANIFEST["daily-reports"].readiness, {
          rusty_taco: "unavailable",
        });
        await denied(response);
      } finally {
        Object.assign(ACCESS_MANIFEST["daily-reports"].readiness, {
          rusty_taco: prior,
        });
      }
    });
    test("missing authorization metadata returns a generic503 without artifact headers", async () => {
      const who = await platformAdmin();
      const { response } = await pending(who.cookie);
      await db.query(
        "ALTER TABLE staff_access_profiles RENAME TO unavailable_profiles_fixture",
      );
      try {
        await denied(response, 503);
      } finally {
        await db.query(
          "ALTER TABLE unavailable_profiles_fixture RENAME TO staff_access_profiles",
        );
      }
    });
    test("revoking a staff module during CSV generation discards the export", async () => {
      const who = await account();
      const { response } = await pending(who.cookie, true);
      await db.query(
        "DELETE FROM staff_module_grants WHERE profile_id=$1 AND module_id='item-sales'",
        [who.profileId],
      );
      await denied(response);
    });
    for (const change of ["version=2", "archived_at=now()"]) {
      test(`saved-group ${change} during CSV generation discards the stale export`, async () => {
        await db.query(
          "UPDATE dunn_item_sales_groups SET version=1,archived_at=NULL WHERE id=1",
        );
        const who = await account();
        const { response } = await pending(who.cookie, true);
        await db.query(
          `UPDATE dunn_item_sales_groups SET ${change} WHERE id=1`,
        );
        await denied(response);
      });
    }
  },
);
