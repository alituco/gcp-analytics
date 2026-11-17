import assert from "node:assert/strict";
import test from "node:test";
import { AccessRepository } from "./repository";
import { buildRequestAuthContext } from "../auth/authorization.service";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();

test(
  "atomic authorization loads retain complete grants and caller isolation, with one round trip and immediate revocation on the next request",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const isolated = await createIsolatedAccessTestDatabase("atomic_access");
    const db = createAccessTestPool(isolated.databaseUrl);
    const previous = process.env.ACCESS_REQUIRE_V2;
    delete process.env.ACCESS_REQUIRE_V2;
    try {
      const owners = (
        await db.query(
          "INSERT INTO franchisees(name) VALUES('Atomic owner'),('Other owner') RETURNING id",
        )
      ).rows.map((row) => row.id);
      const orgs = (
        await db.query(
          "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Atomic owner',$1),('Other owner',$2) RETURNING id",
          owners,
        )
      ).rows.map((row) => row.id);
      const stores = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('7101','dunn_brothers','Current',$1),('7102','dunn_brothers','Former',$2),('7103','dunn_brothers','Other',$2) RETURNING id",
          owners,
        )
      ).rows.map((row) => Number(row.id));
      await db.query(
        "INSERT INTO store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,is_current,evidence) VALUES($1,$2,'2020-01-01','2025-01-01',false,'Synthetic former owner')",
        [stores[1], orgs[0]],
      );
      const users = (
        await db.query(
          "INSERT INTO users(email,role) VALUES('atomic@example.invalid','admin'),('legacy@example.invalid','admin') RETURNING id",
        )
      ).rows.map((row) => Number(row.id));
      await db.query(
        "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [users[0]],
      );
      const membership = (
        await db.query(
          "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,'viewer','selected','selected') RETURNING id",
          [users[0], orgs[0]],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO membership_store_selections(membership_id,store_id) VALUES($1,$2),($1,$3)",
        [membership, ...stores.slice(0, 2)],
      );
      await db.query(
        "INSERT INTO membership_module_selections(membership_id,module_id) VALUES($1,'daily-sales')",
        [membership],
      );
      await db.query(
        "INSERT INTO brand_module_approvals(brand_key,module_id,enabled) VALUES('dunn_brothers','daily-sales',true),('dunn_brothers','weekly-sales',false)",
      );
      await db.query(
        "INSERT INTO dbac_access_grants(user_id,access_level) VALUES($1,'read')",
        [users[0]],
      );
      const profile = (
        await db.query(
          "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,'custom_staff','selected') RETURNING id",
          [users[0]],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO staff_brand_selections(profile_id,brand_key) VALUES($1,'rusty_taco')",
        [profile],
      );
      await db.query(
        "INSERT INTO staff_module_grants(profile_id,module_id,action) VALUES($1,'daily-sales','read')",
        [profile],
      );
      const spy = t.mock.method(db, "query", db.query.bind(db));
      const repository = new AccessRepository(db);
      const loaded = await repository.load(users[0]);
      assert.equal(
        spy.mock.callCount(),
        1,
        "one statement supplies the complete permission snapshot",
      );
      assert(loaded);
      assert.equal(loaded.user.password_hash, null);
      assert.equal(loaded.snapshot.dbacGrant, "read");
      assert.equal(loaded.snapshot.platformAdmin, null);
      assert.deepEqual(
        loaded.snapshot.memberships[0].selectedStoreIds,
        stores.slice(0, 2),
      );
      assert.deepEqual(loaded.snapshot.memberships[0].selectedModuleIds, [
        "daily-sales",
      ]);
      assert.deepEqual(loaded.snapshot.staffProfiles[0].brandKeys, [
        "rusty_taco",
      ]);
      assert.deepEqual(loaded.snapshot.staffProfiles[0].moduleGrants, [
        { moduleId: "daily-sales", action: "read" },
      ]);
      assert.equal(
        loaded.stores.length,
        3,
        "retain unselected stores for number-ambiguity checks",
      );
      const former = loaded.stores.find(
        (store) => store.storeId === stores[1],
      )!;
      assert(
        former.ownershipPeriods.some(
          (period) =>
            period.organizationId === orgs[0] &&
            period.endDateExclusive === "2025-01-01",
        ),
      );
      assert(
        former.ownershipPeriods.some(
          (period) => period.organizationId === orgs[1] && period.isCurrent,
        ),
      );
      assert.equal(loaded.organizationNames[orgs[0]], "Atomic owner");
      const request = {
        method: "GET",
        baseUrl: "/api",
        path: "/dunn/kpis",
        query: {},
        headers: {},
      };
      let before = spy.mock.callCount();
      const authorization = await buildRequestAuthContext(
        users[0],
        request,
        db,
      );
      assert.equal(
        spy.mock.callCount() - before,
        1,
        "strict request has no duplicate user lookup",
      );
      assert(authorization);
      assert.deepEqual(
        authorization.accessibleStoreIdsByBrand.dunn_brothers,
        stores.slice(0, 2),
      );
      before = spy.mock.callCount();
      await assert.rejects(buildRequestAuthContext(users[1], request, db), {
        code: "ACCESS_MIGRATION_REQUIRED",
        status: 403,
      });
      assert.equal(spy.mock.callCount() - before, 1);

      const client = await db.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const initial = await repository.loadWithClient(client, users[0]);
        await db.query(
          "UPDATE brand_module_approvals SET enabled=false WHERE brand_key='dunn_brothers' AND module_id='daily-sales'",
        );
        const sameTransaction = await repository.loadWithClient(
          client,
          users[0],
        );
        assert.deepEqual(
          sameTransaction,
          initial,
          "loader retains the caller's transaction snapshot",
        );
        await client.query("COMMIT");
        await assert.rejects(buildRequestAuthContext(users[0], request, db), {
          code: "MODULE_FORBIDDEN",
        });
        const current = await repository.load(users[0]);
        assert.equal(
          current!.snapshot.brandModuleApprovals.find(
            (approval) => approval.moduleId === "daily-sales",
          )!.enabled,
          false,
        );
        assert(
          current!.snapshot.brandModulesRevision >
            initial!.snapshot.brandModulesRevision,
        );

        await client.query("BEGIN");
        await client.query(
          "UPDATE brand_module_approvals SET enabled=true WHERE brand_key='dunn_brothers' AND module_id='daily-sales'",
        );
        const ownWrite = await repository.loadWithClient(client, users[0]);
        assert.equal(
          ownWrite!.snapshot.brandModuleApprovals.find(
            (approval) => approval.moduleId === "daily-sales",
          )!.enabled,
          true,
        );
        await client.query("ROLLBACK");
        await assert.rejects(buildRequestAuthContext(users[0], request, db), {
          code: "MODULE_FORBIDDEN",
        });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      await db.query("UPDATE users SET is_active=false WHERE id=$1", [
        users[0],
      ]);
      assert.equal(await buildRequestAuthContext(users[0], request, db), null);
      assert.equal(await repository.loadForAuthorization(2_000_000_000), null);
    } finally {
      if (previous === undefined) delete process.env.ACCESS_REQUIRE_V2;
      else process.env.ACCESS_REQUIRE_V2 = previous;
      await db.end();
      await isolated.cleanup();
    }
  },
);
