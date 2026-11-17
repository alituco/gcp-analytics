import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { before, after, describe, test } from "node:test";
import type { Pool } from "pg";
import { pool } from "../../config/db";
import * as recipes from "../../repositories/reciprofity.repo";
import { getDunnHistoricalCheckDetailRecord } from "../../repositories/dunnHistoricalChecks.repo";
import { getEzcaterOverview } from "../../repositories/ezcaterOverview.repo";
import {
  getPlumDailyLaborForDates,
  getPlumDailySalesForDates,
} from "../../repositories/plumIngestion.repo";
import {
  accessDatabaseConfigured,
  requireAccessDatabaseWhenConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
describe(
  "Corporate source queries isolate real PostgreSQL rows before joins and aggregates",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool;
    let isolated: Awaited<ReturnType<typeof createIsolatedAccessTestDatabase>>;
    const connectionEnds = new Set<Promise<void>>();
    const idleErrors: Error[] = [];
    const originalQuery = pool.query,
      originalConnect = pool.connect;
    let rusty: number, dunn: number, otherDunn: number;
    // Synthetic ingestion fixtures satisfy the actual source schemas and constraints.
    async function seed(table: string, input: Record<string, unknown>) {
      assert.match(table, /^(?:reciprofity|public)\.[a-z_]+$/);
      const [schema, name] = table.split(".");
      const columns = (
        await db.query(
          "SELECT column_name,data_type FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND is_nullable='NO' AND column_default IS NULL AND is_identity='NO'",
          [schema, name],
        )
      ).rows;
      const values = { ...input };
      for (const c of columns)
        if (!(c.column_name in values)) {
          values[c.column_name] = c.column_name.endsWith("sha256")
            ? "a".repeat(64)
            : c.data_type === "boolean"
              ? false
              : ["integer", "bigint", "numeric"].includes(c.data_type)
                ? 1
                : c.data_type === "jsonb"
                  ? {}
                  : c.data_type === "ARRAY"
                    ? []
                    : c.data_type.startsWith("timestamp")
                      ? "2026-10-01T00:00:00Z"
                      : c.data_type === "date"
                        ? "2026-10-01"
                        : "synthetic";
        }
      const names = Object.keys(values);
      for (const n of names) assert.match(n, /^[a-z][a-z0-9_]*$/);
      return (
        await db.query(
          `INSERT INTO ${table}(${names.map((n) => `"${n}"`).join(",")}) VALUES(${names.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
          Object.values(values),
        )
      ).rows[0];
    }
    before(async () => {
      isolated = await createIsolatedAccessTestDatabase("corporate_sources");
      db = createAccessTestPool(isolated.databaseUrl);
      db.on("connect", (client) => {
        const ended = new Promise<void>((resolve) =>
          client.once("end", resolve),
        );
        connectionEnds.add(ended);
        void ended.then(() => connectionEnds.delete(ended));
      });
      // Preserve idle failures as test failures instead of unhandled late events.
      db.on("error", (error) => idleErrors.push(error));
      pool.query = db.query.bind(db);
      pool.connect = db.connect.bind(db);
      for (const file of [
        "0034_reciprofity_catalog.sql",
        "0035_reciprofity_recipe_tags.sql",
        "0036_reciprofity_recipe_audit.sql",
        "0037_dunn_historical_checks.sql",
      ])
        await db.query(
          await readFile(
            path.resolve(__dirname, "../../migrations", file),
            "utf8",
          ),
        );
      const owner = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Source test fixtures') RETURNING id",
        )
      ).rows[0].id;
      [rusty, dunn, otherDunn] = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('001','rusty_taco','Own Rusty',$1),('001','dunn_brothers','Same number Dunn',$1),('002','dunn_brothers','Other Dunn',$1) RETURNING id",
          [owner],
        )
      ).rows.map((r) => Number(r.id));
      for (const brand of ["rusty_taco", "dunn_brothers"]) {
        await seed("reciprofity.import_runs", {
          brand_key: brand,
          source_snapshot_id: "synthetic",
        });
        await seed("reciprofity.recipes", {
          brand_key: brand,
          recipe_id: 1,
          name: `${brand} recipe`,
          sells_for_amount: 10,
          source_snapshot_id: "synthetic",
        });
        await seed("reciprofity.ingredients", {
          brand_key: brand,
          ingredient_id: 1,
          name: `${brand} ingredient`,
          source_snapshot_id: "synthetic",
        });
        await seed("reciprofity.products", {
          brand_key: brand,
          ingredient_id: 1,
          product_id: 1,
          name: `${brand} product`,
          source_snapshot_id: "synthetic",
        });
        await seed("reciprofity.recipe_components", {
          brand_key: brand,
          recipe_id: 1,
          component_row_id: "b".repeat(64),
          component_type: "ingredient",
          component_ingredient_id: 1,
          source_snapshot_id: "synthetic",
        });
      }
      await seed("reciprofity.recipes", {
        brand_key: "rusty_taco",
        recipe_id: 99,
        name: "Foreign-only recipe",
        source_snapshot_id: "synthetic",
      });
      await seed("reciprofity.ingredients", {
        brand_key: "rusty_taco",
        ingredient_id: 99,
        name: "Foreign-only ingredient",
        source_snapshot_id: "synthetic",
      });
      await seed("reciprofity.products", {
        brand_key: "rusty_taco",
        ingredient_id: 99,
        product_id: 99,
        name: "Foreign-only product",
        source_snapshot_id: "synthetic",
      });
      await db.query(`CREATE TABLE plum_daily_store_labor(store_id bigint,brand_key text,business_date date,labor_hours numeric,labor_cost numeric,labor_pct_net_sales numeric,guest_per_labor_hour numeric,orders_per_labor_hour numeric,no_data boolean,source text,scraped_at timestamptz);
      CREATE TABLE plum_daily_store_sales(store_id bigint,brand_key text,business_date date,net_sales numeric,gross_sales numeric,tax numeric,trans_count integer,no_data boolean,source text,scraped_at timestamptz);
      CREATE TABLE ezcater_portal_source_snapshots(id integer,account_key text,payment_id text,brand_key text,store_id bigint);
      CREATE TABLE ezcater_portal_payments(account_key text,payment_id text,source_snapshot_id integer,amount numeric,advertising_total numeric,sent_on date,fetched_at timestamptz);
      CREATE TABLE ezcater_portal_order_earnings(account_key text,source_payment_id text,net_earnings numeric,raw_financial_row jsonb);`);
    });
    after(async () => {
      pool.query = originalQuery;
      pool.connect = originalConnect;
      if (db) await db.end();
      // pg-pool's end() can resolve before idle clients finish closing their sockets.
      await Promise.all(connectionEnds);
      await pool.end();
      if (isolated) await isolated.cleanup();
      assert.deepEqual(idleErrors, []);
    });
    test("recipe list, recursive graph, ingredient, product and audit cannot cross brands with identical source IDs", async () => {
      const read = async () =>
        Promise.all([
          recipes.listReciprofityRecipeRecords("dunn_brothers"),
          recipes.getReciprofityRecipeGraphRecords({
            brandKey: "dunn_brothers",
            recipeId: "1",
            maxDepth: 20,
          }),
          recipes.getReciprofityIngredientDetailRecord({
            brandKey: "dunn_brothers",
            ingredientId: "1",
          }),
          recipes.getReciprofityProductDetailRecord({
            brandKey: "dunn_brothers",
            productId: "1",
          }),
          recipes.listReciprofityRecipeAuditRecords({
            brandKey: "dunn_brothers",
            recipeId: "1",
            limit: 20,
          }),
        ]);
      const before = await read();
      assert.equal(before[0]?.length, 1);
      assert.ok(JSON.stringify(before).includes("dunn_brothers ingredient"));
      assert.ok(!JSON.stringify(before).includes("rusty_taco"));
      await db.query(
        "UPDATE reciprofity.recipes SET name='Foreign changed',sells_for_amount=999999 WHERE brand_key='rusty_taco'",
      );
      await db.query(
        "UPDATE reciprofity.ingredients SET name='Foreign changed' WHERE brand_key='rusty_taco'",
      );
      await db.query(
        "UPDATE reciprofity.products SET name='Foreign changed',as_purchased_price_amount=999999 WHERE brand_key='rusty_taco'",
      );
      assert.deepEqual(await read(), before);
      assert.equal(
        await recipes.getReciprofityRecipeGraphRecords({
          brandKey: "dunn_brothers",
          recipeId: "99",
          maxDepth: 20,
        }),
        null,
      );
      assert.equal(
        await recipes.getReciprofityIngredientDetailRecord({
          brandKey: "dunn_brothers",
          ingredientId: "99",
        }),
        null,
      );
      assert.equal(
        await recipes.getReciprofityProductDetailRecord({
          brandKey: "dunn_brothers",
          productId: "99",
        }),
        null,
      );
      assert.equal(
        await recipes.listReciprofityRecipeAuditRecords({
          brandKey: "dunn_brothers",
          recipeId: "99",
          limit: 20,
        }),
        null,
      );
    });
    test("historical receipt lookup includes the authorized stable store and its brand", async () => {
      const run = await seed("public.dunn_historical_check_import_runs", {
        source_kind: "checks",
        source_object_key: "synthetic",
        target_start_date: "2026-10-01",
        target_end_date: "2026-10-01",
      });
      const checkIds: number[] = [];
      for (const store of [dunn, otherDunn]) {
        const check = await seed("public.dunn_historical_checks", {
          store_id: store,
          source_store_id: String(store),
          business_date: "2026-10-01",
          first_import_run_id: run.id,
          last_import_run_id: run.id,
          net_sales_cents: 100,
        });
        checkIds.push(Number(check.id));
        await seed("public.dunn_historical_check_receipts", {
          historical_check_id: check.id,
          store_id: store,
          receipt_payload: { line: `fixture ${store}` },
          first_import_run_id: run.id,
          last_import_run_id: run.id,
        });
      }
      const input = {
        brandKey: "dunn_brothers" as const,
        allowedStoreIds: [dunn],
        historicalCheckId: String(checkIds[0]),
      };
      const before = await getDunnHistoricalCheckDetailRecord(input);
      assert.ok(before);
      assert.equal(
        await getDunnHistoricalCheckDetailRecord({
          ...input,
          historicalCheckId: String(checkIds[1]),
        }),
        null,
      );
      assert.equal(
        await getDunnHistoricalCheckDetailRecord({
          ...input,
          allowedStoreIds: [rusty],
        }),
        null,
      );
      await db.query(
        "UPDATE dunn_historical_checks SET net_sales_cents=999999 WHERE store_id=$1",
        [otherDunn],
      );
      await db.query(
        "UPDATE dunn_historical_check_receipts SET receipt_payload=$2 WHERE store_id=$1",
        [otherDunn, { line: "Foreign private receipt" }],
      );
      assert.deepEqual(await getDunnHistoricalCheckDetailRecord(input), before);
    });
    test("labor/sales store-number joins reject foreign brands and inconsistent source rows", async () => {
      await db.query(
        "INSERT INTO plum_daily_store_labor(store_id,brand_key,business_date,labor_hours) VALUES($1,'rusty_taco','2026-10-01',10),($2,'dunn_brothers','2026-10-01',900),($2,'rusty_taco','2026-10-01',9999)",
        [rusty, dunn],
      );
      await db.query(
        "INSERT INTO plum_daily_store_sales(store_id,brand_key,business_date,net_sales) VALUES($1,'rusty_taco','2026-10-01',100),($2,'dunn_brothers','2026-10-01',900),($2,'rusty_taco','2026-10-01',9999)",
        [rusty, dunn],
      );
      const read = () =>
        Promise.all([
          getPlumDailyLaborForDates(
            "rusty_taco",
            "2026-10-01",
            "2026-10-01",
            [1],
          ),
          getPlumDailySalesForDates(
            "rusty_taco",
            "2026-10-01",
            "2026-10-01",
            [1],
          ),
        ]);
      const before = await read();
      assert.deepEqual(
        before.map((rows) => rows.map((row) => Number(row.store_id))),
        [[rusty], [rusty]],
      );
      await db.query(
        "UPDATE plum_daily_store_labor SET labor_hours=999999 WHERE store_id=$1",
        [dunn],
      );
      await db.query(
        "UPDATE plum_daily_store_sales SET net_sales=999999 WHERE store_id=$1",
        [dunn],
      );
      assert.deepEqual(await read(), before);
      await db.query(
        "UPDATE plum_daily_store_labor SET labor_hours=11 WHERE store_id=$1",
        [rusty],
      );
      assert.notDeepEqual(await read(), before);
    });
    test("catering money, weekly denominators, available stores and source freshness ignore outside-brand evidence", async () => {
      for (const [id, brand, store] of [
        [1, "rusty_taco", rusty],
        [2, "dunn_brothers", dunn],
      ] as const) {
        await db.query(
          "INSERT INTO ezcater_portal_source_snapshots VALUES($1,$2,$3,$2,$4)",
          [id, brand, String(id), store],
        );
        await db.query(
          "INSERT INTO ezcater_portal_payments VALUES($1,$2,$3,100,2,'2026-10-01','2026-10-02T00:00:00Z')",
          [brand, String(id), id],
        );
        await db.query(
          "INSERT INTO ezcater_portal_order_earnings VALUES($1,$2,100,$3)",
          [
            brand,
            String(id),
            {
              Status: "completed",
              "Event Date": "2026-10-01",
              "Food Total": "100",
            },
          ],
        );
      }
      const read = () =>
        getEzcaterOverview("rusty_taco", [rusty], {
          start: "2026-10-01",
          end: "2026-10-02",
          storeIds: [rusty],
        });
      const before = await read();
      assert.deepEqual(
        before.availableStores.map((s) => s.id),
        [rusty],
      );
      await db.query(
        "UPDATE ezcater_portal_payments SET amount=999999,fetched_at='2026-11-01T00:00:00Z' WHERE account_key='dunn_brothers'",
      );
      await db.query(
        "UPDATE ezcater_portal_order_earnings SET net_earnings=999999 WHERE account_key='dunn_brothers'",
      );
      assert.deepEqual(await read(), before);
      await db.query(
        "UPDATE ezcater_portal_payments SET amount=101 WHERE account_key='rusty_taco'",
      );
      assert.notDeepEqual(await read(), before);
    });
  },
);
