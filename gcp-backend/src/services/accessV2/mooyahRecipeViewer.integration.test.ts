import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { authRoutes } from "../../routes/auth.routes";
import { dunnRoutes } from "../../routes/dunn.routes";
import { itradeRoutes } from "../../routes/itrade.routes";
import { mooyahSalesRoutes } from "../../routes/mooyahSales.routes";
import { recipeCatalogRoutes } from "../../routes/recipeCatalog.routes";
import { reportRoutes } from "../../routes/reports.routes";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();

async function seedCatalog(db: Pool) {
  for (const migration of [
    "0057_recipe_catalog.sql",
    "0058_recipe_catalog_access.sql",
    "0059_recipe_catalog_products.sql",
    "0060_recipe_catalog_costs.sql",
    "0061_recipe_catalog_purchase_history.sql",
    "0062_recipe_catalog_product_reviews.sql",
    "0072_recipe_versions.sql",
    "0073_recipe_ingredient_measurements.sql",
    "0074_recipe_volume_yield.sql",
    "0075_recipe_portion_confirmations.sql",
    "0076_recipe_purchase_portions.sql",
    "0077_recipe_unit_conversions.sql",
    "0078_prep_batch_measurements.sql",
    "0079_prep_batch_review_members.sql",
    "0080_recipe_conversion_review_members.sql",
    "0088_recipe_alternative_ingredient.sql",
    "0089_recipe_workbook_ounce_review.sql",
  ])
    await db.query(
      await readFile(
        path.resolve(__dirname, "../../migrations", migration),
        "utf8",
      ),
    );
  await db.query(`
    INSERT INTO brands(brand_key,display_name) VALUES('mooyah','MOOYAH');
    INSERT INTO franchisees(name) VALUES('Test owner');
    INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id)
      SELECT '204','mooyah','Test store',id FROM franchisees;
    CREATE TABLE public.mooyah_plum_franchisees(store_key text PRIMARY KEY,dsr_included boolean);
    INSERT INTO public.mooyah_plum_franchisees VALUES('204',true);
    CREATE TABLE recipe_catalog.purchase_store_aliases(brand_key text,invoice_store_id text,plum_store_key text);
    INSERT INTO recipe_catalog.imports(id,brand_key,source_system,content_sha256,status,source_files,source_snapshot,counts,completed_at)
      VALUES(gen_random_uuid(),'mooyah','mooyah_workbook',repeat('a',64),'active','[]','{}','{}',now());
    INSERT INTO recipe_catalog.ingredients(id,brand_key,name,source_import_id,source_data)
      SELECT gen_random_uuid(),'mooyah','Patty',id,'{}' FROM recipe_catalog.imports;
    INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,ingredient_id,external_id,last_import_id,source_data)
      SELECT gen_random_uuid(),'mooyah','mooyah_workbook','ingredient',id,'001',source_import_id,'{}' FROM recipe_catalog.ingredients;
    INSERT INTO recipe_catalog.products(id,brand_key,supplier,sku,name,source_data)
      VALUES(gen_random_uuid(),'mooyah','Test supplier','001','Test patty','{}');
  `);
  const { rows } = await db.query<{ ingredientId: string; productId: string }>(`
    INSERT INTO recipe_catalog.ingredient_products(brand_key,ingredient_id,product_id,mapping_status,source_data)
      SELECT 'mooyah',i.id,p.id,'accepted','{}' FROM recipe_catalog.ingredients i CROSS JOIN recipe_catalog.products p
      RETURNING ingredient_id AS "ingredientId", product_id AS "productId"
  `);
  return rows[0];
}

