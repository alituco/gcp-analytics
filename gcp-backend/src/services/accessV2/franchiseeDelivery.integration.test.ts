import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, afterEach, before, describe, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/requireAuth";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";
import { createAccessDeliveryGuard } from "./delivery";
import { getAccessExecution } from "./runtime";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

requireAccessDatabaseWhenConfigured();
describe(
  "Franchisee source changes fence delayed exports",
  {
    skip: !accessDatabaseConfigured,
    concurrency: false,
    timeout: 30_000,
  },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    let server: Server;
    let base: string;
    let generated = deferred();
    let release = deferred();
    let generatedStores: number[] = [];
    const origin = "http://localhost:3040";
    const marker = "SYNTHETIC-FRANCHISEE-PRIVATE-EXPORT";
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const previousMode = process.env.AUTH_MODE;
    const previousOrigin = process.env.AUTH_PUBLIC_ORIGIN;

    before(async () => {
      process.env.AUTH_MODE = "legacy";
      process.env.AUTH_PUBLIC_ORIGIN = origin;
      isolated = await createIsolatedAccessTestDatabase("franchisee_delivery");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      const app = express();
      app.use(cookieParser(), express.json());
      app.post(
        "/api/rusty/export/daily-sales-traffic",
        requireAuth,
        async (req, res) => {
          const execution = getAccessExecution();
          assert.ok(execution);
          generatedStores = [
            ...new Set(
              execution.scopes.rusty_taco!.windows.map(
                (window) => window.storeId,
              ),
            ),
          ];
          const guard = createAccessDeliveryGuard(req);
          generated.resolve();
          await release.promise;
          if (!(await guard(res))) return;
          res
            .type("text/csv")
            .set("Content-Disposition", "attachment; filename=synthetic.csv")
            .send(marker);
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
      pool.query = originalQuery;
      pool.connect = originalConnect;
      if (previousMode === undefined) delete process.env.AUTH_MODE;
      else process.env.AUTH_MODE = previousMode;
      if (previousOrigin === undefined) delete process.env.AUTH_PUBLIC_ORIGIN;
      else process.env.AUTH_PUBLIC_ORIGIN = previousOrigin;
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
    });

    async function fixture(secondOwnerAccess = false) {
      const suffix = randomUUID();
      const userId = Number(
        (
          await db.query(
            "INSERT INTO users(email,password_hash,role,auth_policy) VALUES($1,NULL,'viewer','legacy') RETURNING id",
            [`franchisee-delivery-${suffix}@example.invalid`],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [userId],
      );
      const owners = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES($1),($2) RETURNING id",
          [`A ${suffix}`, `B ${suffix}`],
        )
      ).rows;
      const ownerA = Number(owners[0].id),
        ownerB = Number(owners[1].id);
      const organizations = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES($1,$2),($3,$4) RETURNING id",
          [`Access A ${suffix}`, ownerA, `Access B ${suffix}`, ownerB],
        )
      ).rows;
      const orgA = String(organizations[0].id),
        orgB = String(organizations[1].id);
      for (const organization of [orgA, ...(secondOwnerAccess ? [orgB] : [])]) {
        await db.query(
          "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true) ON CONFLICT(brand_key,module_id) DO UPDATE SET enabled=true",
        );
        await db.query(
          "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'owner','all_eligible','all_approved')",
          [userId, organization],
        );
      }
      const storeId = Number(
        (
          await db.query(
            "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES($1,'rusty_taco','Synthetic current-pointer store',$2) RETURNING id",
            [String(ownerA * 10), ownerA],
          )
        ).rows[0].id,
      );
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM store_ownership_periods WHERE store_id=$1",
              [storeId],
            )
          ).rows[0].count,
        ),
        0,
      );
      const token = jwt.sign({ sub: userId }, env.JWT_SECRET, {
        expiresIn: "5m",
      });
      return {
        userId,
        ownerA,
        ownerB,
        orgA,
        orgB,
        storeId,
        cookie: `${env.COOKIE_NAME}=${token}`,
      };
    }

    function request(cookie: string) {
      return fetch(`${base}/api/rusty/export/daily-sales-traffic`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
    }
    async function pending(cookie: string) {
      generated = deferred();
      release = deferred();
      generatedStores = [];
      const response = request(cookie);
      await Promise.race([
        generated.promise,
        response.then((result) => {
          throw new Error(
            `Request rejected before generation: ${result.status}`,
          );
        }),
      ]);
      return { response };
    }
    async function denied(response: Promise<globalThis.Response>) {
      release.resolve();
      const result = await response;
      assert.equal(result.status, 403);
      assert.equal(result.headers.get("content-disposition"), null);
      assert.doesNotMatch(result.headers.get("content-type") ?? "", /csv/);
      const body = await result.text();
      assert.equal(body.includes(marker), false);
      assert.equal(JSON.parse(body).code, "ACCESS_CHANGED");
    }

    test("current pointer authorizes an owner without a separate ownership setup", async () => {
      const who = await fixture();
      const { response } = await pending(who.cookie);
      assert.deepEqual(generatedStores, [who.storeId]);
      release.resolve();
      const result = await response;
      assert.equal(result.status, 200);
      assert.equal(await result.text(), marker);
    });

    test("changing the current pointer discards the old owner's generated bytes", async () => {
      const who = await fixture();
      const { response } = await pending(who.cookie);
      await db.query("UPDATE stores SET owner_franchisee_id=$2 WHERE id=$1", [
        who.storeId,
        who.ownerB,
      ]);
      await denied(response);
    });

    test("ownership change invalidates delivery even when both owners remain permitted", async () => {
      const who = await fixture(true);
      const { response } = await pending(who.cookie);
      assert.deepEqual(generatedStores, [who.storeId]);
      await db.query("UPDATE stores SET owner_franchisee_id=$2 WHERE id=$1", [
        who.storeId,
        who.ownerB,
      ]);
      await denied(response);
      // A fresh request is still authorized to the same store through the new owner.
      const next = await pending(who.cookie);
      assert.deepEqual(generatedStores, [who.storeId]);
      release.resolve();
      assert.equal((await next.response).status, 200);
    });

    test("deactivating the source franchisee discards bytes despite an active access profile", async () => {
      const who = await fixture();
      const { response } = await pending(who.cookie);
      await db.query("UPDATE franchisees SET is_active=false WHERE id=$1", [
        who.ownerA,
      ]);
      assert.equal(
        (
          await db.query(
            "SELECT is_active FROM access_organizations WHERE id=$1",
            [who.orgA],
          )
        ).rows[0].is_active,
        true,
      );
      await denied(response);
    });

    test("suspending the access profile discards bytes despite an active source franchisee", async () => {
      const who = await fixture();
      const { response } = await pending(who.cookie);
      await db.query(
        "UPDATE access_organizations SET is_active=false WHERE id=$1",
        [who.orgA],
      );
      assert.equal(
        (
          await db.query("SELECT is_active FROM franchisees WHERE id=$1", [
            who.ownerA,
          ])
        ).rows[0].is_active,
        true,
      );
      await denied(response);
    });

    test("a newly owned store changes the scope fingerprint without ledger setup", async () => {
      const who = await fixture();
      const { response } = await pending(who.cookie);
      const newStoreId = Number(
        (
          await db.query(
            "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES($1,'rusty_taco','Synthetic added store',$2) RETURNING id",
            [String(who.ownerA * 10 + 1), who.ownerA],
          )
        ).rows[0].id,
      );
      await denied(response);
      const next = await pending(who.cookie);
      assert.deepEqual(generatedStores, [who.storeId, newStoreId]);
      release.resolve();
      assert.equal((await next.response).status, 200);
    });

    test("reactivating the source franchisee cannot undo a suspended access profile", async () => {
      const who = await fixture();
      await db.query(
        "UPDATE access_organizations SET is_active=false WHERE id=$1",
        [who.orgA],
      );
      await db.query("UPDATE franchisees SET is_active=false WHERE id=$1", [
        who.ownerA,
      ]);
      await db.query("UPDATE franchisees SET is_active=true WHERE id=$1", [
        who.ownerA,
      ]);
      const result = await request(who.cookie);
      assert.equal(result.status, 403);
      assert.equal(result.headers.get("content-disposition"), null);
      assert.equal((await result.text()).includes(marker), false);
      assert.equal(
        (
          await db.query(
            "SELECT is_active FROM access_organizations WHERE id=$1",
            [who.orgA],
          )
        ).rows[0].is_active,
        false,
      );
    });
  },
);
