import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../../config/db";
import { readDailyComparisons } from "../sales/dailyComparison";
import { readSharedSalesHorizons } from "../sales/comparableHorizons";
import { adapterExecution } from "./adapterTestSupport";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";
import { runWithAccessExecution } from "./runtime";

requireAccessDatabaseWhenConfigured();

test(
  "rolling and fiscal comparisons distinguish pre-opening zeros from closures using only authorized sales",
  {
    skip: !accessDatabaseConfigured,
  },
  async (t) => {
    const database = await createIsolatedAccessTestDatabase("daily_starts");
    const db = createAccessTestPool(database.databaseUrl);
    t.after(async () => {
      await db.end();
      await database.cleanup();
    });
    t.mock.method(pool, "query", db.query.bind(db));
    await db.query(`
    INSERT INTO franchisees(name) VALUES ('Sales fixture');
    INSERT INTO stores(id,store_key,brand_key,display_name,owner_franchisee_id)
      OVERRIDING SYSTEM VALUE
      SELECT v.*, f.id FROM franchisees f CROSS JOIN (VALUES
      (11,'001','rusty_taco','Existing'), (12,'002','rusty_taco','New'),
      (21,'001','dunn_brothers','Existing'), (22,'002','dunn_brothers','New')
      ) v WHERE f.name = 'Sales fixture';
    CREATE SCHEMA sales_history;
    CREATE TABLE sales_history.sales_daily AS
      SELECT s.id AS store_id,s.brand_key,f.day::date AS business_date,
             f.sales AS net_sales_cents,f.checks AS trans_count
      FROM stores s CROSS JOIN (VALUES
        ('2025-01-01', 100, 1),
        ('2025-11-19', 0, 3),
        ('2025-11-21', 100, 1),
        ('2026-11-18', 200, 2),
        ('2026-11-19', 200, 2),
        ('2026-11-20', 200, 2)
      ) AS f(day,sales,checks)
      WHERE f.day <> '2025-01-01' OR s.store_key='001';
  `);
    const range = { startDate: "2026-11-18", endDate: "2026-11-20" };
    const ly = { startDate: "2025-11-19", endDate: "2025-11-21" };
    const bounds = {
      ptd: range,
      qtd: range,
      ytd: range,
      lyPtd: ly,
      lyQtd: ly,
      lyYtd: ly,
    };
    for (const brand of ["dunn_brothers", "rusty_taco"] as const) {
      const firstId = brand === "rusty_taco" ? 11 : 21;
      for (const limited of [false, true]) {
        const scope = adapterExecution(
          brand,
          [firstId, firstId + 1].map((storeId) => ({
            storeId,
            startDate: limited ? "2025-10-01" : null,
            endDateExclusive: null,
          })),
        );
        await runWithAccessExecution(scope, async () => {
          const pairs = await readDailyComparisons(
            brand,
            range.startDate,
            range.endDate,
            [1, 2],
          );
          assert.deepEqual(
            pairs.filter((p) => p.storeKey === "2").map((p) => p.date),
            [range.endDate],
          );
          assert.equal(pairs.length, limited ? 2 : 4);
          const single = await readDailyComparisons(
            brand,
            range.startDate,
            range.startDate,
            [1],
          );
          assert.equal(single.length, limited ? 0 : 1);
          for (const part of await readSharedSalesHorizons(
            brand,
            bounds,
            [1, 2],
          )) {
            assert.equal(part.sales, 12);
            assert.equal(part.trafficCount, 12);
            assert.equal(part.coverage.matchedDays, pairs.length);
            assert.equal(part.varianceToLY, limited ? 100 : 300);
          }
        });
      }
    }
  },
);
