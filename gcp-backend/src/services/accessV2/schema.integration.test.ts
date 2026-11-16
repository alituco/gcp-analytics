import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { Pool, PoolClient } from "pg";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
type Queryable = Pick<PoolClient, "query">;
const hash = () => randomBytes(32).toString("hex");

async function seed(db: Queryable) {
  const suffix = randomUUID();
  const user = await db.query<{ id: string }>(
    "INSERT INTO public.users(email,password_hash,role) VALUES($1,NULL,'viewer') RETURNING id",
    [`access-${suffix}@example.invalid`],
  );
  const owners = await db.query<{ id: string }>(
    "INSERT INTO public.franchisees(name) VALUES($1),($2) RETURNING id",
    [`access-a-${suffix}`, `access-b-${suffix}`],
  );
  const organizations = await db.query<{ id: string }>(
    "INSERT INTO public.access_organizations(name,legacy_franchisee_id) VALUES($1,$2),($3,$4) RETURNING id",
    ["Synthetic A", owners.rows[0].id, "Synthetic B", owners.rows[1].id],
  );
  const stores = await db.query<{ id: string }>(
    `INSERT INTO public.stores(store_key,brand_key,display_name,owner_franchisee_id)
     VALUES($1,'rusty_taco','Synthetic Rusty',$2),($1,'dunn_brothers','Synthetic Dunn',$2) RETURNING id`,
    [suffix, owners.rows[0].id],
  );
  return {
    userId: user.rows[0].id,
    email: `access-${suffix}@example.invalid`,
    orgA: organizations.rows[0].id,
    orgB: organizations.rows[1].id,
    legacyA: owners.rows[0].id,
    legacyB: owners.rows[1].id,
    storeA: stores.rows[0].id,
    storeB: stores.rows[1].id,
  };
}
type Fixture = Awaited<ReturnType<typeof seed>>;

async function expectedError(
  db: PoolClient,
  sql: string,
  values: unknown[] = [],
  code = "23514",
) {
  await db.query("SAVEPOINT expected_failure");
  await assert.rejects(db.query(sql, values), { code });
  await db.query("ROLLBACK TO SAVEPOINT expected_failure");
  await db.query("RELEASE SAVEPOINT expected_failure");
}

async function invite(db: Queryable, f: Fixture) {
  const result = await db.query<{ id: string }>(
    `INSERT INTO public.access_invitations(organization_id,email,token_hash,issuer_user_id,
      issuer_context_kind,issuer_revision,target_role,expires_at)
     VALUES($1,$2,$3,$4,'platform',1,'viewer',now()+interval '7 days') RETURNING id`,
    [f.orgA, f.email, hash(), f.userId],
  );
  return result.rows[0].id;
}

