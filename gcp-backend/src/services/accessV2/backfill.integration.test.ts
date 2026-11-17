import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { Pool } from "pg";
import {
  applyBackfill,
  inspectBackfill,
  previewBackfill,
  type BackfillSnapshot,
} from "./backfill";
import {
  BackfillError,
  parseBackfillManifest,
  type BackfillManifest,
  type BackfillTarget,
} from "./backfillInput";
import { AccessRepository } from "./repository";
import { resolveAccessContext } from "./policy";
import { buildAccessView } from "./http";
import { resolveStoreScope } from "./scope";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";
requireAccessDatabaseWhenConfigured();
const options = { skip: !accessDatabaseConfigured };
const code = (expected: string) => (error: unknown) =>
  error instanceof BackfillError && error.code === expected;
function expected(a: BackfillSnapshot["accounts"][number]) {
  return {
    email: a.email,
    isActive: a.isActive,
    accessRevision: a.accessRevision,
    authorizationVersion: a.authorizationVersion as 1 | 2,
    sourceFactsHash: a.sourceFactsHash,
    dbac: a.dbac,
  };
}
async function fixture(
  work: (f: {
    db: Pool;
    target: BackfillTarget;
    manifest: BackfillManifest;
    ids: number[];
    storeIds: number[];
    org: string;
  }) => Promise<void>,
) {
  const isolated = await createIsolatedAccessTestDatabase("backfill");
  const db = createAccessTestPool(isolated.databaseUrl);
  const connectionEnds: Promise<void>[] = [];
  const idleErrors: Error[] = [];
  db.on("connect", (client) => {
    connectionEnds.push(
      new Promise<void>((resolve) => client.once("end", resolve)),
    );
  });
  db.on("error", (error) => idleErrors.push(error));
  try {
    const url = new URL(isolated.databaseUrl);
    const target = {
      label: "guarded local rehearsal",
      host: url.hostname,
      port: Number(url.port),
      database: url.pathname.slice(1),
      user: url.username,
      cognitoPoolId: "us-west-2_AccessFixture",
      cognitoIssuer:
        "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_AccessFixture",
    };
    const groups = (
      await db.query(
        "INSERT INTO franchisees(name) VALUES('Corporate visibility container'),('Verified business') RETURNING id",
      )
    ).rows.map((r) => Number(r.id));
    const ids: number[] = [];
    for (const [name, role, active, group] of [
      ["operator", "admin", true, groups[0]],
      ["corporate", "viewer", true, groups[0]],
      ["member", "viewer", true, groups[1]],
      ["disabled", "viewer", false, groups[0]],
    ] as const)
      ids.push(
        Number(
          (
            await db.query(
              "INSERT INTO users(email,password_hash,role,is_active,franchisee_id) VALUES($1,'synthetic-credential',$2,$3,$4) RETURNING id",
              [`${name}@example.invalid`, role, active, group],
            )
          ).rows[0].id,
        ),
      );
    const storeIds = (
      await db.query(
        "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('001','rusty_taco','Owned business store',$1),('002','rusty_taco','Corporate scope only',$2),('001','dunn_brothers','Other brand',$2) RETURNING id",
        [groups[1], groups[0]],
      )
    ).rows.map((r) => Number(r.id));
    await db.query(
      "INSERT INTO franchisee_store_access(franchisee_id,store_id) VALUES($1,$2)",
      [groups[0], storeIds[0]],
    );
    await db.query(
      "INSERT INTO dbac_access_grants(user_id,access_level) VALUES($1,'read')",
      [ids[1]],
    );
    const identity = await db.query(
      "INSERT INTO user_auth_identities(user_id,issuer,subject,provider,verified_email) VALUES($1,$2,'synthetic-native-subject','cognito','corporate@example.invalid') RETURNING id",
      [ids[1], target.cognitoIssuer],
    );
    await db.query(
      "INSERT INTO auth_sessions(id,token_hash,user_id,identity_id,refresh_token_enc,access_expires_at,expires_at,revoked_at) VALUES($1,$2,$3,$4,'synthetic-encrypted-refresh',now()+interval '15 minutes',now()+interval '1 day',now())",
      [randomUUID(), "a".repeat(64), ids[1], identity.rows[0].id],
    );
    await db.query(
      "INSERT INTO cognito_migration_accounts(user_id,issuer,email,password_hash_fingerprint) SELECT id,$2,email,encode(sha256(convert_to(password_hash,'UTF8')),'hex') FROM users WHERE id=$1",
      [ids[2], target.cognitoIssuer],
    );
    await db.query(
      "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES('rusty_taco','daily-sales',true)",
    );
    const state = await inspectBackfill(db, target);
    const org = randomUUID();
    const manifest = parseBackfillManifest({
      version: 1,
      mode: "initial",
      target,
      actorUserId: ids[0],
      reason: "Approved synthetic rollout rehearsal",
      evidenceReference: "fixture://reviewed-account-and-owner-evidence",
      accounts: state.accounts.map((a, i) => ({
        userId: a.userId,
        expected: expected(a),
        target:
          i === 0
            ? { kind: "platform" }
            : i === 1
              ? {
                  kind: "staff",
                  profileId: randomUUID(),
                  profileKind: "corporate_viewer",
                  brandMode: "selected",
                  brandKeys: ["rusty_taco"],
                  moduleIds: ["daily-sales", "weekly-sales"],
                }
              : i === 2
                ? {
                    kind: "membership",
                    membershipId: randomUUID(),
                    organizationId: org,
                    role: "viewer",
                    storeMode: "selected",
                    storeIds: [storeIds[0]],
                    moduleMode: "selected",
                    moduleIds: ["daily-sales"],
                  }
                : { kind: "disable" },
      })),
      groups: state.groups.map((g) => ({
        legacyFranchiseeId: g.legacyFranchiseeId,
        expectedName: g.name,
        sourceFactsHash: g.sourceFactsHash,
        classification:
          g.legacyFranchiseeId === groups[1] ? "business" : "corporate_scope",
        organizationId: g.legacyFranchiseeId === groups[1] ? org : null,
        organizationName:
          g.legacyFranchiseeId === groups[1] ? "Verified business" : null,
        approvals:
          g.legacyFranchiseeId === groups[1]
            ? [{ brandKey: "rusty_taco", moduleId: "daily-sales" }]
            : [],
      })),
      ownership: [
        {
          periodId: randomUUID(),
          storeId: storeIds[0],
          expected: {
            brandKey: "rusty_taco",
            storeKey: "001",
            ownerFranchiseeId: groups[1],
            ownershipRevision: 0,
          },
          organizationId: org,
          isCurrent: true,
          startDate: null,
          endDateExclusive: null,
          evidence:
            "Verified current ownership; acquisition date is explicitly unknown.",
        },
      ],
    });
    await work({ db, target, manifest, ids, storeIds, org });
  } finally {
    await db.end();
    await Promise.all(connectionEnds);
    await isolated.cleanup();
    assert.deepEqual(idleErrors, []);
  }
}

