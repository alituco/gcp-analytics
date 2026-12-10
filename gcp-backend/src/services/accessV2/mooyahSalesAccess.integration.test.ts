import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();

test(
  "MOOYAH sales rollout records only the confirmed current owner and grants no access",
  { skip: !accessDatabaseConfigured },
  async () => {
    const database = await createIsolatedAccessTestDatabase("mooyah_rollout");
    const db = createAccessTestPool(database.databaseUrl);
    const client = await db.connect();
    try {
      const migration = await readFile(
        path.resolve("src/migrations/0094_mooyah_sales_access.sql"),
        "utf8",
      );
      await client.query(
        "INSERT INTO brands(brand_key,display_name) VALUES('mooyah','MOOYAH') ON CONFLICT DO NOTHING",
      );
      await client.query(
        "INSERT INTO franchisees(name,is_active) VALUES('Mooyah / Ownership Unconfirmed',false)",
      );
      await client.query(`INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id)
      SELECT k,'mooyah',k,f.id FROM franchisees f CROSS JOIN unnest(ARRAY['204','351','353','356','999']) k
      WHERE f.name = 'Mooyah / Ownership Unconfirmed'`);
      await client.query(migration);
      await client.query(migration);
      const owner = (
        await client.query(`SELECT s.store_key, f.name, p.start_business_date
      FROM mooyah_sales_reporting_stores r JOIN stores s ON s.id=r.store_id
      JOIN franchisees f ON f.id=s.owner_franchisee_id
      JOIN access_organizations o ON o.legacy_franchisee_id=f.id
      JOIN store_ownership_periods p ON p.store_id=s.id AND p.organization_id=o.id AND p.is_current
      ORDER BY s.store_key`)
      ).rows;
      assert.deepEqual(
        owner.map((o) => o.store_key),
        ["204", "351", "353", "356"],
      );
      assert.ok(
        owner.every(
          (o) =>
            o.name === "Gala - MOOYAH Corporate" &&
            o.start_business_date === null,
        ),
      );
      assert.deepEqual(
        (
          await client.query(`SELECT (SELECT count(*) FROM organization_memberships) AS members,
      (SELECT count(*) FROM access_invitations) AS invites,
      (SELECT count(*) FROM brand_module_approvals WHERE brand_key='mooyah' AND enabled) AS enabled`)
        ).rows[0],
        { members: "0", invites: "0", enabled: "0" },
      );
      await client.query(
        "INSERT INTO brand_module_approvals(brand_key,module_id,enabled) VALUES('mooyah','weekly-sales',true)",
      );
      await assert.rejects(
        client.query(
          "INSERT INTO brand_module_approvals(brand_key,module_id,enabled) VALUES('mooyah','dunn-hot-cold-analysis',true)",
        ),
        { code: "23514" },
      );
    } finally {
      client.release();
      await db.end();
      await database.cleanup();
    }
  },
);
