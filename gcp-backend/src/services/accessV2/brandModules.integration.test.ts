import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();

test(
  "brand migration preserves the union of existing approvals once and never republishes later legacy edits",
  { skip: !accessDatabaseConfigured },
  async () => {
    const isolated = await createIsolatedAccessTestDatabase("brand_migration");
    const db = createAccessTestPool(isolated.databaseUrl);
    try {
      const migration = await readFile(
        path.resolve(
          __dirname,
          "../../migrations/0078_brand_module_availability.sql",
        ),
        "utf8",
      );
      const sources = (
        await db.query(
          "INSERT INTO franchisees(name,is_active) VALUES('Synthetic A',true),('Synthetic B',true),('Inactive source',false),('Inactive access',true),('Historical source',true) RETURNING id",
        )
      ).rows.map((row) => row.id);
      const organizations = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id,is_active) VALUES('Synthetic A',$1,true),('Synthetic B',$2,true),('Inactive source',$3,true),('Unlinked source',NULL,true),('Inactive access',$4,false),('Historical source',$5,true) RETURNING id",
          sources,
        )
      ).rows.map((row) => row.id);
      const owned = await db.query(
        "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id,is_active) VALUES('seed-a','rusty_taco','A',$1,true),('seed-b','rusty_taco','B',$2,true),('seed-dunn','dunn_brothers','Dunn',$2,false),('seed-inactive-source','rusty_taco','Inactive source',$3,true),('seed-inactive-access','dunn_brothers','Inactive access',$4,true) RETURNING id,store_key",
        sources.slice(0, 4),
      );
      await db.query(
        "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,is_current,evidence) VALUES($1,$2,'2020-01-01','2024-01-01',false,'Synthetic retained history')",
        [
          owned.rows.find((row) => row.store_key === "seed-dunn").id,
          organizations[5],
        ],
      );
      await db.query(
        "INSERT INTO organization_module_approvals(organization_id,brand_key,module_id,enabled) VALUES($1,'rusty_taco','daily-sales',true),($2,'rusty_taco','daily-sales',true),($2,'rusty_taco','weekly-sales',false),($2,'dunn_brothers','dunn-hot-cold-analysis',true),($3,'rusty_taco','hourly-sales',true),($4,'dunn_brothers','weekly-sales',true),($5,'dunn_brothers','hourly-sales',true),($1,'dunn_brothers','weekly-sales',true),($6,'dunn_brothers','daily-sales',true)",
        organizations,
      );
      // The helper installs the current schema. Removing only the fresh singleton
      // reproduces the first-upgrade seed without disturbing any live database.
      await db.query("DELETE FROM brand_module_settings");
      await db.query(migration);
      const rows = async () =>
        (
          await db.query(
            "SELECT brand_key,module_id,enabled FROM brand_module_approvals ORDER BY brand_key,module_id",
          )
        ).rows;
      assert.deepEqual(await rows(), [
        { brand_key: "dunn_brothers", module_id: "daily-sales", enabled: true },
        {
          brand_key: "dunn_brothers",
          module_id: "dunn-hot-cold-analysis",
          enabled: true,
        },
        { brand_key: "rusty_taco", module_id: "daily-sales", enabled: true },
      ]);
      await db.query(
        "UPDATE brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco'",
      );
      const revision = (
        await db.query(
          "SELECT revision FROM brand_module_settings WHERE singleton",
        )
      ).rows[0].revision;
      await db.query(
        "UPDATE organization_module_approvals SET enabled=true WHERE module_id='weekly-sales'",
      );
      await db.query(migration);
      assert.deepEqual(await rows(), [
        { brand_key: "dunn_brothers", module_id: "daily-sales", enabled: true },
        {
          brand_key: "dunn_brothers",
          module_id: "dunn-hot-cold-analysis",
          enabled: true,
        },
        { brand_key: "rusty_taco", module_id: "daily-sales", enabled: false },
      ]);
      assert(
        Number(
          (
            await db.query(
              "SELECT revision FROM brand_module_settings WHERE singleton",
            )
          ).rows[0].revision,
        ) >= Number(revision),
      );
      assert.equal(
        Number(
          (await db.query("SELECT count(*) FROM organization_module_approvals"))
            .rows[0].count,
        ),
        9,
      );
    } finally {
      await db.end();
      await isolated.cleanup();
    }
  },
);