test(
  "dry run is read-only, reviewed apply preserves identity/credentials/cohort/revocations and unchanged rerun is a no-op",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids, storeIds, org }) => {
      const before = await inspectBackfill(db, target);
      const draft = await previewBackfill(db, manifest, target);
      assert.deepEqual(await inspectBackfill(db, target), before);
      assert.ok(!JSON.stringify(draft).includes("synthetic-credential"));
      assert.ok(!JSON.stringify(draft).includes("synthetic-encrypted-refresh"));
      assert.ok(!JSON.stringify(draft).includes("synthetic-native-subject"));
      await assert.rejects(
        applyBackfill(db, manifest, target, "0".repeat(64)),
        code("REVIEW_HASH_STALE"),
      );
      assert.deepEqual(await inspectBackfill(db, target), before);
      const result = await applyBackfill(
        db,
        manifest,
        target,
        draft.reviewHash,
      );
      assert.equal(result.status, "applied");
      const after = await inspectBackfill(db, target);
      assert.deepEqual(
        after.accessState.brand_module_approvals,
        before.accessState.brand_module_approvals,
      );
      assert.deepEqual(
        after.accessState.brand_module_settings,
        before.accessState.brand_module_settings,
      );
      assert.deepEqual(
        after.accounts.map((a) => a.sourceFactsHash),
        before.accounts.map((a) => a.sourceFactsHash),
      );
      assert.equal(
        after.accounts.find((a) => a.userId === ids[3])?.isActive,
        false,
      );
      assert.ok(after.accounts.every((a) => a.authorizationVersion === 2));
      assert.equal(
        after.accessState.access_organizations.length,
        1,
        "corporate visibility group must not become an owner",
      );
      assert.deepEqual(
        after.accessState.store_ownership_periods.map((p) =>
          Number(p.store_id),
        ),
        [storeIds[0]],
      );
      assert.equal(
        after.accounts.find((a) => a.userId === ids[1])?.dbac,
        "read",
      );
      const loaded = (await new AccessRepository(db).load(ids[2]))!;
      const context = resolveAccessContext(loaded.snapshot, {
        kind: "organization",
        id: org,
      });
      assert.ok(context.ok);
      const scope = resolveStoreScope(
        context.value,
        { moduleId: "daily-sales", action: "read", brandKey: "rusty_taco" },
        loaded.stores,
      );
      assert.ok(scope.ok);
      assert.deepEqual(scope.value.windows, [
        { storeId: storeIds[0], startDate: null, endDateExclusive: null },
      ]);
      assert.equal(
        (await applyBackfill(db, manifest, target, draft.reviewHash)).status,
        "already_applied",
      );
      assert.deepEqual(await inspectBackfill(db, target), after);
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM access_audit_events WHERE action='access.backfill.applied'",
            )
          ).rows[0].count,
        ),
        1,
      );
      await db.query(
        "UPDATE staff_access_profiles SET is_active=false WHERE user_id=$1",
        [ids[1]],
      );
      await assert.rejects(
        applyBackfill(db, manifest, target, draft.reviewHash),
        code("APPLIED_BACKFILL_CHANGED_OR_REVOKED"),
      );
      assert.equal(
        (
          await db.query(
            "SELECT is_active FROM staff_access_profiles WHERE user_id=$1",
            [ids[1]],
          )
        ).rows[0].is_active,
        false,
      );
    }),
);

test(
  "an active account committed while apply waits for the management lock is detected before any writes",
  options,
  async () =>
    fixture(async ({ db, target, manifest }) => {
      const draft = await previewBackfill(db, manifest, target);
      const blocker = await db.connect();
      let pending: Promise<unknown> | undefined;
      try {
        await blocker.query("BEGIN");
        await blocker.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('access-v2-management',0))",
        );
        pending = applyBackfill(db, manifest, target, draft.reviewHash).then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
        let waiting = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          waiting = (
            await blocker.query(
              "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS waiting",
            )
          ).rows[0].waiting;
          if (waiting) break;
          await pause(10);
        }
        assert.equal(
          waiting,
          true,
          "apply must be waiting before the new account commits",
        );
        await db.query(
          "INSERT INTO users(email,password_hash,role) VALUES('created-during-lock@example.invalid','synthetic','viewer')",
        );
        await blocker.query("COMMIT");
        const outcome = (await pending) as {
          error?: unknown;
          result?: unknown;
        };
        assert.ok(code("UNMAPPED_ACTIVE_ACCOUNT")(outcome.error));
        assert.equal(
          (await db.query("SELECT count(*) FROM authorization_rollout_state"))
            .rows[0].count,
          "0",
        );
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
      }
    }),
);