test(
  "MOOYAH corporate recipe access permits edits and flag reviews without granting sales or administration",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const database = await createIsolatedAccessTestDatabase("mooyah_recipes");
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
    app.use("/api/admin/itrade", itradeRoutes);
    app.use(
      "/api",
      authRoutes,
      recipeCatalogRoutes,
      mooyahSalesRoutes,
      dunnRoutes,
      reportRoutes,
    );
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await db.end();
      await database.cleanup();
    });
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

    const { ingredientId, productId } = await seedCatalog(db);
    await db.query(`
      INSERT INTO users(email,role,auth_policy) VALUES
        ('viewer@example.invalid','viewer','legacy'),('actor@example.invalid','admin','legacy');
      INSERT INTO authorization_rollout_state(user_id,state) SELECT id,'v2_enforced' FROM users;
      INSERT INTO platform_admin_assignments(user_id,is_active) SELECT id,true FROM users WHERE role='admin';
      INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode)
        SELECT id,'corporate_viewer','selected' FROM users WHERE role='viewer';
      INSERT INTO staff_brand_selections(profile_id,brand_key) SELECT id,'mooyah' FROM staff_access_profiles;
      INSERT INTO staff_module_grants(profile_id,module_id,action) SELECT id,'reciprofity-recipes','read' FROM staff_access_profiles;
    `);
    const [{ id: actor }, { id: viewer }] = (
      await db.query("SELECT id::int FROM users ORDER BY email")
    ).rows;
    const token = (id: number) =>
      `${env.COOKIE_NAME}=${jwt.sign({ sub: String(id) }, env.JWT_SECRET, { expiresIn: "5m" })}`;
    const viewerCookie = token(viewer),
      actorCookie = token(actor);
    const sessions = {
      staff: { Cookie: viewerCookie, "X-Access-Context": "staff" },
      account: { Cookie: viewerCookie },
      acting: { Cookie: actorCookie, "X-Act-As-User": String(viewer) },
      admin: { Cookie: actorCookie },
    };
    async function request(
      session: keyof typeof sessions,
      path: string,
      status = 200,
      method = "GET",
      body?: object,
    ) {
      const response = await fetch(base + path, {
        method,
        headers: {
          Origin: origin,
          ...sessions[session],
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      assert.equal(
        response.status,
        status,
        `${session} ${method} ${path} ${JSON.stringify(data)}`,
      );
      return data;
    }

    const catalog = "/recipe-catalog/mooyah";
    const recipes = `${catalog}/recipes`;
    const effectiveDate = "2025-11-24";
    const draft = {
      effectiveDate,
      definition: {
        name: "Burger",
        kind: "menu",
        lines: [{ ingredientId, quantity: 4, unit: "oz" }],
      },
    };
    const save = {
      ...draft,
      acknowledgedImpactIds: [],
      requestId: randomUUID(),
    };
    const measurement = {
      ingredientId,
      productId,
      purchaseUnit: "each",
      weightOz: 4,
      effectiveDate,
      expectedWeightOz: null,
    };
    const { recipeId, revision } = await request(
      "account",
      recipes,
      200,
      "POST",
      save,
    );
    const recipe = `${recipes}/${recipeId}`;
    const update = {
      ...save,
      requestId: randomUUID(),
      expectedRevision: revision,
      definition: { ...draft.definition, name: "Updated burger" },
    };
    const edited = await request(
      "acting",
      `${recipe}/versions`,
      200,
      "POST",
      update,
    );
    assert.equal(edited.recipeId, recipeId);
    assert.notEqual(edited.revision, revision);
    await request(
      "staff",
      `${catalog}/editor/measurements`,
      200,
      "POST",
      measurement,
    );

    const viewers = ["staff", "account", "acting"] as const;
    for (const session of viewers) {
      const { user } = await request(session, "/auth/me");
      assert.equal(user.id, viewer);
      assert.equal(user.role, "viewer");
      assert.deepEqual(user.accessibleBrands, ["mooyah"]);
      assert.deepEqual((await request(session, "/auth/brands")).brands, [
        "mooyah",
      ]);
      assert.deepEqual(user.access.effectiveModulesByBrand, {
        mooyah: ["reciprofity-recipes"],
      });
      assert.equal(user.access.canManagePlatform, false);
      assert.deepEqual(user.recipeCatalogBrands, ["mooyah"]);
      assert.ok(user.capabilities.includes("mooyah.recipes.manage"));
      assert.ok(!user.capabilities.includes("itrade.import"));
      if (session === "acting")
        assert.equal(user.impersonation.actor.id, actor);

      const index = await request(session, `${recipes}?view=index`);
      assert.equal(index.canEdit, true);
      assert.equal(index.recipes[0].name, update.definition.name);
      const detail = await request(session, recipe);
      assert.equal(detail.canEdit, true);
      assert.equal(detail.canViewSales, false);
      const editor = await request(
        session,
        `${recipe}/editor?effectiveDate=${effectiveDate}`,
      );
      assert.equal(editor.revision, edited.revision);
      const flags = await request(
        session,
        `${catalog}/flags?effectiveDate=${effectiveDate}`,
      );
      assert.equal(flags.canReview, true);
      assert.equal(flags.answers[0].ingredientId, ingredientId);
      await request(
        session,
        `${catalog}/editor/options?effectiveDate=${effectiveDate}`,
      );
      await request(session, `${catalog}/editor/preview`, 200, "POST", draft);
      for (const path of [
        "/admin/itrade/access",
        "/reports/daily-flash",
        "/reports/daily-flash/data",
        "/mooyah/plum/store-comp",
        "/mooyah/sales/daily",
        "/dunn/reciprofity/recipes",
        `${recipe}/sales`,
        `${catalog}/product-matches`,
      ])
        await request(session, path, 403);
      await request(session, "/admin/itrade/import", 403, "POST", {});
      await request(
        session,
        `${catalog}/product-matches/${ingredientId}/${productId}`,
        403,
        "PUT",
        { decision: "good", expectedVersion: 0 },
      );
    }
    for (const path of [
      `${catalog}/pricing-revision`,
      `${recipe}/cost-history`,
      `${catalog}/ingredients/${ingredientId}`,
      `${catalog}/products/${productId}`,
    ])
      await request("account", path);
    await request("admin", "/admin/itrade/access");
    assert.equal((await request("admin", recipe)).canViewSales, true);

    // Keep the live cookies and even a stale legacy catalog grant. Only the
    // selected corporate profile and its current V2 read grant can authorize.
    await db.query(`
      INSERT INTO recipe_catalog.access_grants(user_id, brand_key) SELECT user_id,'mooyah' FROM staff_access_profiles;
      DELETE FROM staff_module_grants;
    `);
    async function denied(session: (typeof viewers)[number]) {
      const { user } = await request(session, "/auth/me");
      assert.ok(
        !user.access.effectiveModulesByBrand.mooyah?.includes(
          "reciprofity-recipes",
        ),
      );
      assert.deepEqual(user.recipeCatalogBrands, []);
      assert.ok(!user.capabilities.includes("mooyah.recipes.manage"));
      await request(session, recipes, 403);
      await request(session, `${catalog}/flags`, 403);
      await request(session, `${catalog}/editor/measurements`, 403, "POST", {
        ...measurement,
        weightOz: 5,
        expectedWeightOz: 4,
      });
      await request(session, `${recipe}/versions`, 403, "POST", {
        ...update,
        requestId: randomUUID(),
        expectedRevision: edited.revision,
      });
    }
    for (const session of viewers) await denied(session);
    await db.query(
      "INSERT INTO staff_module_grants SELECT id,'daily-sales','read' FROM staff_access_profiles",
    );
    assert.deepEqual(
      (await request("account", "/auth/me")).user.access.effectiveModulesByBrand
        .mooyah,
      ["daily-sales"],
    );
    await denied("account");
    await db.query(
      "UPDATE staff_module_grants SET module_id='reciprofity-recipes'; UPDATE staff_access_profiles SET profile_kind='custom_staff'",
    );
    await denied("staff");
    await db.query(
      "UPDATE staff_access_profiles SET profile_kind='corporate_viewer'; UPDATE staff_brand_selections SET brand_key='dunn_brothers'",
    );
    await denied("account");
    await db.query(
      "DELETE FROM staff_brand_selections; UPDATE staff_access_profiles SET brand_mode='all'",
    );
    await denied("acting");
    const { rows } = await db.query(`
      SELECT (SELECT count(*)::int FROM recipe_catalog.recipe_versions) AS versions,
             (SELECT count(*)::int FROM recipe_catalog.ingredient_measurements) AS measurements,
             (SELECT count(*)::int FROM recipe_catalog.product_match_reviews) AS reviews
    `);
    assert.deepEqual(rows[0], { versions: 2, measurements: 1, reviews: 0 });
  },
);
