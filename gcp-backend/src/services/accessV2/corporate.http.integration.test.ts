import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { before, after, describe, test } from "node:test";
import type { Server } from "node:http";
import type { Pool } from "pg";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { ACCESS_MANIFEST } from "./manifest";
import { IMPLEMENTED_ACCESS_ADAPTERS } from "./http";
import { getAccessExecution } from "./runtime";
import { requireAuth } from "../../middleware/requireAuth";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

// The route/auth/controller stack and account/grant/group repositories are real.
// Only remote analytics/report generators are synthetic: no Athena, email, or external data calls.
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
const adapters = [
  "store-profiles",
  "franchisee-scorecard",
  "labor",
  "royalty",
  "ezcater-overview",
  "recipe-catalog",
  "historical-checks",
  "item-sales-groups",
  "item-sales-export",
  "cogs-item-pricing",
  "daily-reports",
  "site-zeus",
] as const;
requireAccessDatabaseWhenConfigured();
describe(
  "Corporate reporting through real HTTP, cookies, live grants and controllers",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    let server: Server;
    let base: string;
    let cookie: string;
    let userId: number;
    let profileId: string;
    let rustyId: number;
    let dunnId: number;
    let exportCalls = 0;
    const observations: unknown[] = [];
    const originalOrigin = process.env.AUTH_PUBLIC_ORIGIN;
    const fixtureOrigin = "http://localhost:3000";
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalAdapters = new Set(IMPLEMENTED_ACCESS_ADAPTERS);
    const originalSiteStage = ACCESS_MANIFEST["site-zeus"].readiness.rusty_taco;
    before(async () => {
      process.env.AUTH_PUBLIC_ORIGIN = fixtureOrigin;
      isolated = await createIsolatedAccessTestDatabase("corporate");
      db = createAccessTestPool(isolated.databaseUrl);
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      const owner = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Synthetic corporate fixtures') RETURNING id",
        )
      ).rows[0].id;
      const stores = await db.query(
        "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('001','rusty_taco','Rusty fixture',$1),('109','dunn_brothers','Dunn fixture',$1) RETURNING id",
        [owner],
      );
      [rustyId, dunnId] = stores.rows.map((r) => Number(r.id));
      userId = Number(
        (
          await db.query(
            "INSERT INTO users(email,password_hash,role,franchisee_id) VALUES('corporate-fixture@example.invalid',NULL,'admin',NULL) RETURNING id",
          )
        ).rows[0].id,
      );
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [userId],
      );
      profileId = (
        await db.query(
          "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,'corporate_viewer','all') RETURNING id",
          [userId],
        )
      ).rows[0].id;
      for (const [moduleId, definition] of Object.entries(ACCESS_MANIFEST)) {
        if (!definition.corporateEligible) continue;
        for (const action of ["read", "export"])
          await db.query(
            "INSERT INTO staff_module_grants(profile_id,module_id,action) VALUES($1,$2,$3)",
            [profileId, moduleId, action],
          );
      }
      // Staff grants can survive a module moving to platform administration.
      for (const moduleId of ["site-zeus", "daily-reports"])
        await db.query(
          "INSERT INTO staff_module_grants(profile_id,module_id,action) VALUES($1,$2,'read'),($1,$2,'export')",
          [profileId, moduleId],
        );
      await db.query(
        await readFile(
          path.resolve(
            __dirname,
            "../../migrations/0069_dunn_item_sales_groups.sql",
          ),
          "utf8",
        ),
      );
      await db.query(
        "INSERT INTO dunn_item_sales_groups(name,version,items,default_store_ids,created_by_user_id,updated_by_user_id,created_by_email,updated_by_email) VALUES('Approved group',3,$1,$2,$3,$3,'private-actor@example.invalid','private-actor@example.invalid')",
        [
          JSON.stringify([
            {
              itemId: "10",
              itemName: "Approved coffee",
              buttonNames: ["Coffee"],
            },
          ]),
          [109, 999],
          userId,
        ],
      );
      for (const adapter of adapters) IMPLEMENTED_ACCESS_ADAPTERS.add(adapter);
      Object.assign(ACCESS_MANIFEST["site-zeus"].readiness, {
        rusty_taco: "ready",
      });
      replaceLeaf("../../repositories/stores.repo", {
        getUserAccessibleStoresWithSiteProfile: async (
          _legacy: number,
          brand: string,
        ) => {
          const scope = getAccessExecution()!.scopes[brand];
          return getAccessExecution()!
            .loaded.stores.filter((s) =>
              scope.windows.some((w) => w.storeId === s.storeId),
            )
            .map((s) => ({
              id: s.storeId,
              store_key: s.storeKey,
              brand_key: s.brandKey,
              display_name: s.displayName,
              tags: [],
              is_active: true,
              comp: true,
            }));
        },
        getCurrentAndFutureStoreRatePeriods: async () => [],
      });
      replaceLeaf("../rusty/rustyFranchiseeScorecard.service", {
        getRustyFranchiseeScorecard: async (input: unknown) => input,
      });
      replaceLeaf("../plum/plumLaborReport.service", {
        buildPlumDailyLaborReport: async (input: unknown) => input,
        buildPlumLaborTrend: async (input: unknown) => input,
        buildPlumLaborTrendBatch: async (input: unknown) => input,
      });
      replaceLeaf("../rusty/rusty.service", {
        getRustyRoyalty: async (input: unknown) => input,
      });
      replaceLeaf("../../repositories/ezcaterOverview.repo", {
        getEzcaterOverview: async (brand: string, ids: number[]) => ({
          brand,
          storeIds: ids,
        }),
      });
      replaceLeaf("../reciprofity/reciprofityRecipe.service", {
        listReciprofityRecipes: async (brand: string) => ({
          brandKey: brand,
          recipes: [],
        }),
      });
      replaceLeaf("../dunn/dunnHistoricalChecks.service", {
        listDunnHistoricalCheckStores: async (input: unknown) => input,
      });
      replaceLeaf("../cogs/cogs.service", {
        getCogsStoreItems: async (input: unknown) => {
          observations.push(input);
          return { ...(input as object), rows: [] };
        },
        getCogsReceiptDetail: async (input: unknown) => {
          observations.push(input);
          return { ...(input as object), receipt: null };
        },
      });
      replaceLeaf("../rusty/rustyPlumSettings.service", {
        getActiveRustyPlumStoreIds: async () => [1, 999],
      });
      replaceLeaf("../dunn/dunnDailyReportSettings.service", {
        getDunnDailyReportSettings: async () => ({
          selectedStoreIds: [109, 999],
          recipients: ["private-recipient@example.invalid"],
          schedule: "private-schedule",
        }),
      });
      replaceLeaf("../../repositories/dunnDailyReport.repo", {
        listDunnDailyReportStores: async () =>
          [109, 999].map((id) => ({
            storeIdNum: id,
            storeKey: String(id),
            displayName: `Fixture ${id}`,
          })),
      });
      replaceLeaf("../dunn/itemSales/itemSales.service", {
        searchDunnItemSalesCatalog: async (input: unknown) => input,
        getDunnItemSalesAvailability: async () => ({
          availableThrough: "2026-11-01",
        }),
        buildDunnItemSalesCsv: async (input: unknown) => {
          exportCalls++;
          observations.push(input);
          return {
            filename: "approved.csv",
            csv: "approved synthetic data",
            rowCount: 1,
            availableThrough: "2026-11-01",
            partialDays: 0,
            generatedAt: "2026-11-01T00:00:00Z",
            warnings: [],
          };
        },
      });
      // The real item group repo remains in use; only the analytics store selector is replaced.
      replaceLeaf("../../repositories/dunnItemSales.repo", {
        listDunnItemSalesStores: async (ids: number[]) =>
          ids.map((id) => ({ id, name: `Fixture ${id}` })),
      });
      const pdf = async (input: unknown) => Buffer.from(JSON.stringify(input));
      const dunnReport = async (_asOf: string, storeIds: number[]) => ({
        storeIds,
      });
      replaceLeaf("../reports/dailyFlash.service", {
        buildDailyFlashData: async (_asOf: string, storeIds: number[]) => ({
          storeIds,
        }),
      });
      replaceLeaf("../reports/dailyFlash.template", {
        generateDailyFlashPdf: pdf,
      });
      replaceLeaf("../reports/dunnWtdSummary.template", {
        generateDunnDailyComparisonPdf: pdf,
        generateDunnWtdSummaryPdf: pdf,
      });
      replaceLeaf("../reports/rustyPlumDailyFlashHybrid.service", {
        buildRustyPlumHybridDailyFlashData: async (
          _asOf: string,
          storeIds: number[],
          systemStoreIds: number[],
        ) => ({ storeIds, systemStoreIds }),
        buildRustyPlumHybridDailyTrafficFlashData: async (
          _asOf: string,
          storeIds: number[],
          systemStoreIds: number[],
        ) => ({ storeIds, systemStoreIds }),
      });
      replaceLeaf("../reports/dunnDailyFlash.service", {
        buildDunnDailySalesReport: dunnReport,
        buildDunnDailyTrafficReport: dunnReport,
        buildDunnWtdSummaryReport: dunnReport,
        buildDunnDailyComparisonReport: dunnReport,
        getDunnDailyReportReadiness: dunnReport,
      });
      const app = express();
      app.use(express.json());
      app.use(cookieParser());
      for (const [path, exported] of [
        ["rusty", "rustyRoutes"],
        ["dunn", "dunnRoutes"],
        ["reports", "reportRoutes"],
        ["mooyahSales", "mooyahSalesRoutes"],
        ["storeSiteProfiles", "storeSiteProfilesRoutes"],
        ["cogs", "cogsRoutes"],
        ["ezcaterOverview", "ezcaterOverviewRoutes"],
        ["dunnItemSales", "dunnItemSalesRoutes"],
      ])
        app.use("/api", localRequire(`../../routes/${path}.routes`)[exported]);
      app.get("/api/unclassified-corporate-data", requireAuth, (_req, res) =>
        res.json({ leaked: true }),
      );
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      cookie = `${env.COOKIE_NAME}=${jwt.sign({ sub: userId, role: "admin" }, env.JWT_SECRET, { expiresIn: "5m" })}`;
    });
    after(async () => {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      pool.query = originalQuery;
      pool.connect = originalConnect;
      if (originalOrigin === undefined) delete process.env.AUTH_PUBLIC_ORIGIN;
      else process.env.AUTH_PUBLIC_ORIGIN = originalOrigin;
      IMPLEMENTED_ACCESS_ADAPTERS.clear();
      for (const adapter of originalAdapters)
        IMPLEMENTED_ACCESS_ADAPTERS.add(adapter);
      Object.assign(ACCESS_MANIFEST["site-zeus"].readiness, {
        rusty_taco: originalSiteStage,
      });
      for (const [id, module] of savedModules) {
        if (module) localRequire.cache[id] = module;
        else delete localRequire.cache[id];
      }
      if (db) await db.end();
      if (isolated) await isolated.cleanup();
    });
    const request = (
      path: string,
      method = "GET",
      body?: object,
      context = "staff",
      authenticated = true,
    ) =>
      fetch(`${base}/api${path}`, {
        method,
        headers: {
          Origin: fixtureOrigin,
          ...(authenticated ? { Cookie: cookie } : {}),
          "X-Access-Context": context,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    test("corporate viewer reads actual approved routes without inheriting the old admin cookie role", async () => {
      const reads = [
        "/store-site-profiles?brand=rusty_taco",
        "/rusty/franchisee-scorecard?storeId=1&period=WTD&peerType=system_avg&asOf=2026-10-01",
        "/rusty/royalty?period=MTD&asOf=2026-10-01",
        "/catering/rusty_taco/overview?start=2026-10-01&end=2026-10-02",
        "/catering/dunn_brothers/overview?start=2026-10-01&end=2026-10-02",
        "/dunn/reciprofity/recipes",
        "/dunn/historical-checks/stores",
        "/dunn/item-sales/bootstrap",
        "/dunn/item-sales/groups",
        "/rusty/cogs/store-items?storeId=1&startDate=2026-10-01&endDate=2026-10-02",
        "/rusty/cogs/receipt-details?storeId=1&businessDate=2026-10-01&receiptKey=example",
      ];
      for (const path of reads) {
        const result = await request(path);
        const body = await result.text();
        assert.equal(result.status, 200, `${path}: ${body}`);
        if (path.startsWith("/store-site-profiles")) {
          const data = JSON.parse(body);
          assert.equal(data.canEdit, false);
          assert.equal(data.canEditTags, false);
          assert.deepEqual(
            data.profiles.map((s: { storeId: number }) => s.storeId),
            [rustyId],
          );
        }
        if (path.includes("item-sales/groups")) {
          const data = JSON.parse(body);
          assert.deepEqual(data.groups[0].defaultStoreIds, [109]);
          assert.ok(!body.includes("private-actor"));
        }
        if (path.includes("historical-checks"))
          assert.deepEqual(JSON.parse(body).allowedStoreIds, [dunnId]);
      }
      const labor = await request("/rusty/plum/daily-labor-report", "POST", {
        busi_date: "2026-10-01",
        storeIds: [1],
      });
      assert.equal(labor.status, 200);
      assert.deepEqual((await labor.json()).storeIds, [1]);
    });
    test("SiteZeus blocks corporate access despite stored grants and remains available only to platform admins", async () => {
      for (const context of ["staff", "account"])
        assert.equal(
          (await request("/rusty/site-zeus", "GET", undefined, context)).status,
          403,
        );
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
        [userId],
      );
      try {
        const response = await request(
          "/rusty/site-zeus",
          "GET",
          undefined,
          "platform",
        );
        assert.equal(response.status, 200);
        assert.equal(
          response.headers.get("cache-control"),
          "private, no-store",
        );
        assert.equal((await response.json()).brandKey, "rusty_taco");
        // Selecting staff does not inherit a separate platform assignment.
        assert.equal((await request("/rusty/site-zeus")).status, 403);
      } finally {
        await db.query(
          "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
          [userId],
        );
      }
    });
    const dailyPdfs = [
      ["rusty", ["daily-flash-pdf", "daily-traffic-pdf"], [1]],
      [
        "dunn",
        [
          "daily-sales-pdf",
          "daily-traffic-pdf",
          "wtd-summary-pdf",
          "daily-comparison-pdf",
        ],
        [109],
      ],
    ] as const;
    const asOf = "2026-10-01";
    async function assertNoDailyReports(context: string) {
      for (const path of [
        "/rusty/plum/report-options",
        "/dunn/plum/report-options",
        `/dunn/plum/report-readiness?asOf=${asOf}`,
        `/reports/daily-flash?asOf=${asOf}&storeIds=1`,
        `/reports/daily-flash/data?asOf=${asOf}&storeIds=1`,
        "/mooyah/plum/store-comp",
      ]) {
        const result = await request(path, "GET", undefined, context);
        assert.equal(result.status, 403, `${context}: ${path}`);
      }
      for (const [brand, types, storeIds] of dailyPdfs)
        for (const type of types) {
          const path = `/${brand}/plum/${type}`;
          const result = await request(
            path,
            "POST",
            { asOf, storeIds },
            context,
          );
          assert.equal(result.status, 403, `${context}: ${path}`);
          assert.equal(result.headers.get("content-disposition"), null);
        }
    }
    test("Daily Reports require an active platform assignment even with saved staff grants", async () => {
      await assertNoDailyReports("staff");
      await assertNoDailyReports("account");
      await db.query(
        "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true) ON CONFLICT(user_id) DO UPDATE SET is_active=true",
        [userId],
      );
      try {
        await assertNoDailyReports("staff");
        for (const context of ["account", "platform"]) {
          for (const [brand, types, ids] of dailyPdfs) {
            const options = await request(
              `/${brand}/plum/report-options`,
              "GET",
              undefined,
              context,
            );
            const body = await options.text();
            assert.equal(options.status, 200, body);
            assert.deepEqual(
              JSON.parse(body).stores.map(
                (s: { storeIdNum: number }) => s.storeIdNum,
              ),
              ids,
            );
            assert.ok(!body.includes("private-"));
            for (const type of types) {
              const result = await request(
                `/${brand}/plum/${type}`,
                "POST",
                {
                  asOf,
                  storeIds: ids,
                },
                context,
              );
              const text = await result.text();
              assert.equal(result.status, 200, `${brand}/${type}: ${text}`);
              assert.match(
                result.headers.get("content-type") ?? "",
                /application\/pdf/,
              );
              const data = JSON.parse(text);
              assert.deepEqual(data.storeIds, ids);
              if (brand === "rusty") assert.deepEqual(data.systemStoreIds, [1]);
            }
          }
        }
        assert.equal(
          (
            await request(
              "/dunn/plum/daily-sales-pdf",
              "POST",
              {
                asOf,
                storeIds: [999],
              },
              "platform",
            )
          ).status,
          403,
        );
        const defaults = await request(
          "/dunn/plum/daily-sales-pdf",
          "POST",
          { asOf },
          "platform",
        );
        assert.equal(defaults.status, 200);
        assert.deepEqual((await defaults.json()).storeIds, [109]);
      } finally {
        await db.query(
          "UPDATE platform_admin_assignments SET is_active=false WHERE user_id=$1",
          [userId],
        );
      }
      await assertNoDailyReports("account");
    });
    test("administrative edits, settings, sending and unknown routes stay denied", async () => {
      for (const [method, path] of [
        ["PUT", "/store-site-profiles/1"],
        ["PUT", "/store-site-profiles/1/tags"],
        ["GET", "/rusty/plum/settings"],
        ["PUT", "/rusty/plum/settings"],
        ["POST", "/rusty/plum/manual-send"],
        ["POST", "/rusty/plum/daily-sales-report"],
        ["POST", "/rusty/plum/daily-flash-report"],
        ["PUT", "/rusty/plum/store-comp"],
        ["GET", "/rusty/plum/runs"],
        ["GET", "/dunn/plum/report-settings"],
        ["PUT", "/dunn/plum/report-settings"],
        ["POST", "/dunn/plum/manual-send"],
        ["PUT", "/dunn/plum/report-store-options"],
        ["GET", "/dunn/plum/report-runs"],
        ["PUT", "/mooyah/plum/store-comp"],
        ["DELETE", "/dunn/item-sales/groups/1"],
        ["GET", "/dunn/item-sales/groups/1/audit"],
        ["PUT", "/dunn/reciprofity/recipes/1/tags"],
        ["POST", "/rusty/cogs/sync-admin/runs"],
        ["GET", "/rusty/cogs/mappings"],
        ["GET", "/unclassified-corporate-data"],
      ]) {
        const response = await request(
          path,
          method,
          method === "GET" ? undefined : {},
        );
        assert.equal(
          response.status,
          403,
          `${method} ${path}: ${await response.text()}`,
        );
      }
      assert.equal(
        (
          await request(
            "/rusty/plum/report-options",
            "GET",
            undefined,
            "platform",
          )
        ).status,
        403,
      );
      assert.equal(
        (await request("/rusty/site-zeus", "GET", undefined, "staff", false))
          .status,
        401,
      );
      assert.equal(
        (
          await request(
            "/rusty/cogs/receipt-details?storeId=999&businessDate=2026-10-01&receiptKey=foreign",
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await request(
            "/rusty/franchisee-scorecard?storeId=999&period=WTD&peerType=system_avg&asOf=2026-10-01",
          )
        ).status,
        403,
      );
    });
    test("saved-group exports resolve authoritative items, reject substitutions, stale versions and foreign stores", async () => {
      const input = {
        groupId: 1,
        groupVersion: 3,
        storeIds: [109],
        startDate: "2026-10-01",
        endDate: "2026-10-02",
      };
      const good = await request("/dunn/item-sales/export", "POST", input);
      assert.equal(good.status, 200, await good.text());
      assert.equal(exportCalls, 1);
      assert.deepEqual((observations.at(-1) as { items: unknown }).items, [
        { itemId: "10", itemName: "Approved coffee", buttonNames: ["Coffee"] },
      ]);
      for (const [body, status] of [
        [{ ...input, items: [] }, 400],
        [{ ...input, groupVersion: 2 }, 409],
        [{ ...input, groupId: 999 }, 404],
        [{ ...input, storeIds: [999] }, 403],
      ] as const)
        assert.equal(
          (await request("/dunn/item-sales/export", "POST", body)).status,
          status,
        );
      await db.query(
        "UPDATE dunn_item_sales_groups SET archived_at=now() WHERE id=1",
      );
      assert.equal(
        (await request("/dunn/item-sales/export", "POST", input)).status,
        409,
      );
      assert.equal(exportCalls, 1);
    });
    test("corporate Item Sales supports scoped search, ad hoc exports, and audited shared group edits", async () => {
      const items = [{ itemId: "15", itemName: "Tea", buttonNames: ["Tea"] }];
      const group = { name: "Team group", items, defaultStoreIds: [109] };
      const dates = { startDate: "2026-10-01", endDate: "2026-10-02" };
      const bootstrap = await request("/dunn/item-sales/bootstrap");
      const permissions = await bootstrap.json();
      assert.equal(permissions.canManageGroups, true);
      assert.equal(permissions.canExport, true);
      const search = await request("/dunn/item-sales/catalog", "POST", {
        search: "Tea",
      });
      assert.equal(search.status, 200);
      assert.deepEqual((await search.json()).storeIds, [109]);
      const report = await request("/dunn/item-sales/export", "POST", {
        ...dates,
        items,
        storeIds: [109],
      });
      assert.equal(report.status, 200, await report.text());
      assert.deepEqual(
        (observations.at(-1) as { items: unknown }).items,
        items,
      );
      const created = await request("/dunn/item-sales/groups", "POST", group);
      assert.equal(created.status, 201);
      const { group: saved } = await created.json();
      assert.equal(saved.createdByEmail, undefined);
      assert.deepEqual(saved.defaultStoreIds, [109]);
      // A previously saved default can be out of this editor's current scope.
      await db.query(
        "UPDATE dunn_item_sales_groups SET default_store_ids=ARRAY[109,999] WHERE id=$1",
        [saved.id],
      );
      const editUrl = `/dunn/item-sales/groups/${saved.id}`;
      const edits = {
        ...group,
        name: "Updated group",
        version: saved.version,
        defaultStoreIds: [],
      };
      const updated = await request(editUrl, "PUT", edits);
      assert.equal(updated.status, 200);
      const after = (await updated.json()).group;
      assert.equal(after.version, saved.version + 1);
      assert.deepEqual(after.defaultStoreIds, []);
      assert.equal(after.updatedByEmail, undefined);
      const persisted = await db.query(
        "SELECT default_store_ids FROM dunn_item_sales_groups WHERE id=$1",
        [saved.id],
      );
      assert.deepEqual(persisted.rows[0].default_store_ids, [999]);
      const history = await db.query(
        "SELECT actor_user_id,action FROM dunn_item_sales_group_audit WHERE group_id=$1 ORDER BY version",
        [saved.id],
      );
      assert.deepEqual(
        history.rows.map((row) => [Number(row.actor_user_id), row.action]),
        [
          [userId, "created"],
          [userId, "updated"],
        ],
      );
      assert.equal((await request(editUrl, "PUT", edits)).status, 409);
      for (const [method, url, body] of [
        ["POST", "/dunn/item-sales/catalog", { ids: ["15"], storeIds: [999] }],
        [
          "POST",
          "/dunn/item-sales/export",
          { ...dates, items, storeIds: [999] },
        ],
        [
          "POST",
          "/dunn/item-sales/groups",
          { ...group, defaultStoreIds: [999] },
        ],
        [
          "PUT",
          editUrl,
          { ...edits, version: after.version, defaultStoreIds: [999] },
        ],
      ] as const)
        assert.equal((await request(url, method, body)).status, 403);

      await db.query(
        "DELETE FROM staff_module_grants WHERE profile_id=$1 AND module_id='item-sales' AND action='export'",
        [profileId],
      );
      try {
        const readonly = await (
          await request("/dunn/item-sales/bootstrap")
        ).json();
        assert.equal(readonly.canManageGroups, false);
        assert.equal(readonly.canExport, false);
        assert.equal((await request(editUrl, "PUT", edits)).status, 403);
        assert.equal(
          (await request("/dunn/item-sales/catalog", "POST", { search: "Tea" }))
            .status,
          403,
        );
        assert.equal(
          (
            await request("/dunn/item-sales/export", "POST", {
              ...dates,
              items,
              storeIds: [109],
            })
          ).status,
          403,
        );
      } finally {
        await db.query(
          "INSERT INTO staff_module_grants VALUES($1,'item-sales','export')",
          [profileId],
        );
      }
    });
    test("brand removal and module revocation take effect on the same existing cookie", async () => {
      await db.query(
        "UPDATE staff_access_profiles SET brand_mode='selected' WHERE id=$1",
        [profileId],
      );
      await db.query(
        "INSERT INTO staff_brand_selections(profile_id,brand_key) VALUES($1,'dunn_brothers')",
        [profileId],
      );
      assert.equal((await request("/rusty/site-zeus")).status, 403);
      assert.equal((await request("/rusty/plum/report-options")).status, 403);
      assert.equal(
        (await request("/catering/rusty_taco/overview")).status,
        403,
      );
      await assertNoDailyReports("staff");
      const dunnOverview =
        "/catering/dunn_brothers/overview?start=2026-10-01&end=2026-10-02";
      assert.equal((await request(dunnOverview)).status, 200);
      await db.query(
        "DELETE FROM staff_module_grants WHERE profile_id=$1 AND module_id='ezcater-overview'",
        [profileId],
      );
      assert.equal((await request(dunnOverview)).status, 403);
    });
  },
);