test(
  "initial translation preserves selected reports when brand switches are off or absent",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids, storeIds }) => {
      await db.query(
        "UPDATE brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco' AND module_id='daily-sales'",
      );
      const group = manifest.groups.find(
        (g) => g.classification === "business",
      )!;
      const member = manifest.accounts.find((a) => a.userId === ids[2])!.target;
      assert.ok(member.kind === "membership");
      const selected = ["daily-sales", "hourly-sales", "weekly-sales"] as const;
      group.approvals = selected.map((moduleId) => ({
        brandKey: "rusty_taco",
        moduleId,
      }));
      member.moduleIds = [...selected];
      const before = await inspectBackfill(db, target);
      const review = await previewBackfill(db, manifest, target);
      await applyBackfill(db, manifest, target, review.reviewHash);
      const after = await inspectBackfill(db, target);
      for (const table of [
        "brand_module_settings",
        "brand_module_approvals",
        "organization_module_approvals",
      ])
        assert.deepEqual(after.accessState[table], before.accessState[table]);
      const loaded = (await new AccessRepository(db).load(ids[2]))!;
      const context = resolveAccessContext(loaded.snapshot, {
        kind: "account",
      });
      assert.ok(context.ok);
      assert.deepEqual(loaded.snapshot.memberships[0].selectedStoreIds, [
        storeIds[0],
      ]);
      assert.deepEqual(
        [...loaded.snapshot.memberships[0].selectedModuleIds].sort(),
        [...selected],
      );
      assert.deepEqual(
        buildAccessView(loaded, context.value, { kind: "account" })
          .effectiveModulesByBrand,
        {},
      );
      for (const moduleId of selected)
        assert.equal(
          resolveStoreScope(
            context.value,
            { moduleId, action: "read", brandKey: "rusty_taco" },
            loaded.stores,
          ).ok,
          false,
        );
    }),
);

test(
  "explicitly disabling an active account preserves its historical credential and pending migration cohort",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids }) => {
      await db.query("UPDATE users SET is_active=true WHERE id=$1", [ids[3]]);
      await db.query(
        "INSERT INTO cognito_migration_accounts(user_id,issuer,email,password_hash_fingerprint) SELECT id,$2,email,encode(sha256(convert_to(password_hash,'UTF8')),'hex') FROM users WHERE id=$1",
        [ids[3], target.cognitoIssuer],
      );
      const state = await inspectBackfill(db, target);
      const reviewed = {
        ...manifest,
        accounts: manifest.accounts.map((a) => ({
          ...a,
          expected: expected(
            state.accounts.find((s) => s.userId === a.userId)!,
          ),
        })),
      };
      const draft = await previewBackfill(db, reviewed, target);
      await applyBackfill(db, reviewed, target, draft.reviewHash);
      const after = await inspectBackfill(db, target);
      assert.equal(
        after.accounts.find((a) => a.userId === ids[3])!.isActive,
        false,
      );
      assert.deepEqual(
        after.accounts.map((a) => a.sourceFactsHash),
        state.accounts.map((a) => a.sourceFactsHash),
      );
      assert.equal(
        (
          await db.query(
            "SELECT native_completed_at FROM cognito_migration_accounts WHERE user_id=$1",
            [ids[3]],
          )
        ).rows[0].native_completed_at,
        null,
      );
    }),
);

test(
  "normal session creation, refresh and logout do not stale a review and every session is preserved",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids }) => {
      const draft = await previewBackfill(db, manifest, target);
      const state = await inspectBackfill(db, target);
      const sessionId = randomUUID();
      await db.query(
        "INSERT INTO auth_sessions(id,token_hash,user_id,identity_id,refresh_token_enc,access_expires_at,expires_at) SELECT $1,$2,user_id,id,'synthetic-new-login',now()+interval '15 minutes',now()+interval '1 day' FROM user_auth_identities WHERE user_id=$3",
        [sessionId, "b".repeat(64), ids[1]],
      );
      await db.query(
        "UPDATE auth_sessions SET refresh_generation=refresh_generation+1,refresh_token_enc='synthetic-rotated-refresh',access_expires_at=now()+interval '30 minutes' WHERE id=$1",
        [sessionId],
      );
      await db.query("UPDATE auth_sessions SET revoked_at=now() WHERE id=$1", [
        sessionId,
      ]);
      const sessions = (
        await db.query(
          "SELECT to_jsonb(s) AS data FROM auth_sessions s ORDER BY id",
        )
      ).rows;
      assert.deepEqual(await inspectBackfill(db, target), state);
      assert.equal(
        (await previewBackfill(db, manifest, target)).reviewHash,
        draft.reviewHash,
      );
      assert.equal(
        (await applyBackfill(db, manifest, target, draft.reviewHash)).status,
        "applied",
      );
      assert.deepEqual(
        (
          await db.query(
            "SELECT to_jsonb(s) AS data FROM auth_sessions s ORDER BY id",
          )
        ).rows,
        sessions,
      );
      assert.ok(sessions.every((r) => r.data.revoked_at !== null));
    }),
);

