import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { authRoutes } from "../../routes/auth.routes";
import { cogsRoutes } from "../../routes/cogs.routes";
import { dunnRoutes } from "../../routes/dunn.routes";
import { mooyahSalesRoutes } from "../../routes/mooyahSales.routes";
import { recipeCatalogRoutes } from "../../routes/recipeCatalog.routes";
import { reportRoutes } from "../../routes/reports.routes";
import { rustyRoutes } from "../../routes/rusty.routes";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();

test(
  "MOOYAH viewers get the full dashboard roster only for explicitly granted corporate sales",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const database = await createIsolatedAccessTestDatabase("mooyah_viewer");
    const db = createAccessTestPool(database.databaseUrl);
    const previous = {
      AUTH_MODE: process.env.AUTH_MODE,
      AUTH_PUBLIC_ORIGIN: process.env.AUTH_PUBLIC_ORIGIN,
    };
    const origin = "http://localhost:3040";
    process.env.AUTH_MODE = "legacy";
    process.env.AUTH_PUBLIC_ORIGIN = origin;
    t.mock.method(pool, "query", db.query.bind(db));
    t.mock.method(pool, "connect", db.connect.bind(db));
    const app = express();
    app.use(cookieParser(), express.json());
    app.use(
      "/api",
      authRoutes,
      mooyahSalesRoutes,
      dunnRoutes,
      rustyRoutes,
      recipeCatalogRoutes,
      reportRoutes,
      cogsRoutes,
    );
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      // Impersonation audit writes finish asynchronously after the response.
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await db.end();
      await database.cleanup();
    });
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

    // Both MOOYAH stores have Plum sales and appear on the DSR. Only 204 is
    // in the franchisee reporting roster. Rusty also uses the number 204.
    await db.query(`
      INSERT INTO brands(brand_key,display_name) VALUES('mooyah','MOOYAH');
      INSERT INTO franchisees(name) VALUES('Sales fixture');
      INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id)
        SELECT k,b,n,f.id FROM franchisees f CROSS JOIN (VALUES
          ('204','mooyah','Corporate'),('888','mooyah','Other Plum'),('204','rusty_taco','Rusty')
        ) s(k,b,n) WHERE f.name='Sales fixture';
      CREATE TABLE mooyah_sales_reporting_stores(store_id bigint PRIMARY KEY);
      INSERT INTO mooyah_sales_reporting_stores SELECT id FROM stores WHERE display_name='Corporate';
      CREATE TABLE mooyah_plum_franchisees(store_key text PRIMARY KEY,dsr_included boolean);
      INSERT INTO mooyah_plum_franchisees VALUES('204',true),('888',true);
      CREATE TABLE public.plum_daily_store_sales AS
        SELECT id AS store_id, brand_key,'plum_pos' AS source FROM stores;
      CREATE TABLE public.plum_ingestion_runs(brand_key text,status text,failed_rows jsonb);
      CREATE SCHEMA sales_history;
      CREATE TABLE sales_history.dashboard_sources(brand_key text,dashboard text,enabled boolean);
      INSERT INTO sales_history.dashboard_sources VALUES('mooyah','daily',true),('mooyah','weekly',true),('mooyah','hourly',true);
      CREATE TABLE sales_history.par_store_map(store_id bigint, plum_start_date date);
      CREATE TABLE sales_history.sales_daily AS SELECT brand_key,id AS store_id,
          DATE '2026-12-08' AS business_date,'plum_pos' AS sales_source,
          CASE display_name WHEN 'Corporate' THEN 1501 WHEN 'Other Plum' THEN 2200 ELSE 99999 END AS net_sales_cents,
          1701 AS gross_sales_cents,200 AS tax_cents,2 AS trans_count FROM stores;
      CREATE TABLE sales_history.sales_hourly AS SELECT *,9 AS hour FROM sales_history.sales_daily;
      INSERT INTO users(email,role,auth_policy) VALUES
        ('viewer@example.invalid','viewer','legacy'),('actor@example.invalid','admin','legacy'),('owner@example.invalid','viewer','legacy');
      INSERT INTO authorization_rollout_state(user_id,state) SELECT id,'v2_enforced' FROM users;
      INSERT INTO platform_admin_assignments(user_id,is_active) SELECT id,true FROM users WHERE role='admin';
      INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode)
        SELECT id,'corporate_viewer','selected' FROM users WHERE email='viewer@example.invalid';
      INSERT INTO staff_brand_selections(profile_id,brand_key) SELECT id,'mooyah' FROM staff_access_profiles;
      INSERT INTO staff_module_grants(profile_id,module_id,action)
        SELECT id,m,'read' FROM staff_access_profiles CROSS JOIN unnest(ARRAY['daily-sales','weekly-sales','hourly-sales']) m;

      -- Match migration 0094's MOOYAH eligibility in the minimal access schema.
      ALTER TABLE brand_module_approvals DROP CONSTRAINT brand_module_approvals_brand_key_check;
      ALTER TABLE brand_module_approvals ADD CONSTRAINT brand_module_approvals_brand_key_check
        CHECK (brand_key IN ('rusty_taco','dunn_brothers','mooyah'));
      INSERT INTO brand_module_approvals(brand_key,module_id,enabled)
        SELECT 'mooyah',module_id,true FROM staff_module_grants;
      INSERT INTO access_organizations(name,legacy_franchisee_id) SELECT name,id FROM franchisees;
      INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode)
        SELECT u.id,o.id,'owner','all_eligible','all_approved' FROM users u CROSS JOIN access_organizations o
        WHERE u.email='owner@example.invalid';
    `);
    const [{ id: storeId }, { id: plumId }, { id: rusty }] = (
      await db.query("SELECT id::int FROM stores ORDER BY display_name")
    ).rows;
    const [{ id: actor }, { id: owner }, { id: viewer }] = (
      await db.query("SELECT id::int FROM users ORDER BY email")
    ).rows;
    const token = (id: number) =>
      `${env.COOKIE_NAME}=${jwt.sign({ sub: String(id) }, env.JWT_SECRET, { algorithm: "HS256", expiresIn: "5m" })}`;
    const viewerCookie = token(viewer),
      actorCookie = token(actor);
    const sessions = {
      staff: { Cookie: viewerCookie, "X-Access-Context": "staff" },
      acting: { Cookie: actorCookie, "X-Act-As-User": String(viewer) },
      admin: { Cookie: actorCookie },
      franchisee: { Cookie: token(owner) },
      account: { Cookie: viewerCookie },
    };
    async function get(
      path: string,
      session: keyof typeof sessions,
      status = 200,
    ) {
      const response = await fetch(base + path, {
        headers: { Origin: origin, ...sessions[session] },
      });
      const body = await response.json();
      assert.equal(
        response.status,
        status,
        `${session} ${path} ${JSON.stringify(body)}`,
      );
      return body;
    }
    const date = "2026-12-08";
    const views = ["daily", "weekly", "hourly"];
    const sales = (view: string) => `/mooyah/sales/${view}?date=${date}`;
    const corporate = { id: storeId, storeKey: "204", name: "Corporate" };
    const otherPlum = { id: plumId, storeKey: "888", name: "Other Plum" };
    const modules = views.map((view) => view + "-sales");
    const viewers = ["staff", "account", "acting"] as const;
    for (const session of viewers) {
      const { user } = await get("/auth/me", session);
      assert.deepEqual(user.accessibleBrands, ["mooyah"]);
      assert.deepEqual(user.access.effectiveModulesByBrand, {
        mooyah: modules,
      });
      assert.equal(user.access.canManagePlatform, false);
      assert.deepEqual(user.recipeCatalogBrands, []);
      if (session === "acting")
        assert.equal(user.impersonation.actor.id, actor);
      for (const path of [
        "/rusty/kpis",
        "/dunn/kpis",
        "/mooyah/plum/store-comp",
        "/recipe-catalog/mooyah/recipes",
        "/recipe-catalog/mooyah/flags",
        "/reports/daily-flash",
        "/reports/daily-flash/data",
        `/mooyah/cogs/receipt-details?storeId=${storeId}&businessDate=${date}&receiptKey=fixture`,
      ])
        await get(path, session, 403);
    }
    for (const view of views) {
      const path = sales(view);
      const admin = await get(path, "admin");
      assert.deepEqual(admin.stores, [corporate, otherPlum]);
      const field = view === "hourly" ? "hourly" : "days";
      const rows = [
        { storeId, date, netCents: 1501, checks: 2 },
        { storeId: plumId, date, netCents: 2200, checks: 2 },
      ]
        .sort((a, b) => a.storeId - b.storeId)
        .map((row) =>
          view === "hourly"
            ? { ...row, hour: 9 }
            : { ...row, grossCents: 1701, taxCents: 200 },
        );
      assert.deepEqual(admin[field], rows);
      for (const session of viewers) {
        assert.deepEqual(await get(path, session), admin);
        const selected = await get(`${path}&storeId=${plumId}`, session);
        assert.deepEqual(
          selected[field],
          rows.filter((row) => row.storeId === plumId),
        );
        await get(`${path}&storeId=${rusty}`, session, 403);
      }
      // Even with common ownership of both stores, organization sales still
      // use the narrower reporting roster.
      const franchisee = await get(path, "franchisee");
      assert.deepEqual(franchisee.stores, [corporate]);
      assert.deepEqual(
        franchisee[field],
        rows.filter((row) => row.storeId === storeId),
      );
      await get(`${path}&storeId=${plumId}`, "franchisee", 403);
    }
    // The daily page requests enough history for a 53-week fiscal year.
    // Keep the comparison amounts inside the same store and date permissions.
    await db.query(`
      ALTER TABLE mooyah_plum_franchisees ADD COLUMN groups jsonb;
      CREATE TABLE mooyah_plum_revenue_centers(store_id bigint, business_date date, centers jsonb);
      CREATE TABLE fiscal_periods(brand_key text, fiscal_year int, period_number int, quarter_number int, start_date date, end_date date);
      INSERT INTO fiscal_periods VALUES ('mooyah',2026,1,1,'2026-12-07','2027-01-03');
      INSERT INTO sales_history.sales_daily
        SELECT brand_key,id,DATE '2025-12-09','plum_pos',2000,2150,150,3 FROM stores WHERE display_name='Other Plum';
    `);
    const daily = sales("daily") + "&lookback=371";
    const response = await get(daily, "staff");
    const { horizonComparisons, dailyComparisons } = response;
    assert.equal("comparisonEdges" in response, false);
    assert.equal("comparisonStarts" in response, false);
    assert.deepEqual(dailyComparisons, [
      {
        storeId: plumId,
        date: "2026-12-08",
        netCents: 2200,
        checks: 2,
        priorNetCents: 2000,
        priorChecks: 3,
      },
    ]);
    assert.equal(horizonComparisons.length, 6);
    assert.deepEqual(
      horizonComparisons.find(
        (part: { storeId: number; horizon: string }) =>
          part.storeId === plumId && part.horizon === "QTD",
      ),
      {
        storeId: plumId,
        horizon: "QTD",
        netCents: 2200,
        checks: 2,
        matchedNetCents: 2200,
        priorNetCents: 2000,
        coverage: {
          matchedDays: 1,
          eligibleDays: 1,
          excludedDays: 1,
          comparisonStart: "2026-12-08",
          storeCount: 1,
        },
      },
    );
    const restricted = await get(daily, "franchisee");
    assert.deepEqual(restricted.dailyComparisons, []);
    assert.deepEqual(
      restricted.horizonComparisons.map(
        (part: { storeId: number }) => part.storeId,
      ),
      [storeId, storeId, storeId],
    );
    const selectedStore = await get(daily + "&storeId=" + plumId, "staff");
    assert.deepEqual(
      selectedStore.horizonComparisons.map(
        (part: { storeId: number }) => part.storeId,
      ),
      [plumId, plumId, plumId],
    );

    // Reuse the same cookies. Revoking one module leaves other sales intact.
    await db.query(
      "DELETE FROM staff_module_grants WHERE module_id='hourly-sales'",
    );
    for (const session of viewers) await get(sales("hourly"), session, 403);
    await get(sales("daily"), "staff");
    await db.query(`
      INSERT INTO staff_module_grants(profile_id,module_id,action) SELECT id,'hourly-sales','read' FROM staff_access_profiles;
      UPDATE staff_brand_selections SET brand_key='rusty_taco';
    `);
    for (const view of views) await get(sales(view), "staff", 403);
    await db.query(
      "DELETE FROM staff_brand_selections; UPDATE staff_access_profiles SET brand_mode='all'",
    );
    for (const view of views) await get(sales(view), "staff", 403);
    const { user } = await get("/auth/me", "staff");
    assert.equal(user.access.effectiveModulesByBrand.mooyah, undefined);
    assert.ok(
      user.access.effectiveModulesByBrand.rusty_taco.includes("daily-sales"),
    );

    // A mixed account may use staff daily sales but receives hourly sales
    // solely through its organization. The daily grant cannot widen hourly.
    await db.query(`
      UPDATE staff_access_profiles SET brand_mode='selected';
      INSERT INTO staff_brand_selections(profile_id,brand_key) SELECT id,'mooyah' FROM staff_access_profiles;
      DELETE FROM staff_module_grants WHERE module_id='hourly-sales';
      INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode)
        SELECT u.id,o.id,'owner','all_eligible','all_approved' FROM users u CROSS JOIN access_organizations o
        WHERE u.email='viewer@example.invalid';
    `);
    for (const session of ["account", "acting"] as const) {
      assert.deepEqual((await get(sales("daily"), session)).stores, [
        corporate,
        otherPlum,
      ]);
      assert.deepEqual(
        await get(sales("hourly"), session),
        await get(sales("hourly"), "franchisee"),
      );
      await get(`${sales("hourly")}&storeId=${plumId}`, session, 403);
    }
  },
);
