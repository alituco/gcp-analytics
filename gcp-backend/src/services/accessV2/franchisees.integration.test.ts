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
import { accessManagementRoutes } from "../../routes/access.routes";
import { AccessRepository } from "./repository";
import { resolveAccessContext } from "./policy";
import { resolveStoreScope } from "./scope";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
describe(
  "Existing franchisees are the source of current business access",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool,
      isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>,
      server: Server,
      base: string,
      admin: number;
    const origin = "http://localhost:3040",
      reason = "Synthetic source franchisee test";
    const priorQuery = pool.query,
      priorConnect = pool.connect;
    const priorEnv = {
      AUTH_MODE: process.env.AUTH_MODE,
      AUTH_PUBLIC_ORIGIN: process.env.AUTH_PUBLIC_ORIGIN,
    };
    before(async () => {
      process.env.AUTH_MODE = "legacy";
      process.env.AUTH_PUBLIC_ORIGIN = origin;
      isolated = await createIsolatedAccessTestDatabase("franchisees");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      admin = await user();
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
        [admin],
      );
      const app = express();
      app.use(cookieParser(), express.json());
      app.use("/api", accessManagementRoutes);
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    });
    after(async () => {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      }
      pool.query = priorQuery;
      pool.connect = priorConnect;
      for (const [key, value] of Object.entries(priorEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
    });
    async function user() {
      const id = Number(
        (
          await db.query(
            "INSERT INTO users(email,role,is_active,auth_policy) VALUES($1,'viewer',true,'legacy') RETURNING id",
            [`franchisee-${randomUUID()}@example.invalid`],
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [id],
      );
      return id;
    }
    async function source(active = true, withStore = true) {
      const row = (
        await db.query(
          "INSERT INTO franchisees(name,is_active) VALUES($1,$2) RETURNING id,name",
          [`Source ${randomUUID()}`, active],
        )
      ).rows[0];
      return {
        id: Number(row.id),
        name: row.name,
        store: withStore ? await addStore(Number(row.id)) : null,
      };
    }
    async function addStore(franchiseeId: number) {
      return Number(
        (
          await db.query(
            "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES($1,'rusty_taco','Automatically assigned',$2) RETURNING id",
            [randomUUID(), franchiseeId],
          )
        ).rows[0].id,
      );
    }
    async function request(
      path: string,
      body?: unknown,
      method = body === undefined ? "GET" : "POST",
      actor = admin,
    ) {
      const response = await fetch(`${base}/api${path}`, {
        method,
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Cookie: `${env.COOKIE_NAME}=${jwt.sign({ sub: String(actor) }, env.JWT_SECRET, { expiresIn: "1h" })}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    }
    const approvals = [
      { brandKey: "rusty_taco", moduleId: "daily-sales", enabled: true },
    ];
    const brandRevision = async () =>
      Number(
        (
          await db.query(
            "SELECT revision FROM public.brand_module_settings WHERE singleton=true",
          )
        ).rows[0].revision,
      );
    const moduleWrite = async (expectedRevision?: number) =>
      request(
        "/access/admin/brand-modules",
        {
          approvals,
          expectedRevision: expectedRevision ?? (await brandRevision()),
          reason,
        },
        "PUT",
      );
    async function bridge(id: number) {
      return (
        await db.query(
          "SELECT * FROM access_organizations WHERE legacy_franchisee_id=$1",
          [id],
        )
      ).rows[0];
    }
    async function member(
      franchiseeId: number,
      role: "owner" | "admin" | "viewer",
      stores: number[] = [],
    ) {
      const id = await user(),
        selected = role === "viewer";
      const result = await request(
        `/access/franchisees/${franchiseeId}/members`,
        {
          userId: id,
          role,
          status: "active",
          storeMode: selected ? "selected" : "all_eligible",
          moduleMode: selected ? "selected" : "all_approved",
          selectedStoreIds: stores,
          selectedModuleIds: selected ? ["daily-sales"] : [],
          expectedRevision: Number((await bridge(franchiseeId))?.revision ?? 0),
          reason,
        },
      );
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return id;
    }
    async function scope(
      userId: number,
      moduleId = "daily-sales",
      brandKey = "rusty_taco",
    ) {
      const loaded = await new AccessRepository(db).load(userId);
      assert(loaded);
      const context = resolveAccessContext(loaded.snapshot, {
        kind: "account",
      });
      assert(context.ok);
      return resolveStoreScope(
        context.value,
        { moduleId, action: "read", brandKey },
        loaded.stores,
      );
    }
    test("overview and repeated team reads show source stores without creating settings or grants", async () => {
      const f = await source(),
        corporate = await source(true, false),
        inactive = await source(false);
      await db.query(
        "INSERT INTO franchisee_store_access(franchisee_id,store_id) VALUES($1,$2)",
        [corporate.id, f.store],
      );
      const before = Number(
        (await db.query("SELECT count(*)::int count FROM access_organizations"))
          .rows[0].count,
      );
      const overview = await request("/access/admin/overview");
      assert.equal(overview.status, 200);
      const actual = overview.body.franchisees.find(
        (v: { id: number }) => v.id === f.id,
      );
      assert.equal(actual.organizationId, null);
      assert.equal(actual.grantable, true);
      assert.equal(actual.currentStoreCount, 1);
      assert.equal(
        overview.body.franchisees.find(
          (v: { id: number }) => v.id === corporate.id,
        ).unavailableReason,
        "no_ownership_evidence",
      );
      assert.equal(
        overview.body.franchisees.find(
          (v: { id: number }) => v.id === inactive.id,
        ).unavailableReason,
        "inactive",
      );
      for (let i = 0; i < 2; i++) {
        const team = await request(`/access/franchisees/${f.id}/team`);
        assert.equal(team.status, 200);
        assert.equal(team.body.organization.id, null);
        assert.equal(team.body.organization.revision, 0);
        assert.equal(team.body.organization.name, f.name);
        assert.deepEqual(team.body.members, []);
        assert.deepEqual(team.body.modules, []);
        assert.deepEqual(
          team.body.stores.map((s: { id: string }) => Number(s.id)),
          [f.store],
        );
        assert.equal(Number(team.body.stores[0].owner_franchisee_id), f.id);
      }
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*)::int count FROM access_organizations",
            )
          ).rows[0].count,
        ),
        before,
      );
      for (const id of [corporate.id, inactive.id]) {
        const retired = await request(
          `/access/admin/franchisees/${id}/modules`,
          { approvals, expectedRevision: 0, reason },
          "PUT",
        );
        assert.equal(retired.status, 400);
        assert.equal(retired.body.error, "brand_modules_managed_globally");
      }
      assert.equal(await bridge(corporate.id), undefined);
      assert.equal(await bridge(inactive.id), undefined);
    });
    test("brand approvals are atomic and do not create franchisee settings, people or ownership", async () => {
      const f = await source();
      const invalid = await request(
        "/access/admin/brand-modules",
        {
          approvals: [
            {
              brandKey: "rusty_taco",
              moduleId: "franchisee-score-card",
              enabled: true,
            },
          ],
          expectedRevision: await brandRevision(),
          reason,
        },
        "PUT",
      );
      assert.equal(invalid.status, 403);
      assert.equal(await bridge(f.id), undefined);
      const revision = await brandRevision();
      const results = await Promise.all([
        moduleWrite(revision),
        moduleWrite(revision),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(await bridge(f.id), undefined);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM public.brand_module_approvals WHERE enabled AND brand_key='rusty_taco' AND module_id='daily-sales'",
            )
          ).rows[0].count,
        ),
        1,
      );
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM store_ownership_periods WHERE store_id=$1",
              [f.store],
            )
          ).rows[0].count,
        ),
        0,
      );
    });
    test("one brand approval reaches every franchisee and future store without widening viewer or brand scopes", async () => {
      const a = await source(),
        b = await source();
      await moduleWrite();
      const ownerA = await member(a.id, "owner"),
        ownerB = await member(b.id, "owner"),
        viewerA = await member(a.id, "viewer", [a.store!]);
      const before = await scope(ownerA);
      assert(before.ok);
      assert.deepEqual(
        before.value.windows.map((w) => w.storeId),
        [a.store],
      );
      const added = await addStore(b.id);
      const future = await source(),
        futureOwner = await member(future.id, "owner");
      for (const [id, stores] of [
        [ownerB, [b.store, added]],
        [futureOwner, [future.store]],
      ] as const) {
        const allowed = await scope(id);
        assert(allowed.ok);
        assert.deepEqual(
          allowed.value.windows.map((w) => w.storeId),
          stores,
        );
      }
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM public.organization_module_approvals",
            )
          ).rows[0].count,
        ),
        0,
      );
      const weekly = await request(
        "/access/admin/brand-modules",
        {
          expectedRevision: await brandRevision(),
          reason,
          approvals: [
            ...approvals,
            { brandKey: "rusty_taco", moduleId: "weekly-sales", enabled: true },
          ],
        },
        "PUT",
      );
      assert.equal(weekly.status, 200);
      assert.equal((await scope(ownerA, "weekly-sales")).ok, true);
      assert.equal((await scope(ownerB, "weekly-sales")).ok, true);
      assert.equal((await scope(viewerA, "weekly-sales")).ok, false);
      const stillSelected = await scope(viewerA);
      assert(stillSelected.ok);
      assert.deepEqual(
        stillSelected.value.windows.map((w) => w.storeId),
        [a.store],
      );
      assert.equal(
        (await scope(ownerA, "daily-sales", "dunn_brothers")).ok,
        false,
      );
      const after = await scope(ownerA);
      assert(after.ok);
      assert.notEqual(after.value.fingerprint, before.value.fingerprint);
      const disabled = await request(
        "/access/admin/brand-modules",
        {
          expectedRevision: await brandRevision(),
          reason,
          approvals: [
            { brandKey: "rusty_taco", moduleId: "weekly-sales", enabled: true },
          ],
        },
        "PUT",
      );
      assert.equal(disabled.status, 200);
      const corporate = await user();
      await db.query(
        "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,'corporate_viewer','all')",
        [corporate],
      );
      await db.query(
        "INSERT INTO staff_module_grants(profile_id,module_id,action) SELECT id,'daily-sales','read' FROM staff_access_profiles WHERE user_id=$1",
        [corporate],
      );
      assert.equal((await scope(corporate)).ok, true);
      assert.equal((await scope(admin)).ok, true);
      for (const id of [ownerA, ownerB, futureOwner, viewerA])
        assert.equal((await scope(id)).ok, false);
      assert.equal((await scope(ownerA, "weekly-sales")).ok, true);
      await moduleWrite();
    });
    test("owner/admin get future assigned stores automatically while selected viewers remain selected", async () => {
      const f = await source();
      assert.equal((await moduleWrite()).status, 200);
      const owner = await member(f.id, "owner"),
        adminUser = await member(f.id, "admin"),
        viewer = await member(f.id, "viewer", [f.store!]);
      const before = await scope(owner);
      assert(before.ok);
      assert.deepEqual(
        before.value.windows.map((w) => w.storeId),
        [f.store],
      );
      const added = await addStore(f.id);
      for (const id of [owner, adminUser]) {
        const current = await scope(id);
        assert(current.ok);
        assert.deepEqual(
          current.value.windows.map((w) => w.storeId),
          [f.store, added],
        );
        assert.notEqual(current.value.fingerprint, before.value.fingerprint);
      }
      const selected = await scope(viewer);
      assert(selected.ok);
      assert.deepEqual(
        selected.value.windows.map((w) => w.storeId),
        [f.store],
      );
      assert.equal(
        (
          await request(
            `/access/franchisees/${f.id}/team`,
            undefined,
            "GET",
            owner,
          )
        ).status,
        200,
      );
      const other = await source();
      const otherOwner = await member(other.id, "owner");
      const otherScope = await scope(otherOwner);
      assert(otherScope.ok);
      assert.deepEqual(
        otherScope.value.windows.map((w) => w.storeId),
        [other.store],
      );
      assert.equal(
        (
          await request(
            `/access/franchisees/${other.id}/team`,
            undefined,
            "GET",
            owner,
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await request(
            "/access/admin/brand-modules",
            {
              approvals,
              expectedRevision: await brandRevision(),
              reason,
            },
            "PUT",
            owner,
          )
        ).status,
        403,
      );
    });
    test("names and active source are authoritative, without undoing a suspended access profile", async () => {
      const f = await source();
      await moduleWrite();
      await member(f.id, "owner");
      let settings = await bridge(f.id);
      assert.equal(
        (
          await request(
            `/access/admin/organizations/${settings.id}`,
            {
              name: "Invented business",
              expectedRevision: Number(settings.revision),
              reason,
            },
            "PATCH",
          )
        ).status,
        400,
      );
      assert.equal(
        (
          await request(
            `/access/admin/organizations/${settings.id}`,
            {
              isActive: false,
              expectedRevision: Number(settings.revision),
              reason,
            },
            "PATCH",
          )
        ).status,
        200,
      );
      settings = await bridge(f.id);
      await db.query(
        "UPDATE franchisees SET name=$2,is_active=false WHERE id=$1",
        [f.id, "Canonical renamed source"],
      );
      assert.equal(
        (
          await request(
            `/access/admin/organizations/${settings.id}`,
            {
              isActive: true,
              expectedRevision: Number(settings.revision),
              reason,
            },
            "PATCH",
          )
        ).status,
        403,
      );
      await db.query("UPDATE franchisees SET is_active=true WHERE id=$1", [
        f.id,
      ]);
      const team = await request(`/access/franchisees/${f.id}/team`);
      assert.equal(team.status, 200);
      assert.equal(team.body.organization.name, "Canonical renamed source");
      assert.equal(team.body.organization.is_active, false);
      assert.equal((await moduleWrite()).status, 200);
      assert.equal((await bridge(f.id)).is_active, false);
      assert.equal(
        (
          await request(
            `/access/admin/organizations/${settings.id}`,
            {
              isActive: true,
              expectedRevision: Number(settings.revision),
              reason,
            },
            "PATCH",
          )
        ).status,
        200,
      );
      assert.equal(
        (await db.query("SELECT name FROM franchisees WHERE id=$1", [f.id]))
          .rows[0].name,
        "Canonical renamed source",
      );
    });
    test("dated transfer needs no initialization and never fabricates a former owner's acquisition date", async () => {
      const previous = await source(),
        next = await source(true, false);
      await moduleWrite();
      const oldUser = await member(previous.id, "owner");
      const transfer = await request(
        `/access/admin/stores/${previous.store}/transfer`,
        {
          franchiseeId: next.id,
          effectiveDate: "2026-11-01",
          evidence: "Reviewed synthetic purchase",
          expectedRevision: 0,
          reason,
        },
      );
      assert.equal(transfer.status, 200, JSON.stringify(transfer.body));
      const old = await scope(oldUser);
      assert.equal(old.ok, false);
      const periods = (
        await db.query(
          "SELECT start_business_date::text,end_business_date::text,is_current FROM store_ownership_periods WHERE store_id=$1 ORDER BY is_current",
          [previous.store],
        )
      ).rows;
      assert.equal(periods[0].start_business_date, null);
      assert.equal(periods[0].end_business_date, "2026-11-01");
      assert.equal(periods[1].start_business_date, "2026-11-01");
      const target = await bridge(next.id);
      assert(target);
      const newUser = await member(next.id, "owner");
      const newScope = await scope(newUser);
      assert(newScope.ok);
      assert.deepEqual(newScope.value.windows, [
        { storeId: previous.store, startDate: null, endDateExclusive: null },
      ]);
      const revision = Number(
        (
          await db.query(
            "SELECT revision FROM store_access_revisions WHERE store_id=$1",
            [previous.store],
          )
        ).rows[0].revision,
      );
      const history = await request(
        `/access/admin/stores/${previous.store}/ownership-periods`,
        {
          franchiseeId: previous.id,
          startDate: "2025-01-01",
          endDateExclusive: "2026-11-01",
          evidence: "Verified prior acquisition",
          expectedRevision: revision,
          reason,
        },
      );
      assert.equal(history.status, 200);
      const former = await scope(oldUser);
      assert(former.ok);
      assert.deepEqual(former.value.windows, [
        {
          storeId: previous.store,
          startDate: "2025-01-01",
          endDateExclusive: "2026-11-01",
        },
      ]);
      await assert.rejects(
        db.query("UPDATE stores SET owner_franchisee_id=$2 WHERE id=$1", [
          previous.store,
          previous.id,
        ]),
        (e: unknown) => (e as { code?: string }).code === "23514",
      );
    });
    test("legacy ownership initialization cannot reassign a store without a dated transfer", async () => {
      const current = await source(),
        next = await source(true, false);
      const denied = await request(
        `/access/admin/stores/${current.store}/ownership`,
        {
          franchiseeId: next.id,
          startDate: null,
          evidence: "This must not reassign ownership",
          expectedRevision: 0,
          reason,
        },
        "PUT",
      );
      assert.equal(denied.status, 409);
      assert.equal(denied.body.error, "ownership_transfer_required");
      assert.equal(await bridge(next.id), undefined);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT owner_franchisee_id FROM stores WHERE id=$1",
              [current.store],
            )
          ).rows[0].owner_franchisee_id,
        ),
        current.id,
      );
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM store_ownership_periods WHERE store_id=$1",
              [current.store],
            )
          ).rows[0].count,
        ),
        0,
      );
      const recorded = await request(
        `/access/admin/stores/${current.store}/ownership`,
        {
          franchiseeId: current.id,
          startDate: "2025-01-01",
          evidence: "Verified acquisition for the already assigned franchisee",
          expectedRevision: 0,
          reason,
        },
        "PUT",
      );
      assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT owner_franchisee_id FROM stores WHERE id=$1",
              [current.store],
            )
          ).rows[0].owner_franchisee_id,
        ),
        current.id,
      );
    });
    test("first explicit member or invitation inherits brand modules without per-franchisee approvals or implicit users", async () => {
      const f = await source();
      const owner = await member(f.id, "owner");
      assert(await bridge(f.id));
      assert.equal((await scope(owner)).ok, true);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*)::int count FROM organization_module_approvals WHERE organization_id=$1",
              [(await bridge(f.id)).id],
            )
          ).rows[0].count,
        ),
        0,
      );
      const invited = await source(),
        email = `invite-${randomUUID()}@example.invalid`;
      const response = await request(
        `/access/franchisees/${invited.id}/invitations`,
        {
          email,
          role: "owner",
          storeMode: "all_eligible",
          moduleMode: "all_approved",
          selectedStoreIds: [],
          selectedModuleIds: [],
          expectedRevision: 0,
          reason,
        },
      );
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert(await bridge(invited.id));
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*)::int count FROM users WHERE email=$1",
              [email],
            )
          ).rows[0].count,
        ),
        0,
      );
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*)::int count FROM organization_memberships WHERE organization_id=$1",
              [(await bridge(invited.id)).id],
            )
          ).rows[0].count,
        ),
        0,
      );
    });
    test("inactive unconfirmed previous owners are skipped during an explicit transfer", async () => {
      const previous = await source(false),
        next = await source(true, false);
      const transfer = await request(
        `/access/admin/stores/${previous.store}/transfer`,
        {
          franchiseeId: next.id,
          effectiveDate: "2026-11-01",
          evidence: "Verified new owner; former placeholder unknown",
          expectedRevision: 0,
          reason,
        },
      );
      assert.equal(transfer.status, 200, JSON.stringify(transfer.body));
      assert.equal(await bridge(previous.id), undefined);
      assert(await bridge(next.id));
      const periods = (
        await db.query(
          "SELECT is_current FROM store_ownership_periods WHERE store_id=$1",
          [previous.store],
        )
      ).rows;
      assert.deepEqual(periods, [{ is_current: true }]);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT owner_franchisee_id FROM stores WHERE id=$1",
              [previous.store],
            )
          ).rows[0].owner_franchisee_id,
        ),
        next.id,
      );
    });
    test("numeric aliases preserve owner/admin role ceilings and reject foreign membership targets", async () => {
      const a = await source(),
        b = await source();
      await moduleWrite();
      const owner = await member(a.id, "owner"),
        manager = await member(a.id, "admin"),
        viewer = await member(b.id, "viewer", [b.store!]);
      const proposed = {
        email: `alias-${randomUUID()}@example.invalid`,
        role: "admin",
        storeMode: "all_eligible",
        moduleMode: "all_approved",
        selectedStoreIds: [],
        selectedModuleIds: [],
        expectedRevision: Number((await bridge(a.id)).revision),
        reason,
      };
      assert.equal(
        (
          await request(
            `/access/franchisees/${a.id}/invitations`,
            proposed,
            "POST",
            owner,
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await request(
            `/access/franchisees/${a.id}/invitations`,
            { ...proposed, email: `alias-${randomUUID()}@example.invalid` },
            "POST",
            manager,
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await request(
            `/access/franchisees/${b.id}/invitations`,
            {
              ...proposed,
              expectedRevision: Number((await bridge(b.id)).revision),
            },
            "POST",
            owner,
          )
        ).status,
        403,
      );
      const foreign = (
        await db.query(
          "SELECT id,revision FROM organization_memberships WHERE user_id=$1",
          [viewer],
        )
      ).rows[0];
      assert.equal(
        (
          await request(
            `/access/franchisees/${a.id}/members/${foreign.id}`,
            { expectedRevision: Number(foreign.revision), reason },
            "DELETE",
            owner,
          )
        ).status,
        404,
      );
      assert.equal(
        (
          await db.query(
            "SELECT status FROM organization_memberships WHERE id=$1",
            [foreign.id],
          )
        ).rows[0].status,
        "active",
      );
    });
    test("invalid transfer rolls back lazy settings and old separate business creation is rejected", async () => {
      const previous = await source(),
        next = await source(true, false);
      const failed = await request(
        `/access/admin/stores/${previous.store}/transfer`,
        {
          franchiseeId: next.id,
          effectiveDate: "2999-01-01",
          evidence: "Invalid future",
          expectedRevision: 0,
          reason,
        },
      );
      assert.equal(failed.status, 400);
      assert.equal(await bridge(next.id), undefined);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT owner_franchisee_id FROM stores WHERE id=$1",
              [previous.store],
            )
          ).rows[0].owner_franchisee_id,
        ),
        previous.id,
      );
      const created = await request("/access/admin/organizations", {
        name: "Duplicate business",
        reason,
      });
      assert.equal(created.status, 400);
      assert.equal(created.body.error, "existing_franchisee_required");
    });
  },
);