test(
  "session changes during the locked apply roll back rather than restore revoked sessions",
  options,
  async () =>
    fixture(async ({ db, target, manifest }) => {
      const draft = await previewBackfill(db, manifest, target);
      const before = await inspectBackfill(db, target);
      const sessions = (
        await db.query(
          "SELECT to_jsonb(s) AS data FROM auth_sessions s ORDER BY id",
        )
      ).rows;
      await db.query(
        "CREATE FUNCTION corrupt_rehearsal_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE auth_sessions SET revoked_at=NULL; RETURN NEW; END $$; CREATE TRIGGER corrupt_rehearsal_session BEFORE INSERT ON authorization_rollout_state FOR EACH ROW EXECUTE FUNCTION corrupt_rehearsal_session()",
      );
      await assert.rejects(
        applyBackfill(db, manifest, target, draft.reviewHash),
        code("PROTECTED_ACCOUNT_STATE_CHANGED"),
      );
      assert.deepEqual(await inspectBackfill(db, target), before);
      assert.deepEqual(
        (
          await db.query(
            "SELECT to_jsonb(s) AS data FROM auth_sessions s ORDER BY id",
          )
        ).rows,
        sessions,
      );
    }),
);

test(
  "inactive legacy businesses cannot become active organizations while inactive visibility containers remain metadata",
  options,
  async () =>
    fixture(async ({ db, target, manifest }) => {
      const business = manifest.groups.find(
        (g) => g.classification === "business",
      )!;
      const corporate = manifest.groups.find(
        (g) => g.classification === "corporate_scope",
      )!;
      await db.query("UPDATE franchisees SET is_active=false WHERE id=$1", [
        business.legacyFranchiseeId,
      ]);
      let state = await inspectBackfill(db, target);
      const reviewed = {
        ...manifest,
        groups: manifest.groups.map((g) => ({
          ...g,
          sourceFactsHash: state.groups.find(
            (s) => s.legacyFranchiseeId === g.legacyFranchiseeId,
          )!.sourceFactsHash,
        })),
      };
      await assert.rejects(
        previewBackfill(db, reviewed, target),
        code("INACTIVE_BUSINESS_SOURCE"),
      );
      await db.query("UPDATE franchisees SET is_active=true WHERE id=$1", [
        business.legacyFranchiseeId,
      ]);
      await db.query("UPDATE franchisees SET is_active=false WHERE id=$1", [
        corporate.legacyFranchiseeId,
      ]);
      state = await inspectBackfill(db, target);
      reviewed.groups = reviewed.groups.map((g) => ({
        ...g,
        sourceFactsHash: state.groups.find(
          (s) => s.legacyFranchiseeId === g.legacyFranchiseeId,
        )!.sourceFactsHash,
      }));
      const draft = await previewBackfill(db, reviewed, target);
      await applyBackfill(db, reviewed, target, draft.reviewHash);
      const after = await inspectBackfill(db, target);
      assert.equal(after.accessState.access_organizations.length, 1);
      assert.equal(
        Number(after.accessState.access_organizations[0].legacy_franchisee_id),
        business.legacyFranchiseeId,
      );
      assert.equal(
        after.groups.find(
          (g) => g.legacyFranchiseeId === corporate.legacyFranchiseeId,
        )!.isActive,
        false,
      );
    }),
);

test(
  "deferring active and inactive groups preserves their source stores and creates no authority",
  options,
  async () =>
    fixture(async ({ db, target, manifest, storeIds }) => {
      const groups = (
        await db.query(
          "INSERT INTO franchisees(name,is_active) VALUES('Unassigned',true),('Historical owner unconfirmed',false) RETURNING id",
        )
      ).rows.map((r) => Number(r.id));
      const stores = (
        await db.query(
          "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id,is_active) VALUES('010','dunn_brothers','Unassigned store',$1,true),('011','dunn_brothers','Historical store',$2,false) RETURNING id",
          groups,
        )
      ).rows.map((r) => Number(r.id));
      await db.query(
        "INSERT INTO franchisee_store_access(franchisee_id,store_id) VALUES($1,$2)",
        [groups[0], stores[0]],
      );
      const withDeferredGroups = async () => {
        const source = await inspectBackfill(db, target);
        return {
          ...manifest,
          groups: [
            ...manifest.groups,
            ...source.groups
              .filter((g) => groups.includes(g.legacyFranchiseeId))
              .map((g) => ({
                legacyFranchiseeId: g.legacyFranchiseeId,
                expectedName: g.name,
                sourceFactsHash: g.sourceFactsHash,
                classification: "deferred" as const,
                organizationId: null,
                organizationName: null,
                approvals: [],
              })),
          ],
        };
      };
      const plan = await withDeferredGroups();
      await assert.rejects(
        previewBackfill(
          db,
          {
            ...plan,
            ownership: [
              ...plan.ownership,
              {
                ...plan.ownership[0],
                periodId: randomUUID(),
                storeId: stores[0],
                expected: {
                  brandKey: "dunn_brothers",
                  storeKey: "010",
                  ownerFranchiseeId: groups[0],
                  ownershipRevision: 0,
                },
              },
            ],
          },
          target,
        ),
        code("DEFERRED_GROUP_OWNERSHIP_CHANGE_FORBIDDEN"),
      );
      const {
        rows: [user],
      } = await db.query(
        "INSERT INTO users(email,password_hash,role,is_active,franchisee_id) VALUES('deferred@example.invalid','synthetic','viewer',false,$1) RETURNING id",
        [groups[1]],
      );
      await assert.rejects(
        previewBackfill(db, plan, target),
        code("DEFERRED_GROUP_HAS_ACCESS"),
      );
      await db.query("DELETE FROM users WHERE id=$1", [user.id]);
      const {
        rows: [org],
      } = await db.query(
        "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Existing organization',$1) RETURNING id",
        [groups[1]],
      );
      await assert.rejects(
        previewBackfill(db, plan, target),
        code("DEFERRED_GROUP_HAS_ACCESS"),
      );
      await db.query("DELETE FROM access_organizations WHERE id=$1", [org.id]);
      await db.query(
        "INSERT INTO franchisee_store_access(franchisee_id,store_id,expires_at) VALUES($1,$2,'2000-01-01')",
        [groups[0], storeIds[0]],
      );
      await assert.rejects(
        previewBackfill(db, plan, target),
        code("GROUP_SOURCE_FACTS_CHANGED"),
      );
      await assert.rejects(
        previewBackfill(db, await withDeferredGroups(), target),
        code("DEFERRED_GROUP_HAS_ACCESS"),
      );
      await db.query(
        "DELETE FROM franchisee_store_access WHERE franchisee_id=$1 AND store_id=$2",
        [groups[0], storeIds[0]],
      );
      const review = await previewBackfill(db, plan, target);
      assert.deepEqual(
        review.after.organizations.map((g) => g.legacyFranchiseeId),
        manifest.groups
          .filter((g) => g.classification === "business")
          .map((g) => g.legacyFranchiseeId),
      );
      await applyBackfill(db, plan, target, review.reviewHash);
      const after = await inspectBackfill(db, target);
      assert.deepEqual(after.groups, review.before.groups);
      assert.deepEqual(
        after.stores.filter((s) => stores.includes(s.storeId)),
        review.before.stores.filter((s) => stores.includes(s.storeId)),
      );
      assert.equal(after.accessState.access_organizations.length, 1);
      assert.equal(after.accessState.organization_memberships.length, 1);
      assert.equal(
        after.accessState.store_ownership_periods.some((p) =>
          stores.includes(Number(p.store_id)),
        ),
        false,
      );
    }),
);

