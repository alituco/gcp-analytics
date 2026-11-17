import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcrypt";
import {
  CognitoAuthRepository,
  type IdentityRecord,
  type NewSession,
} from "../../repositories/cognitoAuth.repo";
import { AuthService } from "../auth/cognito/service";
import type { CognitoConfig } from "../auth/cognito/config";
import type { CognitoClient, VerifiedTokens } from "../auth/cognito/client";
import { AuthError } from "../auth/cognito/errors";
import { hashToken, randomToken } from "../auth/cognito/crypto";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";

requireAccessDatabaseWhenConfigured();
const options = { skip: !accessDatabaseConfigured };
// Execute the actual handler's parameterized query against PostgreSQL.
const admissionSource = readFileSync(
  path.resolve(
    __dirname,
    "../../../../infra/cognito-user-migration/src/admission.mjs",
  ),
  "utf8",
);
const admissionQuery = /export const GOOGLE_ADMISSION_QUERY = `([^`]+)`;/.exec(
  admissionSource,
)![1];
const config: CognitoConfig = {
  mode: "hybrid",
  region: "us-west-2",
  poolId: "us-west-2_SyntheticGoogle",
  issuer:
    "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_SyntheticGoogle",
  clientId: "synthetic-client",
  clientSecret: "synthetic-client-secret",
  domain: "https://synthetic.invalid",
  publicOrigin: "http://localhost:3040",
  callbackUrl: "http://localhost:3040/api/auth/cognito/callback",
  logoutUrl: "http://localhost:3040/",
  encryptionKey: Buffer.alloc(32, 4),
  encryptionKeyVersion: "v1",
};
const password = "Synthetic old password only";
const rejected = (error: unknown) =>
  error instanceof AuthError && error.code === "ACCOUNT_NOT_APPROVED";
const session = (identity: IdentityRecord, native = false): NewSession => ({
  id: randomUUID(),
  tokenHash: hashToken(randomToken()),
  userId: identity.user_id,
  identityId: identity.id,
  email: identity.email,
  refreshTokenEnc: "synthetic-only",
  accessExpiresAt: new Date(Date.now() + 60_000),
  expiresAt: new Date(Date.now() + 600_000),
  nativeAuthenticatedAt: native ? new Date() : null,
});
async function fixture(
  run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const isolated = await createIsolatedAccessTestDatabase("google_existing");
  const db = createAccessTestPool(isolated.databaseUrl);
  const ends: Promise<void>[] = [];
  const errors: Error[] = [];
  db.on("connect", (client) =>
    ends.push(new Promise<void>((resolve) => client.once("end", resolve))),
  );
  db.on("error", (error) => errors.push(error));
  try {
    await run(await setup(db));
  } finally {
    await db.end();
    await Promise.all(ends);
    await isolated.cleanup();
    assert.deepEqual(errors, []);
  }
}
async function setup(db: ReturnType<typeof createAccessTestPool>) {
  const email = "existing@gmail.com";
  const hash = await bcrypt.hash(password, 4);
  const userId = String(
    (
      await db.query(
        "INSERT INTO users(email,password_hash,role,auth_policy) VALUES($1,$2,'viewer','legacy') RETURNING id",
        [email, hash],
      )
    ).rows[0].id,
  );
  await db.query(
    "INSERT INTO authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
    [userId],
  );
  const profileId = (
    await db.query(
      "INSERT INTO staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,'corporate_viewer','selected') RETURNING id",
      [userId],
    )
  ).rows[0].id;
  await db.query("INSERT INTO staff_brand_selections VALUES($1,'rusty_taco')", [
    profileId,
  ]);
  await db.query(
    "INSERT INTO staff_module_grants VALUES($1,'daily-sales','read')",
    [profileId],
  );
  await db.query(
    "INSERT INTO dbac_access_grants(user_id,access_level) VALUES($1,'read')",
    [userId],
  );
  const repo = new CognitoAuthRepository(db);
  const login = async (
    loginEmail = email,
    subject = randomUUID(),
    authoritative = true,
  ) => {
    const tokens: VerifiedTokens = {
      email: loginEmail,
      subject,
      provider: "google",
      googleEmailAuthoritative: authoritative,
      authTime: new Date(),
      accessExpiresAt: new Date(Date.now() + 60_000),
      refreshToken: randomToken(),
    };
    const client: CognitoClient = {
      exchange: async () => tokens,
      refresh: async () => {
        throw new Error("Unexpected refresh");
      },
      revoke: async () => {},
    };
    const service = new AuthService(config, repo, client);
    const start = await service.startLogin({ provider: "Google" });
    return service.completeLogin({
      code: "synthetic-verified-provider-code",
      state: start.state,
      bindingToken: start.bindingToken,
    });
  };
  const unchanged = async () =>
    (
      await db.query(
        `SELECT
    (SELECT to_jsonb(u)-ARRAY['auth_policy','legacy_auth_valid_after','access_revision','updated_at'] FROM users u WHERE id=$1) AS account,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM staff_access_profiles p WHERE user_id=$1) AS profiles,
    (SELECT jsonb_agg(to_jsonb(g) ORDER BY module_id,action) FROM staff_module_grants g WHERE profile_id=$2) AS modules,
    (SELECT jsonb_agg(to_jsonb(b) ORDER BY brand_key) FROM staff_brand_selections b WHERE profile_id=$2) AS brands,
    (SELECT to_jsonb(d) FROM dbac_access_grants d WHERE user_id=$1) AS dbac,
    (SELECT to_jsonb(r) FROM authorization_rollout_state r WHERE user_id=$1) AS rollout`,
        [userId, profileId],
      )
    ).rows[0];
  return { db, repo, login, userId, email, hash, unchanged };
}

test(
  "ordinary verified Google login auto-enrolls a historical account and keeps its old password migratable on the same ID",
  options,
  () =>
    fixture(async (f) => {
      const before = await f.unchanged();
      assert.equal(
        (await f.db.query("SELECT count(*) FROM cognito_migration_accounts"))
          .rows[0].count,
        "0",
      );
      assert.equal(
        (await f.db.query(admissionQuery, [config.issuer, f.email])).rows[0]
          .eligible,
        true,
      );
      const result = await f.login();
      assert.equal(result.userId, Number(f.userId));
      assert.deepEqual(await f.unchanged(), before);
      const pending = (
        await f.db.query(
          "SELECT * FROM cognito_migration_accounts WHERE user_id=$1",
          [f.userId],
        )
      ).rows[0];
      assert.equal(pending.issuer, config.issuer);
      assert.equal(pending.email, f.email);
      assert.equal(pending.native_completed_at, null);
      assert.equal(pending.password_hash_fingerprint, hashToken(f.hash));
      const credential = (
        await f.db.query(
          "SELECT password_hash FROM cognito_migration_credentials WHERE migration_id=$1",
          [pending.migration_id],
        )
      ).rows[0];
      assert.equal(
        await bcrypt.compare(password, credential.password_hash),
        true,
      );
      const tx = randomToken(),
        binding = randomToken();
      await f.repo.saveNativeTransaction({
        transaction_hash: hashToken(tx),
        browser_binding_hash: hashToken(binding),
        challenge: "EMAIL_OTP",
        challenge_payload_enc: "synthetic-only",
        delivery_destination: null,
        purpose: "login",
        bound_user_id: null,
        bound_session_id: null,
        remember_me: false,
        return_to: "/app",
        created_at: new Date(),
        expires_at: new Date(Date.now() + 60_000),
        attempts: 0,
        consumed_at: null,
      });
      await f.repo.withLockedNativeTransaction(
        hashToken(tx),
        hashToken(binding),
        async (_record, writer) => {
          const identity = await writer.resolveNativeMigrationIdentity({
            issuer: config.issuer,
            subject: randomUUID(),
            email: f.email,
            migrationId: pending.migration_id,
          });
          assert.equal(identity.user_id, f.userId);
          await writer.finish(session(identity, true));
        },
      );
      assert.deepEqual(await f.unchanged(), before);
      assert.equal(
        (await f.db.query("SELECT count(*) FROM users")).rows[0].count,
        "1",
      );
      assert.equal(
        (
          await f.db.query(
            "SELECT count(*) FROM user_auth_identities WHERE user_id=$1",
            [f.userId],
          )
        ).rows[0].count,
        "2",
      );
      assert.ok(
        (
          await f.db.query(
            "SELECT native_completed_at FROM cognito_migration_accounts WHERE user_id=$1",
            [f.userId],
          )
        ).rows[0].native_completed_at,
      );
    }),
);

test(
  "registered legacy-null-password and identity-less Cognito accounts link without inventing credentials or a cohort",
  options,
  async () => {
    for (const policy of ["legacy", "cognito"] as const)
      await fixture(async (f) => {
        await f.db.query(
          "UPDATE users SET auth_policy=$2,password_hash=NULL WHERE id=$1",
          [f.userId, policy],
        );
        const before = await f.unchanged();
        assert.equal(
          (await f.db.query(admissionQuery, [config.issuer, f.email])).rows[0]
            .eligible,
          true,
        );
        const result = await f.login();
        assert.equal(result.userId, Number(f.userId));
        assert.deepEqual(await f.unchanged(), before);
        assert.equal(
          (await f.db.query("SELECT count(*) FROM cognito_migration_accounts"))
            .rows[0].count,
          "0",
        );
        assert.deepEqual(
          (
            await f.db.query(
              "SELECT auth_policy,password_hash FROM users WHERE id=$1",
              [f.userId],
            )
          ).rows[0],
          { auth_policy: "cognito", password_hash: null },
        );
      });
  },
);

test(
  "a provider subject already owned by another account never moves or leaves a new historical cohort",
  options,
  () =>
    fixture(async (f) => {
      const subject = randomUUID();
      await f.login(f.email, subject);
      const other = (
        await f.db.query(
          "INSERT INTO users(email,password_hash,role,auth_policy) VALUES('other@gmail.com',$1,'viewer','legacy') RETURNING id",
          [f.hash],
        )
      ).rows[0].id;
      await assert.rejects(
        f.repo.withApprovedGoogleIdentity(
          { issuer: config.issuer, email: "other@gmail.com", subject },
          async () =>
            assert.fail("Conflicting identity cannot create a session"),
        ),
        (error: unknown) =>
          error instanceof AuthError && error.code === "IDENTITY_CONFLICT",
      );
      assert.equal(
        (await f.repo.findIdentity(config.issuer, subject))!.user_id,
        f.userId,
      );
      assert.equal(
        (
          await f.db.query(
            "SELECT count(*) FROM cognito_migration_accounts WHERE user_id=$1",
            [other],
          )
        ).rows[0].count,
        "0",
      );
      assert.equal(
        (await f.db.query("SELECT auth_policy FROM users WHERE id=$1", [other]))
          .rows[0].auth_policy,
        "legacy",
      );
    }),
);

test(
  "unsupported historical bcrypt parameters cannot be stranded by automatic credential cutover",
  options,
  () =>
    fixture(async (f) => {
      await f.db.query("UPDATE users SET password_hash=$2 WHERE id=$1", [
        f.userId,
        f.hash.replace("$04$", "$13$"),
      ]);
      await assert.rejects(f.login(), rejected);
      assert.equal(
        (
          await f.db.query("SELECT auth_policy FROM users WHERE id=$1", [
            f.userId,
          ])
        ).rows[0].auth_policy,
        "legacy",
      );
      assert.equal(
        (await f.db.query("SELECT count(*) FROM cognito_migration_accounts"))
          .rows[0].count,
        "0",
      );
    }),
);

test(
  "auto-created historical provenance, cutover and Google mapping roll back if no matching session commits",
  options,
  () =>
    fixture(async (f) => {
      for (const fail of ["missing", "invalid"] as const) {
        await assert.rejects(
          f.repo.withApprovedGoogleIdentity(
            { issuer: config.issuer, email: f.email, subject: randomUUID() },
            async (identity, createSession) => {
              if (fail === "invalid")
                await createSession({
                  ...session(identity),
                  tokenHash: "invalid",
                });
            },
          ),
        );
        const state = (
          await f.db.query(
            "SELECT auth_policy,legacy_auth_valid_after,(SELECT count(*) FROM cognito_migration_accounts) AS cohorts,(SELECT count(*) FROM user_auth_identities) AS identities,(SELECT count(*) FROM auth_sessions) AS sessions FROM users WHERE id=$1",
            [f.userId],
          )
        ).rows[0];
        assert.deepEqual(state, {
          auth_policy: "legacy",
          legacy_auth_valid_after: null,
          cohorts: "0",
          identities: "0",
          sessions: "0",
        });
      }
    }),
);

test(
  "unknown, disabled, ambiguous and unproven Google mailboxes never create a cohort or grant",
  options,
  async () => {
    for (const scenario of [
      "unknown",
      "disabled",
      "ambiguous",
      "unproven",
    ] as const)
      await fixture(async (f) => {
        if (scenario === "disabled")
          await f.db.query("UPDATE users SET is_active=false WHERE id=$1", [
            f.userId,
          ]);
        if (scenario === "ambiguous")
          await f.db.query(
            "INSERT INTO users(email,password_hash,role) VALUES($1,NULL,'viewer')",
            [f.email.toUpperCase()],
          );
        const email = scenario === "unknown" ? "unknown@gmail.com" : f.email;
        if (scenario !== "unproven") {
          const admission = await f.db.query(admissionQuery, [
            config.issuer,
            email,
          ]);
          assert.ok(
            admission.rowCount === 0 || admission.rows[0].eligible === false,
          );
        }
        await assert.rejects(
          f.login(email, randomUUID(), scenario !== "unproven"),
          (error: unknown) =>
            error instanceof AuthError &&
            ["ACCOUNT_NOT_APPROVED", "GOOGLE_VERIFICATION_REQUIRED"].includes(
              error.code,
            ),
        );
        assert.equal(
          (await f.db.query("SELECT count(*) FROM cognito_migration_accounts"))
            .rows[0].count,
          "0",
        );
        assert.equal(
          (await f.db.query("SELECT count(*) FROM user_auth_identities"))
            .rows[0].count,
          "0",
        );
      });
  },
);

test(
  "existing stale or completed provenance is never rebound or reopened by Google login",
  options,
  async () => {
    for (const mismatch of ["email", "hash", "complete"] as const)
      await fixture(async (f) => {
        await f.db.query(
          "INSERT INTO cognito_migration_accounts(user_id,issuer,email,password_hash_fingerprint,native_completed_at) VALUES($1,$2,$3,$4,$5)",
          [
            f.userId,
            config.issuer,
            mismatch === "email" ? "old@gmail.com" : f.email,
            mismatch === "hash" ? "0".repeat(64) : hashToken(f.hash),
            mismatch === "complete" ? new Date() : null,
          ],
        );
        const before = (
          await f.db.query(
            "SELECT to_jsonb(c) AS value FROM cognito_migration_accounts c",
          )
        ).rows;
        await assert.rejects(f.login(), rejected);
        assert.deepEqual(
          (
            await f.db.query(
              "SELECT to_jsonb(c) AS value FROM cognito_migration_accounts c",
            )
          ).rows,
          before,
        );
        assert.equal(
          (
            await f.db.query("SELECT auth_policy FROM users WHERE id=$1", [
              f.userId,
            ])
          ).rows[0].auth_policy,
          "legacy",
        );
      });
  },
);

test(
  "concurrent first Google logins preserve one cohort and reject replacement Google subjects",
  options,
  () =>
    fixture(async (f) => {
      const subject = randomUUID();
      const results = await Promise.all([
        f.login(f.email, subject),
        f.login(f.email, subject),
      ]);
      assert.ok(results.every((r) => r.userId === Number(f.userId)));
      const before = (
        await f.db.query(
          "SELECT to_jsonb(c) AS value FROM cognito_migration_accounts c",
        )
      ).rows;
      await assert.rejects(
        f.login(f.email, randomUUID()),
        (error: unknown) =>
          error instanceof AuthError && error.code === "IDENTITY_CONFLICT",
      );
      assert.deepEqual(
        (
          await f.db.query(
            "SELECT to_jsonb(c) AS value FROM cognito_migration_accounts c",
          )
        ).rows,
        before,
      );
      assert.equal(before.length, 1);
      assert.equal(
        (await f.db.query("SELECT count(*) FROM user_auth_identities")).rows[0]
          .count,
        "1",
      );
    }),
);

test(
  "registered-account admission exposes only email/eligibility and requires no base-table credential access",
  options,
  () =>
    fixture(async (f) => {
      const role = `google_admission_${randomUUID().replaceAll("-", "")}`;
      const client = await f.db.connect();
      try {
        await client.query("BEGIN");
        await client.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER`);
        await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
        await client.query(
          `GRANT SELECT ON public.access_google_admissions,public.access_registered_google_admissions TO ${role}`,
        );
        await client.query(`SET LOCAL ROLE ${role}`);
        const admitted = await client.query(admissionQuery, [
          config.issuer,
          f.email,
        ]);
        assert.deepEqual(admitted.rows, [{ email: f.email, eligible: true }]);
        assert.deepEqual(
          (
            await client.query(
              "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='access_registered_google_admissions' ORDER BY ordinal_position",
            )
          ).rows.map((r) => r.column_name),
          ["email", "eligible"],
        );
        assert.deepEqual(
          (
            await client.query(
              "SELECT has_table_privilege(current_user,'public.users','SELECT') AS users,has_table_privilege(current_user,'public.cognito_migration_accounts','SELECT') AS cohorts,has_table_privilege(current_user,'public.access_registered_google_admissions','INSERT,UPDATE,DELETE') AS writes",
            )
          ).rows[0],
          { users: false, cohorts: false, writes: false },
        );
        await assert.rejects(client.query("SELECT password_hash FROM users"), {
          code: "42501",
        });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }),
);
