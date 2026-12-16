import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../../config/db";
import {
  getRustyDailyTrend,
  getRustyDaypartSalesWithCoverage,
  getRustyHourlySales,
  getRustyStoreWeeklyHistory,
  getRustyWeeklyStores,
  getRustyWeeklySummary,
} from "../rusty/rusty.service";
import { withSharedSales } from "../sales/dashboardSources";
import { adapterExecution } from "./adapterTestSupport";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";
import { runWithAccessExecution } from "./runtime";

requireAccessDatabaseWhenConfigured();

test(
  "shared Rusty totals respect authorized stores and business dates, including after midnight",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const db = createAccessTestPool();
    const client = await db.connect();
    t.after(async () => {
      client.release();
      await db.end();
    });

    // Only store 11 from Nov 3 through Nov 6 is authorized. The portal sends
    // numeric store keys, while the access scope uses internal IDs.
    await client.query(`
      CREATE TEMP TABLE stores(id bigint, brand_key text, store_key text,
        display_name text, owner_franchisee_id bigint, comp boolean, is_active boolean);
      CREATE TEMP TABLE franchisees(id bigint, name text);
      CREATE TEMP TABLE store_site_profile(store_id bigint, tags text[]);
      INSERT INTO stores VALUES
        (11,'rusty_taco','001','Allowed',1,true,true),
        (12,'rusty_taco','2','Forbidden',1,true,true);
      CREATE TEMP TABLE sales_daily(brand_key text, store_id bigint, business_date date,
        net_sales_cents bigint, gross_sales_cents bigint, tax_cents bigint, trans_count bigint);
      INSERT INTO sales_daily VALUES
        ('rusty_taco',11,'2026-11-03',1501,1701,200,2),
        ('rusty_taco',11,'2026-11-02',99999,99999,0,100),
        ('rusty_taco',11,'2026-11-07',99999,99999,0,100),
        ('rusty_taco',11,'2025-11-04',99999,99999,0,100),
        ('rusty_taco',12,'2026-11-03',99999,99999,0,100),
        ('mooyah',11,'2026-11-03',99999,99999,0,100);
      CREATE TEMP TABLE sales_hourly AS
        SELECT brand_key, store_id, business_date, 0 AS hour, net_sales_cents, trans_count
        FROM sales_daily;
      INSERT INTO sales_hourly VALUES
        ('rusty_taco',11,'2026-11-03',24,-101,0),
        ('rusty_taco',11,'2026-11-03',25,200,1);
      CREATE TEMP TABLE fact_store_day AS
        SELECT brand_key, store_id, business_date, 100 AS net_sales_cents,
               gross_sales_cents, tax_cents AS taxes_cents, trans_count AS check_count
        FROM sales_daily;
    `);
    t.mock.method(pool, "query", (sql: string, values: unknown[]) =>
      client.query(
        sql.replace(/\b(?:public|sales_history|serving)\./g, "pg_temp."),
        values,
      ),
    );

    const brand = "rusty_taco";
    const asOf = "2026-11-08";
    const storeIds = [1, 2]; // Intentionally broader than the caller's scope.
    const week = { asOf, storeIds, weeks: 1 };
    await runWithAccessExecution(adapterExecution(brand), async () => {
      await withSharedSales(brand, "daily", async () => {
        assert.deepEqual(await getRustyDailyTrend(asOf, "1W", storeIds), [
          { date: "2026-11-03", sales: 15.01, traffic: 2 },
        ]);
        const parts = await getRustyDaypartSalesWithCoverage(
          asOf,
          "1W",
          storeIds,
        );
        const late = parts.daypartSales.find(
          (part) => part.daypart === "Late Night",
        );
        assert.equal(late?.sales, 16);
        assert.equal(late?.traffic, 3);
        assert.equal(parts.daypartCoverage.isComplete, true);
        // Enabling the daily dashboard alone leaves weekly on its old source.
        assert.equal(
          (await getRustyWeeklySummary(week)).weeklyData[0].sales,
          1,
        );
      });

      await withSharedSales(brand, "weekly", async () => {
        const { weeklyData } = await getRustyWeeklySummary(week);
        assert.equal(weeklyData[0].sales, 15.01);
        assert.equal(weeklyData[0].traffic, 2);
        assert.equal(weeklyData[0].grossSales, 17.01);
        assert.equal(weeklyData[0].tax, 2);
        const { stores } = await getRustyWeeklyStores(week);
        assert.deepEqual(
          stores.map((s) => s.storeId),
          ["1"],
        );
        assert.equal(stores[0].weeklySales, 15.01);
        assert.equal(stores[0].lastYearWeeklySales, 0);
        const history = await getRustyStoreWeeklyHistory({
          ...week,
          storeId: 1,
        });
        assert.deepEqual(history?.store.weeklyHistory, weeklyData);
        const latest = await getRustyWeeklySummary({ storeIds });
        assert.equal(latest.asOf, "2026-11-03");

        // Only the first legacy day should contribute. A reported zero
        // supersedes the second and the third is outside the access window.
        await client.query(`
          INSERT INTO fact_store_day VALUES
            ('rusty_taco',11,'2026-11-04',500,600,100,1),
            ('rusty_taco',11,'2026-11-05',800,900,100,2),
            ('rusty_taco',11,'2026-11-08',99999,99999,0,100);
          INSERT INTO sales_daily VALUES ('rusty_taco',11,'2026-11-05',0,0,0,0);
        `);
        const revised = await getRustyWeeklySummary(week);
        assert.equal(revised.weeklyData[0].sales, 20.01);
        assert.equal(revised.weeklyData[0].traffic, 3);
      });

      await withSharedSales(brand, "hourly", async () => {
        const hourly = await getRustyHourlySales({
          asOf,
          period: "WTD",
          allowedStoreIdNums: storeIds,
          selectedStoreIdNum: 1,
          weekday: 2, // Tuesday business date, including hours 24 and 25.
        });
        assert.deepEqual(hourly.current.hourly, [
          { hour: 0, net_sales: 14, orders_count: 2 },
          { hour: 1, net_sales: 2, orders_count: 1 },
        ]);
        assert.deepEqual(hourly.current.totals, {
          net_sales: 16,
          orders_count: 3,
        });
        assert.deepEqual(hourly.last_year.hourly, []);
      });
    });
  },
);