test(
  "credential, native subject, active-state and DBAC changes still invalidate the reviewed mapping",
  options,
  async () => {
    for (const mutation of [
      "UPDATE users SET password_hash='synthetic-changed' WHERE id=$1",
      "UPDATE user_auth_identities SET subject='changed-native-subject' WHERE user_id=$1",
      "UPDATE users SET is_active=false WHERE id=$1",
      "UPDATE dbac_access_grants SET access_level='manage' WHERE user_id=$1",
    ])
      await fixture(async ({ db, target, manifest, ids }) => {
        const draft = await previewBackfill(db, manifest, target);
        await db.query(mutation, [ids[1]]);
        await assert.rejects(
          applyBackfill(db, manifest, target, draft.reviewHash),
          code("ACCOUNT_SOURCE_FACTS_CHANGED"),
        );
        assert.equal(
          (await db.query("SELECT count(*) FROM authorization_rollout_state"))
            .rows[0].count,
          "0",
        );
      });
  },
);

test(
  "unknown active accounts, stale source facts, email drift, unclassified visibility and absent ownership all stop before writes",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids }) => {
      const draft = await previewBackfill(db, manifest, target);
      await db.query(
        "INSERT INTO users(email,password_hash,role) VALUES('unmapped@example.invalid','synthetic','viewer')",
      );
      await assert.rejects(
        previewBackfill(db, manifest, target),
        code("UNMAPPED_ACTIVE_ACCOUNT"),
      );
      await db.query(
        "UPDATE users SET is_active=false WHERE email='unmapped@example.invalid'",
      );
      await assert.rejects(
        applyBackfill(db, manifest, target, draft.reviewHash),
        code("REVIEW_HASH_STALE"),
      );
      await assert.rejects(
        previewBackfill(
          db,
          {
            ...manifest,
            groups: manifest.groups.filter(
              (g) => g.classification !== "corporate_scope",
            ),
          },
          target,
        ),
        code("UNCLASSIFIED_LEGACY_GROUP"),
      );
      await assert.rejects(
        previewBackfill(db, { ...manifest, ownership: [] }, target),
        code("MEMBERSHIP_OWNERSHIP_EVIDENCE_REQUIRED"),
      );
      await db.query(
        "UPDATE users SET email='renamed@example.invalid' WHERE id=$1",
        [ids[1]],
      );
      await assert.rejects(
        previewBackfill(db, manifest, target),
        code("ACCOUNT_SOURCE_FACTS_CHANGED"),
      );
      assert.equal(
        Number(
          (await db.query("SELECT count(*) FROM authorization_rollout_state"))
            .rows[0].count,
        ),
        0,
      );
    }),
);

test(
  "a staged failure rolls back every grant, sentinel and ledger record; concurrent review applies at most once",
  options,
  async () =>
    fixture(async ({ db, target, manifest }) => {
      const draft = await previewBackfill(db, manifest, target);
      const before = await inspectBackfill(db, target);
      await db.query(
        "CREATE FUNCTION reject_rehearsal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic late failure'; END $$; CREATE TRIGGER reject_rehearsal_audit BEFORE INSERT ON access_audit_events FOR EACH ROW EXECUTE FUNCTION reject_rehearsal_audit()",
      );
      await assert.rejects(
        applyBackfill(db, manifest, target, draft.reviewHash),
        /synthetic late failure/,
      );
      assert.deepEqual(await inspectBackfill(db, target), before);
      await db.query(
        "DROP TRIGGER reject_rehearsal_audit ON access_audit_events",
      );
      const outcomes = await Promise.allSettled([
        applyBackfill(db, manifest, target, draft.reviewHash),
        applyBackfill(db, manifest, target, draft.reviewHash),
      ]);
      assert.ok(
        outcomes.some(
          (r) => r.status === "fulfilled" && r.value.status === "applied",
        ),
      );
      assert.equal(
        Number(
          (
            await db.query(
              "SELECT count(*) FROM access_audit_events WHERE action='access.backfill.applied'",
            )
          ).rows[0].count,
        ),
        1,
      );
      assert.equal(
        (await applyBackfill(db, manifest, target, draft.reviewHash)).status,
        "already_applied",
      );
    }),
);