describe(
  "Access v2 real PostgreSQL constraints and transactions",
  { skip: !accessDatabaseConfigured, concurrency: false },
  () => {
    let db: Pool;
    before(async () => {
      db = createAccessTestPool();
      const result = await db.query(
        "SELECT to_regclass('public.authorization_rollout_state') IS NOT NULL AS ready",
      );
      assert.equal(
        result.rows[0].ready,
        true,
        "Bootstrap the isolated schema first",
      );
    });
    after(async () => db?.end());

    async function fixture(
      run: (client: PoolClient, f: Fixture) => Promise<void>,
    ) {
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await run(client, await seed(client));
        // Exercise deferred ownership consistency even though fixtures roll back.
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }

    test("new schema leaves legacy accounts and DBAC grants unchanged and selected scopes empty", async () => {
      await fixture(async (client, f) => {
        const membership = await client.query<{ id: string }>(
          "INSERT INTO public.organization_memberships(user_id,organization_id,role) VALUES($1,$2,'viewer') RETURNING id",
          [f.userId, f.orgA],
        );
        await client.query(
          "INSERT INTO public.dbac_access_grants(user_id,access_level) VALUES($1,'read')",
          [f.userId],
        );
        const result = await client.query(
          `SELECT u.authorization_version, r.state, m.store_mode, m.module_mode,
            (SELECT count(*)::int FROM public.membership_store_selections WHERE membership_id=m.id) stores,
            (SELECT count(*)::int FROM public.membership_module_selections WHERE membership_id=m.id) modules,
            d.access_level FROM public.users u JOIN public.organization_memberships m ON m.user_id=u.id
            LEFT JOIN public.authorization_rollout_state r ON r.user_id=u.id
            JOIN public.dbac_access_grants d ON d.user_id=u.id WHERE m.id=$1`,
          [membership.rows[0].id],
        );
        assert.deepEqual(result.rows[0], {
          authorization_version: 1,
          state: null,
          store_mode: "selected",
          module_mode: "selected",
          stores: 0,
          modules: 0,
          access_level: "read",
        });
      });
    });

    test("account fence is atomic, monotonic and remains present independently of its rollout row", async () => {
      await fixture(async (client, f) => {
        await client.query("SAVEPOINT before_enforcement");
        await client.query(
          "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
          [f.userId],
        );
        assert.equal(
          (
            await client.query(
              "SELECT authorization_version FROM public.users WHERE id=$1",
              [f.userId],
            )
          ).rows[0].authorization_version,
          2,
        );
        await client.query("ROLLBACK TO SAVEPOINT before_enforcement");
        assert.equal(
          (
            await client.query(
              "SELECT authorization_version FROM public.users WHERE id=$1",
              [f.userId],
            )
          ).rows[0].authorization_version,
          1,
        );
        await client.query(
          "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
          [f.userId],
        );
        const initial = (
          await client.query(
            "SELECT enforced_at FROM public.authorization_rollout_state WHERE user_id=$1",
            [f.userId],
          )
        ).rows[0].enforced_at;
        await client.query(
          "UPDATE public.authorization_rollout_state SET state='blocked',enforced_at=NULL,revision=1 WHERE user_id=$1",
          [f.userId],
        );
        await client.query(
          "UPDATE public.authorization_rollout_state SET state='v2_enforced' WHERE user_id=$1",
          [f.userId],
        );
        const state = (
          await client.query(
            "SELECT enforced_at,revision FROM public.authorization_rollout_state WHERE user_id=$1",
            [f.userId],
          )
        ).rows[0];
        assert.deepEqual(state.enforced_at, initial);
        assert.equal(state.revision, "3");
        await expectedError(
          client,
          "UPDATE public.authorization_rollout_state SET state='legacy' WHERE user_id=$1",
          [f.userId],
        );
        await expectedError(
          client,
          "DELETE FROM public.authorization_rollout_state WHERE user_id=$1",
          [f.userId],
        );
        await expectedError(
          client,
          "UPDATE public.users SET authorization_version=1 WHERE id=$1",
          [f.userId],
        );
        await expectedError(
          client,
          "UPDATE public.authorization_rollout_state SET user_id=$1 WHERE user_id=$2",
          [Number(f.userId) + 1, f.userId],
        );
      });
    });

    test("multiple memberships remain distinct and invalid admin scopes or module approvals fail", async () => {
      await fixture(async (client, f) => {
        await client.query(
          "INSERT INTO public.organization_memberships(user_id,organization_id,role) VALUES($1,$2,'viewer'),($1,$3,'viewer')",
          [f.userId, f.orgA, f.orgB],
        );
        await expectedError(
          client,
          "INSERT INTO public.organization_memberships(user_id,organization_id,role) VALUES($1,$2,'viewer')",
          [f.userId, f.orgA],
          "23505",
        );
        await expectedError(
          client,
          "UPDATE public.organization_memberships SET role='admin' WHERE user_id=$1 AND organization_id=$2",
          [f.userId, f.orgA],
        );
        await client.query(
          "UPDATE public.organization_memberships SET role='owner',store_mode='all_eligible',module_mode='all_approved' WHERE user_id=$1 AND organization_id=$2",
          [f.userId, f.orgA],
        );
        await expectedError(
          client,
          "INSERT INTO public.brand_module_approvals(brand_key,module_id) VALUES('rusty_taco','dunn-hot-cold-analysis')",
        );
        await expectedError(
          client,
          "INSERT INTO public.brand_module_approvals(brand_key,module_id) VALUES('rusty_taco','data-validation')",
        );
        const memberships = (
          await client.query(
            "SELECT role FROM public.organization_memberships WHERE user_id=$1 ORDER BY role",
            [f.userId],
          )
        ).rows;
        assert.deepEqual(memberships, [{ role: "owner" }, { role: "viewer" }]);
      });
    });

    test("child additions and removals advance membership, staff and brand revisions", async () => {
      await fixture(async (client, f) => {
        const id = (
          await client.query(
            "INSERT INTO public.organization_memberships(user_id,organization_id,role) VALUES($1,$2,'viewer') RETURNING id",
            [f.userId, f.orgA],
          )
        ).rows[0].id;
        await client.query(
          "INSERT INTO public.membership_store_selections VALUES($1,$2)",
          [id, f.storeA],
        );
        await client.query(
          "INSERT INTO public.membership_module_selections VALUES($1,'daily-sales')",
          [id],
        );
        await client.query(
          "DELETE FROM public.membership_store_selections WHERE membership_id=$1",
          [id],
        );
        assert.equal(
          (
            await client.query(
              "SELECT revision FROM public.organization_memberships WHERE id=$1",
              [id],
            )
          ).rows[0].revision,
          "4",
        );
        const brandRevision = Number(
          (
            await client.query(
              "SELECT revision FROM public.brand_module_settings WHERE singleton=true",
            )
          ).rows[0].revision,
        );
        await client.query(
          "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true)",
        );
        await client.query(
          "UPDATE public.brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco'",
        );
        assert.equal(
          Number(
            (
              await client.query(
                "SELECT revision FROM public.brand_module_settings WHERE singleton=true",
              )
            ).rows[0].revision,
          ),
          brandRevision + 2,
        );
        assert.equal(
          (
            await client.query(
              "SELECT revision FROM public.access_organizations WHERE id=$1",
              [f.orgA],
            )
          ).rows[0].revision,
          "1",
        );
        const profile = (
          await client.query(
            "INSERT INTO public.staff_access_profiles(user_id,profile_kind) VALUES($1,'corporate_viewer') RETURNING id",
            [f.userId],
          )
        ).rows[0].id;
        await client.query(
          "INSERT INTO public.staff_module_grants VALUES($1,'daily-sales','read')",
          [profile],
        );
        await client.query(
          "DELETE FROM public.staff_module_grants WHERE profile_id=$1",
          [profile],
        );
        assert.equal(
          (
            await client.query(
              "SELECT revision FROM public.staff_access_profiles WHERE id=$1",
              [profile],
            )
          ).rows[0].revision,
          "3",
        );
        await expectedError(
          client,
          "INSERT INTO public.staff_module_grants VALUES($1,'daily-sales','manage')",
          [profile],
        );
        await expectedError(
          client,
          "INSERT INTO public.staff_module_grants VALUES($1,'dbac-sales','read')",
          [profile],
        );
      });
    });

    test("ownership ranges use half-open dates, reject overlap/infinity and retain unknown starts explicitly", async () => {
      await fixture(async (client, f) => {
        await client.query(
          `INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,evidence)
          VALUES($1,$2,'2025-01-01','2025-07-01','synthetic'),($1,$3,'2025-07-01','2026-01-01','synthetic')`,
          [f.storeA, f.orgA, f.orgB],
        );
        await expectedError(
          client,
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,evidence) VALUES($1,$2,'2025-06-30','2025-07-02','overlap')",
          [f.storeA, f.orgB],
          "23P01",
        );
        await expectedError(
          client,
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,evidence) VALUES($1,$2,'-infinity','2025-01-01','unknown is not infinity')",
          [f.storeA, f.orgA],
        );
        await expectedError(
          client,
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,evidence) VALUES($1,$2,'2024-01-01','2024-01-01','empty')",
          [f.storeA, f.orgA],
        );
        await client.query(
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,NULL,true,'confirmed current; acquisition unresolved')",
          [f.storeA, f.orgA],
        );
        await expectedError(
          client,
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,is_current,evidence) VALUES($1,$2,true,'second current')",
          [f.storeA, f.orgB],
          "23505",
        );
        await client.query(
          "UPDATE public.store_ownership_periods SET is_current=false,end_business_date='2026-03-01' WHERE store_id=$1 AND is_current",
          [f.storeA],
        );
        const unknown = (
          await client.query(
            "SELECT start_business_date FROM public.store_ownership_periods WHERE store_id=$1 AND start_business_date IS NULL",
            [f.storeA],
          )
        ).rows;
        assert.deepEqual(unknown, [{ start_business_date: null }]);
        assert.equal(
          (
            await client.query(
              "SELECT revision FROM public.store_access_revisions WHERE store_id=$1",
              [f.storeA],
            )
          ).rows[0].revision,
          "4",
        );
      });
    });

    test("transfer and compatibility pointer agree at commit, and direct legacy changes cannot bypass the ledger", async () => {
      await fixture(async (client, f) => {
        await client.query(
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2025-01-01',true,'synthetic')",
          [f.storeA, f.orgA],
        );
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query("SET CONSTRAINTS ALL DEFERRED");
        await client.query("SAVEPOINT direct_pointer");
        await client.query(
          "UPDATE public.stores SET owner_franchisee_id=$2 WHERE id=$1",
          [f.storeA, f.legacyB],
        );
        await assert.rejects(client.query("SET CONSTRAINTS ALL IMMEDIATE"), {
          code: "23514",
        });
        await client.query("ROLLBACK TO SAVEPOINT direct_pointer");
        await client.query(
          "UPDATE public.store_ownership_periods SET is_current=false,end_business_date='2026-01-01' WHERE store_id=$1 AND is_current",
          [f.storeA],
        );
        await client.query(
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2026-01-01',true,'synthetic transfer')",
          [f.storeA, f.orgB],
        );
        await client.query(
          "UPDATE public.stores SET owner_franchisee_id=$2 WHERE id=$1",
          [f.storeA, f.legacyB],
        );
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        assert.equal(
          (
            await client.query(
              "SELECT organization_id FROM public.store_ownership_periods WHERE store_id=$1 AND is_current",
              [f.storeA],
            )
          ).rows[0].organization_id,
          f.orgB,
        );
      });
    });

    test("invitation acceptance and enforcement roll back together; terminal states cannot reopen", async () => {
      await fixture(async (client, f) => {
        const id = await invite(client, f);
        await expectedError(
          client,
          "UPDATE public.access_invitations SET status='accepted' WHERE id=$1",
          [id],
        );
        await client.query("SAVEPOINT acceptance");
        await client.query(
          "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
          [f.userId],
        );
        await client.query(
          "INSERT INTO public.organization_memberships(user_id,organization_id,role) VALUES($1,$2,'viewer')",
          [f.userId, f.orgA],
        );
        await client.query(
          "UPDATE public.access_invitations SET status='accepted',consumed_at=now(),consumed_by=$2 WHERE id=$1",
          [id, f.userId],
        );
        await client.query("ROLLBACK TO SAVEPOINT acceptance");
        assert.equal(
          (
            await client.query(
              "SELECT authorization_version FROM public.users WHERE id=$1",
              [f.userId],
            )
          ).rows[0].authorization_version,
          1,
        );
        assert.equal(
          (
            await client.query(
              "SELECT count(*)::int AS n FROM public.organization_memberships WHERE user_id=$1",
              [f.userId],
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await client.query(
              "SELECT status FROM public.access_invitations WHERE id=$1",
              [id],
            )
          ).rows[0].status,
          "pending",
        );
        await client.query(
          "UPDATE public.access_invitations SET status='revoked' WHERE id=$1",
          [id],
        );
        await expectedError(
          client,
          "UPDATE public.access_invitations SET status='pending' WHERE id=$1",
          [id],
        );
        await expectedError(
          client,
          "DELETE FROM public.access_invitations WHERE id=$1",
          [id],
        );
        await expectedError(
          client,
          "INSERT INTO public.invitation_store_selections VALUES($1,$2)",
          [id, f.storeA],
        );
      });
    });

    test("acceptance cannot commit before enforcement or after global/org revocation or an email conflict", async () => {
      await fixture(async (client, f) => {
        const id = await invite(client, f);
        const accept =
          "UPDATE public.access_invitations SET status='accepted',consumed_at=now(),consumed_by=$2 WHERE id=$1";
        await client.query("SAVEPOINT missing_fence");
        await client.query(accept, [id, f.userId]);
        await assert.rejects(client.query("SET CONSTRAINTS ALL IMMEDIATE"), {
          code: "23514",
        });
        await client.query("ROLLBACK TO SAVEPOINT missing_fence");
        await client.query(
          "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
          [f.userId],
        );
        const denials: [string, unknown[]][] = [
          ["UPDATE public.users SET is_active=false WHERE id=$1", [f.userId]],
          [
            "UPDATE public.access_organizations SET is_active=false WHERE id=$1",
            [f.orgA],
          ],
          [
            "UPDATE public.authorization_rollout_state SET state='blocked' WHERE user_id=$1",
            [f.userId],
          ],
          [
            "UPDATE public.users SET email=$2 WHERE id=$1",
            [f.userId, `changed-${randomUUID()}@example.invalid`],
          ],
          [
            "INSERT INTO public.users(email,password_hash,role,is_active) VALUES($1,NULL,'viewer',false)",
            [f.email.toUpperCase()],
          ],
        ];
        for (const [sql, values] of denials) {
          await client.query("SAVEPOINT revoked_before_acceptance");
          await client.query(sql, values);
          await client.query(accept, [id, f.userId]);
          await assert.rejects(client.query("SET CONSTRAINTS ALL IMMEDIATE"), {
            code: "23514",
          });
          await client.query("ROLLBACK TO SAVEPOINT revoked_before_acceptance");
        }
        await client.query(accept, [id, f.userId]);
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      });
    });

    test("audit is append-only and rejects nested credential fields", async () => {
      await fixture(async (client, f) => {
        const id = (
          await client.query(
            "INSERT INTO public.access_audit_events(actor_user_id,actor_context_kind,action,target_type,target_id,reason) VALUES($1,'platform','membership.revoke','membership',$2,'Synthetic test') RETURNING id",
            [f.userId, randomUUID()],
          )
        ).rows[0].id;
        await expectedError(
          client,
          "UPDATE public.access_audit_events SET reason='rewrite' WHERE id=$1",
          [id],
        );
        await expectedError(
          client,
          "DELETE FROM public.access_audit_events WHERE id=$1",
          [id],
        );
        await expectedError(
          client,
          "INSERT INTO public.access_audit_events(actor_context_kind,action,target_type,target_id,reason,details) VALUES('system','test','test','test','test',$1)",
          [{ nested: { refresh_token: "not-a-real-token" } }],
        );
      });
    });

    test("concurrent ownership writers cannot commit two current owners", async () => {
      // This race needs committed shared rows. All rows are synthetic and remain
      // in the explicitly named disposable local database for race evidence.
      const f = await seed(db);
      const first = await db.connect();
      const second = await db.connect();
      try {
        await first.query("BEGIN");
        await second.query("BEGIN");
        await first.query(
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,is_current,evidence) VALUES($1,$2,true,'race first')",
          [f.storeA, f.orgA],
        );
        const pending = second.query(
          "INSERT INTO public.store_ownership_periods(store_id,organization_id,is_current,evidence) VALUES($1,$2,true,'race second')",
          [f.storeA, f.orgA],
        );
        const rejected = assert.rejects(pending, { code: "23505" });
        await first.query("COMMIT");
        await rejected;
        await second.query("ROLLBACK");
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.store_ownership_periods WHERE store_id=$1 AND is_current",
              [f.storeA],
            )
          ).rows[0].n,
          1,
        );
      } finally {
        await first.query("ROLLBACK");
        await second.query("ROLLBACK");
        first.release();
        second.release();
      }
    });

    test("simultaneous invitation acceptance consumes the pending token once", async () => {
      const f = await seed(db);
      const id = await invite(db, f);
      await db.query(
        "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [f.userId],
      );
      const first = await db.connect();
      const second = await db.connect();
      const consume = `UPDATE public.access_invitations SET status='accepted',consumed_at=now(),consumed_by=$2
        WHERE id=$1 AND status='pending' AND expires_at>now() RETURNING id`;
      try {
        await first.query("BEGIN");
        await second.query("BEGIN");
        assert.equal((await first.query(consume, [id, f.userId])).rowCount, 1);
        const pending = second.query(consume, [id, f.userId]);
        await first.query("COMMIT");
        assert.equal((await pending).rowCount, 0);
        await second.query("COMMIT");
      } finally {
        await first.query("ROLLBACK");
        await second.query("ROLLBACK");
        first.release();
        second.release();
      }
    });
  },
);