test(
  "blocked rollback preserves grants and sentinel and cannot reopen the legacy path",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids }) => {
      const draft = await previewBackfill(db, manifest, target);
      await applyBackfill(db, manifest, target, draft.reviewHash);
      const state = await inspectBackfill(db, target);
      const rollback = {
        ...manifest,
        mode: "block",
        groups: [],
        ownership: [],
        reason: "Synthetic pilot rollback: block, never return to legacy",
        accounts: [
          {
            userId: ids[2],
            expected: expected(
              state.accounts.find((a) => a.userId === ids[2])!,
            ),
            target: { kind: "block" },
          },
        ],
      };
      const review = await previewBackfill(db, rollback, target);
      await applyBackfill(db, rollback, target, review.reviewHash);
      const after = await inspectBackfill(db, target);
      assert.equal(
        after.accessState.authorization_rollout_state.find(
          (r) => Number(r.user_id) === ids[2],
        )?.state,
        "blocked",
      );
      assert.equal(
        after.accounts.find((a) => a.userId === ids[2])?.authorizationVersion,
        2,
      );
      assert.deepEqual(
        after.accessState.organization_memberships,
        state.accessState.organization_memberships,
      );
      assert.deepEqual(
        after.accounts.map((a) => a.sourceFactsHash),
        state.accounts.map((a) => a.sourceFactsHash),
      );
      await assert.rejects(
        db.query("UPDATE users SET authorization_version=1 WHERE id=$1", [
          ids[2],
        ]),
        /cannot be downgraded/,
      );
      await assert.rejects(
        applyBackfill(db, manifest, target, draft.reviewHash),
        code("APPLIED_BACKFILL_CHANGED_OR_REVOKED"),
      );
    }),
);

test(
  "existing revocations, unsupported catalog grants and pool/host mismatch never get translated optimistically",
  options,
  async () =>
    fixture(async ({ db, target, manifest, ids }) => {
      await assert.rejects(
        inspectBackfill(db, { ...target, host: "wrong.example.invalid" }),
        code("DATABASE_TARGET_MISMATCH"),
      );
      await assert.rejects(
        previewBackfill(
          db,
          {
            ...manifest,
            target: {
              ...target,
              cognitoPoolId: "us-west-2_Other",
              cognitoIssuer:
                "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_Other",
            },
          },
          target,
        ),
        code("REVIEW_TARGET_MISMATCH"),
      );
      await db.query(
        "CREATE SCHEMA recipe_catalog; CREATE TABLE recipe_catalog.access_grants(user_id bigint,brand_key text)",
      );
      await db.query(
        "INSERT INTO recipe_catalog.access_grants VALUES($1,'mooyah')",
        [ids[1]],
      );
      await assert.rejects(
        previewBackfill(db, manifest, target),
        code("UNTRANSLATED_LEGACY_RECIPE_GRANTS"),
      );
      await db.query("DELETE FROM recipe_catalog.access_grants");
      await db.query(
        "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode,is_active) VALUES($1,'corporate_viewer','all',false)",
        [ids[1]],
      );
      await assert.rejects(
        previewBackfill(db, manifest, target),
        code("EXISTING_AUTHORITY_OR_REVOCATION"),
      );
    }),
);

type BackfillFixture = Parameters<Parameters<typeof fixture>[0]>[0];
async function mixedIncrementalFixture(
  f: BackfillFixture,
  reuseBridge = false,
) {
  const { db, target, manifest, ids, org } = f;
  await db.query(
    "INSERT INTO platform_admin_assignments(user_id,is_active) VALUES($1,true)",
    [ids[0]],
  );
  await db.query(
    "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
    [ids[0]],
  );
  const franchisee = Number(
    (
      await db.query(
        "INSERT INTO franchisees(name) VALUES('Existing Dunn franchisee') RETURNING id",
      )
    ).rows[0].id,
  );
  const existingOrganization = (
    await db.query(
      "INSERT INTO access_organizations(name,legacy_franchisee_id) VALUES('Existing Dunn franchisee',$1) RETURNING id",
      [franchisee],
    )
  ).rows[0].id;
  const existingStore = Number(
    (
      await db.query(
        "INSERT INTO stores(store_key,brand_key,display_name,owner_franchisee_id) VALUES('D2','dunn_brothers','Existing Dunn store',$1) RETURNING id",
        [franchisee],
      )
    ).rows[0].id,
  );
  const existingUsers: number[] = [];
  for (const role of ["owner", "viewer"]) {
    const id = Number(
      (
        await db.query(
          "INSERT INTO users(email,password_hash,role,franchisee_id) VALUES($1,'existing-private-password','viewer',$2) RETURNING id",
          [`${role}@existing.invalid`, franchisee],
        )
      ).rows[0].id,
    );
    existingUsers.push(id);
    await db.query(
      "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
      [id],
    );
    await db.query(
      "INSERT INTO organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,$3,'all_eligible','all_approved')",
      [id, existingOrganization, role],
    );
  }
  await db.query(
    "INSERT INTO brand_module_approvals(brand_key,module_id,enabled) SELECT 'dunn_brothers',module,true FROM unnest(ARRAY['daily-sales','weekly-sales','hourly-sales','dunn-hot-cold-analysis']) module",
  );
  await db.query(
    "UPDATE brand_module_approvals SET enabled=false WHERE brand_key='rusty_taco'",
  );
  const invitation = (
    await db.query(
      `INSERT INTO access_invitations(organization_id,email,token_hash,issuer_user_id,issuer_context_kind,issuer_revision,target_role,store_mode,module_mode,expires_at)
    VALUES($1,'pending@example.invalid',$2,$3,'platform',1,'viewer','all_eligible','all_approved',now()+interval '1 day') RETURNING id`,
      [existingOrganization, "f".repeat(64), ids[0]],
    )
  ).rows[0].id;
  await db.query(
    `INSERT INTO access_onboarding_transactions(invitation_id,browser_binding_hash,issuer,client_id,purpose,provider,email,expires_at)
    VALUES($1,$2,$3,'synthetic-client','google_login','google','pending@example.invalid',now()+interval '1 hour')`,
    [invitation, "e".repeat(64), target.cognitoIssuer],
  );
  if (reuseBridge) {
    const group = manifest.groups.find((g) => g.organizationId === org)!;
    await db.query(
      "INSERT INTO access_organizations(id,name,legacy_franchisee_id) VALUES($1,$2,$3)",
      [org, group.organizationName, group.legacyFranchiseeId],
    );
  }
  const before = await inspectBackfill(db, target);
  const incremental = parseBackfillManifest({
    ...manifest,
    mode: "incremental",
    ownership: [],
    accounts: manifest.accounts
      .filter((a) => a.userId !== ids[0])
      .map((a) => ({
        ...a,
        expected: expected(before.accounts.find((b) => b.userId === a.userId)!),
      })),
  });
  const pending = async () => ({
    invitations: (
      await db.query("SELECT * FROM access_invitations ORDER BY id")
    ).rows,
    onboarding: (
      await db.query("SELECT * FROM access_onboarding_transactions ORDER BY id")
    ).rows,
  });
  return {
    incremental,
    before,
    existingUsers,
    existingOrganization,
    existingStore,
    pending,
  };
}

test(
  "incremental mixed-cohort translation preserves existing V2 access/invitations and dormant brand selections",
  options,
  async () =>
    fixture(async (f) => {
      const { db, target, ids, storeIds, org } = f;
      const mixed = await mixedIncrementalFixture(f);
      const pendingBefore = await mixed.pending();
      const draft = await previewBackfill(db, mixed.incremental, target);
      assert.deepEqual(await inspectBackfill(db, target), mixed.before);
      assert.ok(draft.changes.some((c) => c.includes("remain unavailable")));
      assert.equal(
        (await applyBackfill(db, mixed.incremental, target, draft.reviewHash))
          .status,
        "applied",
      );
      const after = await inspectBackfill(db, target);
      assert.ok(after.accounts.every((a) => a.authorizationVersion === 2));
      const preservedIds = [ids[0], ...mixed.existingUsers];
      assert.deepEqual(
        after.accounts.filter((a) => preservedIds.includes(a.userId)),
        mixed.before.accounts.filter((a) => preservedIds.includes(a.userId)),
      );
      assert.deepEqual(await mixed.pending(), pendingBefore);
      for (const table of [
        "brand_module_settings",
        "brand_module_approvals",
        "store_ownership_periods",
        "store_access_revisions",
        "organization_module_approvals",
      ])
        assert.deepEqual(
          after.accessState[table],
          mixed.before.accessState[table],
        );
      assert.deepEqual(after.stores, mixed.before.stores);
      assert.equal(
        after.accounts.find((a) => a.userId === ids[3])?.isActive,
        false,
      );
      assert.equal(
        after.accounts.find((a) => a.userId === ids[1])?.dbac,
        "read",
      );
      const existing = await new AccessRepository(db).load(
        mixed.existingUsers[0],
      );
      assert.ok(existing);
      const existingContext = resolveAccessContext(existing.snapshot, {
        kind: "account",
      });
      assert.ok(existingContext.ok);
      assert.deepEqual(
        buildAccessView(existing, existingContext.value, { kind: "account" })
          .effectiveModulesByBrand,
        {
          dunn_brothers: [
            "daily-sales",
            "weekly-sales",
            "hourly-sales",
            "dunn-hot-cold-analysis",
          ],
        },
      );
      const migrated = await new AccessRepository(db).load(ids[2]);
      assert.ok(migrated);
      const context = resolveAccessContext(migrated.snapshot, {
        kind: "account",
      });
      assert.ok(context.ok);
      assert.deepEqual(
        buildAccessView(migrated, context.value, { kind: "account" })
          .effectiveModulesByBrand,
        {},
      );
      assert.deepEqual(migrated.snapshot.memberships[0].selectedStoreIds, [
        storeIds[0],
      ]);
      assert.deepEqual(migrated.snapshot.memberships[0].selectedModuleIds, [
        "daily-sales",
      ]);
      assert.equal(
        (await applyBackfill(db, mixed.incremental, target, draft.reviewHash))
          .status,
        "already_applied",
      );
      // Enabling the brand later exposes only the previously reviewed store/module.
      await db.query(
        "UPDATE brand_module_approvals SET enabled=true WHERE brand_key='rusty_taco'",
      );
      const enabled = (await new AccessRepository(db).load(ids[2]))!;
      const enabledContext = resolveAccessContext(enabled.snapshot, {
        kind: "organization",
        id: org,
      });
      assert.ok(enabledContext.ok);
      const scope = resolveStoreScope(
        enabledContext.value,
        { moduleId: "daily-sales", action: "read", brandKey: "rusty_taco" },
        enabled.stores,
      );
      assert.ok(scope.ok);
      assert.deepEqual(scope.value.windows, [
        { storeId: storeIds[0], startDate: null, endDateExclusive: null },
      ]);
      assert.equal(
        resolveStoreScope(
          enabledContext.value,
          { moduleId: "weekly-sales", action: "read", brandKey: "rusty_taco" },
          enabled.stores,
        ).ok,
        false,
      );
      await assert.rejects(
        applyBackfill(db, mixed.incremental, target, draft.reviewHash),
        code("APPLIED_BACKFILL_CHANGED_OR_REVOKED"),
      );
    }),
);

test(
  "incremental translation can reuse an active exact franchisee bridge without changing its revision",
  options,
  async () =>
    fixture(async (f) => {
      const mixed = await mixedIncrementalFixture(f, true);
      const bridgeBefore = mixed.before.accessState.access_organizations.find(
        (o) => o.id === f.org,
      );
      const draft = await previewBackfill(f.db, mixed.incremental, f.target);
      await applyBackfill(f.db, mixed.incremental, f.target, draft.reviewHash);
      const after = await inspectBackfill(f.db, f.target);
      assert.deepEqual(
        after.accessState.access_organizations.find((o) => o.id === f.org),
        bridgeBefore,
      );
      assert.deepEqual(after.accessState.organization_module_approvals, []);
    }),
);

test(
  "incremental coverage rejects omitted legacy users, V2 remapping and visibility-only store claims",
  options,
  async () =>
    fixture(async (f) => {
      const mixed = await mixedIncrementalFixture(f);
      const { incremental, before } = mixed;
      await assert.rejects(
        previewBackfill(
          f.db,
          {
            ...incremental,
            accounts: incremental.accounts.filter((a) => a.userId !== f.ids[2]),
          },
          f.target,
        ),
        code("UNMAPPED_ACTIVE_ACCOUNT"),
      );
      await assert.rejects(
        previewBackfill(
          f.db,
          {
            ...incremental,
            accounts: [
              ...incremental.accounts,
              {
                userId: f.ids[0],
                expected: expected(
                  before.accounts.find((a) => a.userId === f.ids[0])!,
                ),
                target: { kind: "platform" },
              },
            ],
          },
          f.target,
        ),
        code("EXISTING_V2_ACCOUNT_CONFLICT"),
      );
      const outside = structuredClone(incremental);
      const member = outside.accounts.find(
        (a) => a.target.kind === "membership",
      )!;
      if (member.target.kind !== "membership") assert.fail();
      member.target.storeIds = [f.storeIds[1]];
      await assert.rejects(
        previewBackfill(f.db, outside, f.target),
        code("MEMBERSHIP_OWNERSHIP_EVIDENCE_REQUIRED"),
      );
      await f.db.query(
        "INSERT INTO users(email,password_hash,role) VALUES('unknown@example.invalid','synthetic','viewer')",
      );
      await assert.rejects(
        previewBackfill(f.db, incremental, f.target),
        code("UNMAPPED_ACTIVE_ACCOUNT"),
      );
    }),
);

test(
  "incremental translation preserves revocations and rejects inactive or mismatched franchisee bridges",
  options,
  async () =>
    fixture(async (f) => {
      const mixed = await mixedIncrementalFixture(f, true);
      await f.db.query(
        "UPDATE access_organizations SET is_active=false WHERE id=$1",
        [f.org],
      );
      await assert.rejects(
        previewBackfill(f.db, mixed.incremental, f.target),
        code("EXISTING_ORGANIZATION_CONFLICT"),
      );
      await f.db.query(
        "UPDATE access_organizations SET is_active=true WHERE id=$1",
        [f.org],
      );
      const mismatch = structuredClone(mixed.incremental);
      mismatch.groups.find((g) => g.organizationId === f.org)!.organizationId =
        randomUUID();
      await assert.rejects(
        previewBackfill(f.db, mismatch, f.target),
        code("EXISTING_ORGANIZATION_CONFLICT"),
      );
      await f.db.query(
        "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode,is_active) VALUES($1,'corporate_viewer','all',false)",
        [f.ids[1]],
      );
      await assert.rejects(
        previewBackfill(f.db, mixed.incremental, f.target),
        code("EXISTING_AUTHORITY_OR_REVOCATION"),
      );
    }),
);

test(
  "incremental apply rejects stale brand settings and rolls back unexpected existing-account mutation",
  options,
  async () =>
    fixture(async (f) => {
      const mixed = await mixedIncrementalFixture(f);
      const stale = await previewBackfill(f.db, mixed.incremental, f.target);
      await f.db.query(
        "UPDATE brand_module_approvals SET enabled=false WHERE brand_key='dunn_brothers' AND module_id='hourly-sales'",
      );
      await assert.rejects(
        applyBackfill(f.db, mixed.incremental, f.target, stale.reviewHash),
        code("REVIEW_HASH_STALE"),
      );
      const draft = await previewBackfill(f.db, mixed.incremental, f.target);
      const before = await inspectBackfill(f.db, f.target);
      await f.db.query(
        `CREATE FUNCTION corrupt_incremental_other_account() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE platform_admin_assignments SET is_active=false WHERE user_id=${f.ids[0]}; RETURN NEW; END $$; CREATE TRIGGER corrupt_incremental_other_account AFTER INSERT ON authorization_rollout_state FOR EACH ROW EXECUTE FUNCTION corrupt_incremental_other_account()`,
      );
      await assert.rejects(
        applyBackfill(f.db, mixed.incremental, f.target, draft.reviewHash),
        code("UNRELATED_AUTHORIZATION_STATE_CHANGED"),
      );
      assert.deepEqual(await inspectBackfill(f.db, f.target), before);
    }),
);

test(
  "incremental apply rolls back an unexpected pending invitation change",
  options,
  async () =>
    fixture(async (f) => {
      const mixed = await mixedIncrementalFixture(f);
      const draft = await previewBackfill(f.db, mixed.incremental, f.target);
      const before = await inspectBackfill(f.db, f.target),
        pending = await mixed.pending();
      await f.db.query(
        "CREATE FUNCTION corrupt_incremental_invitation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE access_invitations SET status='revoked' WHERE status='pending'; RETURN NEW; END $$; CREATE TRIGGER corrupt_incremental_invitation AFTER INSERT ON authorization_rollout_state FOR EACH ROW EXECUTE FUNCTION corrupt_incremental_invitation()",
      );
      await assert.rejects(
        applyBackfill(f.db, mixed.incremental, f.target, draft.reviewHash),
        code("PROTECTED_ACCOUNT_STATE_CHANGED"),
      );
      assert.deepEqual(await inspectBackfill(f.db, f.target), before);
      assert.deepEqual(await mixed.pending(), pending);
    }),
);
