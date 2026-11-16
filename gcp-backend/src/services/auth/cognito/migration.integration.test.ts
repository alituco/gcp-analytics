import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import bcrypt from "bcrypt";
import { Pool, type PoolClient } from "pg";
import { setTimeout as delay } from "node:timers/promises";
import {
  CognitoAuthRepository,
  type IdentityRecord,
  type NativeTransactionRecord,
  type NativeTransactionWriter,
  type NewSession,
} from "../../../repositories/cognitoAuth.repo";
import { hashToken } from "./crypto";
import { AuthError, type AuthErrorCode } from "./errors";

// Never fall back to the application's DATABASE_URL. This suite writes only
// synthetic accounts under a random issuer, and makes no provider requests.
const connectionString = process.env.AUTH_INTEGRATION_DATABASE_URL;
const issuer = `https://cognito-idp.us-west-2.amazonaws.com/us-west-2_migration_${randomUUID()}`;
type Person = { id: string; email: string };
type Enrolled = Person & { migrationId: string };
type Attempt = { transactionHash: string; bindingHash: string };

describe(
  "Historical Cognito migration PostgreSQL integration",
  { skip: !connectionString, concurrency: false },
  () => {
    let db: Pool;
    let repository: CognitoAuthRepository;
    const userIds: string[] = [];
    const transactionHashes: string[] = [];

    before(async () => {
      const url = new URL(connectionString!);
      assert.equal(
        process.env.AUTH_INTEGRATION_ALLOW_WRITES,
        "cognito-test",
        "Explicit isolated database write opt-in is required",
      );
      assert.equal(
        url.hostname,
        process.env.AUTH_INTEGRATION_DATABASE_HOST,
        "Confirm the exact isolated database hostname separately",
      );
      assert.equal(
        url.hostname.includes("-pooler"),
        false,
        "Use the isolated direct endpoint for transaction and role tests",
      );
      db = new Pool({
        connectionString,
        ssl:
          url.hostname === "localhost" || url.hostname === "127.0.0.1"
            ? false
            : { rejectUnauthorized: true },
        max: 8,
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 1_000,
      });
      repository = new CognitoAuthRepository(db);
      const migrated = await db.query(`SELECT
        to_regclass('public.cognito_migration_accounts') IS NOT NULL AS cohort,
        to_regclass('public.cognito_migration_credentials') IS NOT NULL AS credentials,
        to_regclass('public.auth_native_transactions') IS NOT NULL AS challenges,
        to_regclass('public.dbac_access_grants') IS NOT NULL AS grants`);
      assert.ok(
        Object.values(migrated.rows[0]).every((value) => value === true),
        "Apply migrations through 0073 to the isolated database first",
      );
    });

    after(async () => {
      if (!db) return;
      try {
        if (transactionHashes.length)
          await db.query(
            "DELETE FROM public.auth_native_transactions WHERE transaction_hash=ANY($1::text[])",
            [transactionHashes],
          );
        if (userIds.length)
          await db.query(
            "DELETE FROM public.users WHERE id=ANY($1::bigint[])",
            [userIds],
          );
      } finally {
        await db.end();
      }
    });

    async function person(
      options: {
        email?: string;
        active?: boolean;
        passwordHash?: string | null;
      } = {},
    ): Promise<Person> {
      const email =
        options.email ?? `migration-${randomUUID()}@example.invalid`;
      const passwordHash =
        options.passwordHash === undefined
          ? await bcrypt.hash(randomUUID(), 4)
          : options.passwordHash;
      const result = await db.query<{ id: string }>(
        `INSERT INTO public.users(email,password_hash,role,is_active,auth_policy,access_profile)
         VALUES ($1,$2,'viewer',$3,'legacy','dbac_reporting') RETURNING id`,
        [email, passwordHash, options.active ?? true],
      );
      const id = String(result.rows[0].id);
      userIds.push(id);
      await db.query(
        "INSERT INTO public.dbac_access_grants(user_id,access_level) VALUES ($1,'read')",
        [id],
      );
      return { id, email };
    }

    async function enroll(account: Person): Promise<Enrolled> {
      // The same conflict policy as the operator snapshot; existing provenance
      // must not be replaced or reopened when an operator repeats enrollment.
      await db.query(
        `INSERT INTO public.cognito_migration_accounts(user_id,issuer,email,password_hash_fingerprint)
         SELECT id,$2,lower(btrim(email)),encode(sha256(convert_to(password_hash,'UTF8')),'hex')
         FROM public.users WHERE id=$1 ON CONFLICT (user_id,issuer) DO NOTHING`,
        [account.id, issuer],
      );
      const result = await db.query<{ migration_id: string }>(
        "SELECT migration_id FROM public.cognito_migration_accounts WHERE user_id=$1 AND issuer=$2",
        [account.id, issuer],
      );
      return { ...account, migrationId: result.rows[0].migration_id };
    }

    async function cohort(account: Person) {
      const result = await db.query(
        `SELECT migration_id,email,password_hash_fingerprint,native_completed_at::text
         FROM public.cognito_migration_accounts WHERE user_id=$1 AND issuer=$2`,
        [account.id, issuer],
      );
      return result.rows[0];
    }

    async function preserved(account: Person) {
      const user = await db.query(
        `SELECT id,email,role,is_active,franchisee_id,access_profile,
         encode(sha256(convert_to(password_hash,'UTF8')),'hex') AS credential_fingerprint
         FROM public.users WHERE id=$1`,
        [account.id],
      );
      const grants = await db.query(
        "SELECT access_level,granted_by,granted_at::text FROM public.dbac_access_grants WHERE user_id=$1",
        [account.id],
      );
      return { user: user.rows[0], grants: grants.rows };
    }

    async function accountState(account: Person) {
      const result = await db.query(
        `SELECT auth_policy,legacy_auth_valid_after::text,
         (SELECT count(*)::int FROM public.user_auth_identities WHERE user_id=u.id AND issuer=$2) AS identities,
         (SELECT count(*)::int FROM public.auth_sessions WHERE user_id=u.id) AS sessions
         FROM public.users u WHERE id=$1`,
        [account.id, issuer],
      );
      return { ...result.rows[0], cohort: await cohort(account) };
    }

    async function eligible(account: Enrolled): Promise<boolean> {
      const result = await db.query(
        `SELECT migration_id,
         password_hash=(SELECT password_hash FROM public.users WHERE id=$3) AS current_credential
         FROM public.cognito_migration_credentials
         WHERE migration_id=$1 AND issuer=$2`,
        [account.migrationId, issuer, account.id],
      );
      if (result.rowCount === 1)
        assert.equal(result.rows[0].current_credential, true);
      return result.rowCount === 1;
    }

    async function attempt(
      changes: Partial<
        Pick<
          NativeTransactionRecord,
          "challenge" | "attempts" | "consumed_at" | "created_at" | "expires_at"
        >
      > = {},
    ): Promise<Attempt> {
      const transactionHash = hashToken(randomUUID());
      const bindingHash = hashToken(randomUUID());
      transactionHashes.push(transactionHash);
      // Insert only this fixture. The regular save API also sweeps old records,
      // which these isolated tests deliberately leave untouched.
      await db.query(
        `INSERT INTO public.auth_native_transactions
         (transaction_hash,browser_binding_hash,challenge,challenge_payload_enc,purpose,
          remember_me,return_to,created_at,expires_at,attempts,consumed_at)
         VALUES ($1,$2,$3,'synthetic-encrypted-challenge','login',false,'/app',$4,$5,$6,$7)`,
        [
          transactionHash,
          bindingHash,
          changes.challenge ?? "EMAIL_OTP",
          changes.created_at ?? new Date(),
          changes.expires_at ?? new Date(Date.now() + 240_000),
          changes.attempts ?? 0,
          changes.consumed_at ?? null,
        ],
      );
      return { transactionHash, bindingHash };
    }

    function session(identity: IdentityRecord, native: boolean): NewSession {
      return {
        id: randomUUID(),
        tokenHash: hashToken(randomUUID()),
        userId: identity.user_id,
        identityId: identity.id,
        refreshTokenEnc: "synthetic-encrypted-refresh",
        accessExpiresAt: new Date(Date.now() + 900_000),
        expiresAt: new Date(Date.now() + 3_600_000),
        nativeAuthenticatedAt: native ? new Date() : null,
        email: identity.email.trim().toLowerCase(),
      };
    }

    async function native(
      account: Enrolled,
      options: {
        repository?: CognitoAuthRepository;
        issuer?: string;
        email?: string;
        migrationId?: string;
        subject?: string;
        attempt?: Attempt;
        complete?: (
          writer: NativeTransactionWriter,
          value: NewSession,
        ) => Promise<void>;
      } = {},
    ) {
      const pending = options.attempt ?? (await attempt());
      return (options.repository ?? repository).withLockedNativeTransaction(
        pending.transactionHash,
        pending.bindingHash,
        async (record, writer) => {
          assert.ok(record);
          const identity = await writer.resolveNativeMigrationIdentity({
            issuer: options.issuer ?? issuer,
            subject: options.subject ?? randomUUID(),
            email: options.email ?? account.email,
            migrationId: options.migrationId ?? account.migrationId,
          });
          const value = session(identity, true);
          if (options.complete) await options.complete(writer, value);
          else await writer.finish(value);
          return { identity, session: value, pending };
        },
      );
    }

    async function google(
      account: Person,
      options: {
        repository?: CognitoAuthRepository;
        beforeCommit?: () => Promise<void>;
      } = {},
    ) {
      return (options.repository ?? repository).withApprovedGoogleIdentity(
        { issuer, subject: `google-${randomUUID()}`, email: account.email },
        async (identity, createSession) => {
          const value = session(identity, false);
          await createSession(value);
          await options.beforeCommit?.();
          return { identity, session: value };
        },
      );
    }

    function authFailure(code: AuthErrorCode) {
      return (error: unknown) =>
        error instanceof AuthError && error.code === code;
    }

    test("native-first migration and subsequent Google sign-in preserve identity, role, grants and hash", async () => {
      const account = await enroll(await person());
      const baseline = await preserved(account);
      assert.equal(await eligible(account), true);
      const migrated = await native(account);
      assert.equal(migrated.identity.user_id, account.id);
      assert.equal(
        (await repository.getSession(migrated.session.tokenHash))?.provider,
        "cognito",
      );
      const cutover = await accountState(account);
      assert.equal(cutover.auth_policy, "cognito");
      assert.ok(cutover.legacy_auth_valid_after);
      assert.ok(cutover.cohort.native_completed_at);
      assert.equal(await eligible(account), false);
      const linked = await google(account);
      assert.equal(linked.identity.user_id, account.id);
      const final = await accountState(account);
      assert.equal(final.identities, 2);
      assert.equal(final.sessions, 2);
      assert.equal(
        final.legacy_auth_valid_after,
        cutover.legacy_auth_valid_after,
      );
      assert.deepEqual(await preserved(account), baseline);
    });

    test("Google-first cutover leaves old-password migration pending for the same local account", async () => {
      const account = await enroll(await person());
      const baseline = await preserved(account);
      const linked = await google(account);
      assert.equal(linked.identity.user_id, account.id);
      const googleState = await accountState(account);
      assert.equal(googleState.auth_policy, "cognito");
      assert.equal(googleState.cohort.native_completed_at, null);
      assert.equal(await eligible(account), true);
      const migrated = await native(account);
      assert.equal(migrated.identity.user_id, linked.identity.user_id);
      const final = await accountState(account);
      assert.equal(
        final.legacy_auth_valid_after,
        googleState.legacy_auth_valid_after,
      );
      assert.ok(final.cohort.native_completed_at);
      assert.equal(final.identities, 2);
      assert.equal(final.sessions, 2);
      assert.equal(await eligible(account), false);
      assert.deepEqual(await preserved(account), baseline);
    });

    for (const mismatch of [
      "missing nonce",
      "different nonce",
      "issuer",
      "email",
      "changed email",
      "changed hash",
      "inactive",
    ] as const) {
      test(`native migration rejects ${mismatch} without cutting over the account`, async () => {
        const account = await enroll(await person());
        const options: Parameters<typeof native>[1] = {};
        if (mismatch === "missing nonce") options.migrationId = "";
        if (mismatch === "different nonce") options.migrationId = randomUUID();
        if (mismatch === "issuer") options.issuer = `${issuer}-other`;
        if (mismatch === "email")
          options.email = `other-${randomUUID()}@example.invalid`;
        if (mismatch === "changed email") {
          options.email = `updated-${randomUUID()}@example.invalid`;
          await db.query("UPDATE public.users SET email=$2 WHERE id=$1", [
            account.id,
            options.email,
          ]);
        }
        if (mismatch === "changed hash")
          await db.query(
            "UPDATE public.users SET password_hash=$2 WHERE id=$1",
            [account.id, await bcrypt.hash(randomUUID(), 4)],
          );
        if (mismatch === "inactive")
          await db.query(
            "UPDATE public.users SET is_active=false WHERE id=$1",
            [account.id],
          );
        const baseline = await accountState(account);
        await assert.rejects(
          native(account, options),
          authFailure("ACCOUNT_NOT_APPROVED"),
        );
        assert.deepEqual(await accountState(account), baseline);
        if (["changed email", "changed hash", "inactive"].includes(mismatch))
          assert.equal(await eligible(account), false);
      });
    }

    for (const duplicateActive of [true, false]) {
      test(`an ${duplicateActive ? "active" : "inactive"} duplicate normalized email blocks both migration paths`, async () => {
        const account = await enroll(await person());
        await person({
          email: account.email.toUpperCase(),
          active: duplicateActive,
        });
        const baseline = await accountState(account);
        assert.equal(await eligible(account), false);
        await assert.rejects(
          native(account),
          authFailure("ACCOUNT_NOT_APPROVED"),
        );
        await assert.rejects(
          google(account),
          authFailure("ACCOUNT_NOT_APPROVED"),
        );
        assert.deepEqual(await accountState(account), baseline);
      });
    }

    test("same email without enrollment cannot create an unproven native mapping", async () => {
      const account = await person();
      const baseline = await accountState(account);
      await assert.rejects(
        native({ ...account, migrationId: randomUUID() }),
        authFailure("ACCOUNT_NOT_APPROVED"),
      );
      assert.deepEqual(await accountState(account), baseline);
    });

    for (const conflict of [
      "another user's subject",
      "another native subject for this user",
    ] as const) {
      test(`native migration cannot replace ${conflict}`, async () => {
        const account = await enroll(await person());
        const owner =
          conflict === "another user's subject" ? await person() : account;
        const existingSubject = randomUUID();
        await repository.provisionNativeIdentity({
          userId: Number(owner.id),
          issuer,
          subject: existingSubject,
          email: owner.email,
        });
        const baseline = await accountState(account);
        await assert.rejects(
          native(account, {
            subject: owner.id === account.id ? randomUUID() : existingSubject,
          }),
          authFailure("IDENTITY_CONFLICT"),
        );
        assert.deepEqual(await accountState(account), baseline);
        assert.equal(
          (await repository.findIdentity(issuer, existingSubject))?.user_id,
          owner.id,
        );
      });
    }

    test("retrying the same completed native mapping is idempotent and keeps the legacy cutoff", async () => {
      const account = await enroll(await person());
      const subject = randomUUID();
      const first = await native(account, { subject });
      const firstState = await accountState(account);
      const second = await native(account, { subject });
      assert.equal(second.identity.id, first.identity.id);
      const final = await accountState(account);
      assert.equal(final.identities, 1);
      assert.equal(final.sessions, 2);
      assert.equal(
        final.legacy_auth_valid_after,
        firstState.legacy_auth_valid_after,
      );
      assert.deepEqual(final.cohort, firstState.cohort);
    });

    for (const failure of [
      "session constraint",
      "after session",
      "missing session",
    ] as const) {
      test(`native ${failure} failure rolls back policy, identity, cohort completion and challenge consumption`, async () => {
        const account = await enroll(await person());
        const pending = await attempt();
        const baseline = await accountState(account);
        await assert.rejects(
          native(account, {
            attempt: pending,
            complete: async (writer, value) => {
              if (failure === "missing session") return;
              await writer.finish({
                ...value,
                tokenHash:
                  failure === "session constraint"
                    ? "invalid"
                    : value.tokenHash,
              });
              throw new Error("Synthetic failure after session insertion");
            },
          }),
          failure === "session constraint"
            ? { code: "23514" }
            : failure === "missing session"
              ? authFailure("AUTH_UNAVAILABLE")
              : /Synthetic failure/,
        );
        assert.deepEqual(await accountState(account), baseline);
        assert.equal(await eligible(account), true);
        const saved = await db.query(
          "SELECT consumed_at FROM public.auth_native_transactions WHERE transaction_hash=$1",
          [pending.transactionHash],
        );
        assert.equal(saved.rows[0].consumed_at, null);
      });

      test(`Google ${failure} failure rolls back policy, mapping and session together`, async () => {
        const account = await enroll(await person());
        const baseline = await accountState(account);
        await assert.rejects(
          repository.withApprovedGoogleIdentity(
            { issuer, subject: `google-${randomUUID()}`, email: account.email },
            async (identity, createSession) => {
              if (failure === "missing session") return;
              const value = session(identity, false);
              await createSession({
                ...value,
                tokenHash:
                  failure === "session constraint"
                    ? "invalid"
                    : value.tokenHash,
              });
              throw new Error("Synthetic failure after session insertion");
            },
          ),
          failure === "session constraint"
            ? { code: "23514" }
            : failure === "missing session"
              ? authFailure("AUTH_UNAVAILABLE")
              : /Synthetic failure/,
        );
        assert.deepEqual(await accountState(account), baseline);
        assert.equal(await eligible(account), true);
      });
    }

    test("native completion cannot issue a different user's valid session or omit native authentication", async () => {
      const other = await enroll(await person());
      const established = await native(other);
      for (const mismatch of ["identity", "authentication"] as const) {
        const account = await enroll(await person());
        const baseline = await accountState(account);
        await assert.rejects(
          native(account, {
            complete: async (writer, value) => {
              await writer.finish(
                mismatch === "identity"
                  ? session(established.identity, true)
                  : { ...value, nativeAuthenticatedAt: null },
              );
            },
          }),
          authFailure("INVALID_AUTH"),
        );
        assert.deepEqual(await accountState(account), baseline);
      }
      assert.equal((await accountState(other)).sessions, 1);
    });

    test("catching a failed native resolution cannot commit challenge consumption", async () => {
      const account = await enroll(await person());
      const pending = await attempt();
      const baseline = await accountState(account);
      await assert.rejects(
        repository.withLockedNativeTransaction(
          pending.transactionHash,
          pending.bindingHash,
          async (_record, writer) => {
            await assert.rejects(
              writer.resolveNativeMigrationIdentity({
                issuer,
                subject: randomUUID(),
                email: account.email,
                migrationId: randomUUID(),
              }),
              authFailure("ACCOUNT_NOT_APPROVED"),
            );
            await writer.consume();
          },
        ),
        authFailure("AUTH_UNAVAILABLE"),
      );
      assert.deepEqual(await accountState(account), baseline);
      const saved = await db.query(
        "SELECT consumed_at FROM public.auth_native_transactions WHERE transaction_hash=$1",
        [pending.transactionHash],
      );
      assert.equal(saved.rows[0].consumed_at, null);
    });

    test("a conflicting Google subject rolls back a historical account's cutover", async () => {
      const existing = await enroll(await person());
      const linked = await google(existing);
      const account = await enroll(await person());
      const baseline = await accountState(account);
      await assert.rejects(
        repository.withApprovedGoogleIdentity(
          { issuer, subject: linked.identity.subject, email: account.email },
          async () =>
            assert.fail("Conflicting subject must not reach session creation"),
        ),
        authFailure("IDENTITY_CONFLICT"),
      );
      assert.deepEqual(await accountState(account), baseline);
      assert.equal(
        (await repository.findIdentity(issuer, linked.identity.subject))
          ?.user_id,
        existing.id,
      );
    });

    function signal() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    // Keep each real repository transaction on a known PostgreSQL connection so
    // the test can prove its competing query is blocked before allowing commit.
    // Only connection ownership is adapted; all SQL and transactions are real.
    function onConnection(client: PoolClient) {
      return new CognitoAuthRepository({
        connect: async () => ({
          query: client.query.bind(client),
          release: () => {},
        }),
      } as unknown as Pool);
    }

    for (const firstProvider of ["native", "google"] as const)
      test(`concurrent completion with ${firstProvider} holding the user lock preserves one unchanged local account`, async () => {
        const account = await enroll(await person());
        const baseline = await preserved(account);
        const pending = await attempt();
        const nativeClient = await db.connect();
        const googleClient = await db.connect();
        const held = signal();
        const release = signal();
        const jobs: Promise<{ identity: IdentityRecord }>[] = [];
        try {
          const nativePid = (
            await nativeClient.query("SELECT pg_backend_pid() AS pid")
          ).rows[0].pid;
          const googlePid = (
            await googleClient.query("SELECT pg_backend_pid() AS pid")
          ).rows[0].pid;
          const blockCommit = async () => {
            held.resolve();
            await release.promise;
          };
          const startNative = () =>
            native(account, {
              repository: onConnection(nativeClient),
              attempt: pending,
              complete: async (writer, value) => {
                await writer.finish(value);
                if (firstProvider === "native") await blockCommit();
              },
            });
          const startGoogle = () =>
            google(account, {
              repository: onConnection(googleClient),
              beforeCommit:
                firstProvider === "google" ? blockCommit : undefined,
            });
          const first =
            firstProvider === "native" ? startNative() : startGoogle();
          jobs.push(first);
          await Promise.race([
            held.promise,
            first.then(() =>
              assert.fail("First completion must hold its lock"),
            ),
          ]);
          const second =
            firstProvider === "native" ? startGoogle() : startNative();
          jobs.push(second);
          // Observe rejection immediately while retaining it for the assertions.
          void second.catch(() => {});
          const blockerPid = firstProvider === "native" ? nativePid : googlePid;
          const waiterPid = firstProvider === "native" ? googlePid : nativePid;
          const deadline = Date.now() + 5_000;
          let blocked = false;
          while (Date.now() < deadline) {
            const observed = await db.query(
              "SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked",
              [blockerPid, waiterPid],
            );
            if (observed.rows[0].blocked) {
              blocked = true;
              break;
            }
            await delay(10);
          }
          assert.equal(
            blocked,
            true,
            "Second completion must actually wait for the first user's row lock",
          );
          release.resolve();
          const completed = await Promise.all(jobs);
          for (const value of completed)
            assert.equal(value.identity.user_id, account.id);
        } finally {
          release.resolve();
          await Promise.allSettled(jobs);
          nativeClient.release();
          googleClient.release();
        }
        const final = await accountState(account);
        assert.equal(final.identities, 2);
        assert.equal(final.sessions, 2);
        assert.equal(final.auth_policy, "cognito");
        assert.ok(final.cohort.native_completed_at);
        assert.equal(final.cohort.migration_id, account.migrationId);
        assert.deepEqual(await preserved(account), baseline);
        assert.equal(await eligible(account), false);
      });

    test("a Google-only historical account does not acquire password migration credentials", async () => {
      const account = await enroll(await person({ passwordHash: null }));
      assert.equal(await eligible(account), false);
      await google(account);
      assert.equal((await cohort(account)).native_completed_at, null);
      assert.equal(await eligible(account), false);
      await assert.rejects(
        native(account),
        authFailure("ACCOUNT_NOT_APPROVED"),
      );
    });

    test("repeated enrollment preserves the nonce, fingerprint and completed state", async () => {
      const account = await enroll(await person());
      const pending = await cohort(account);
      assert.equal((await enroll(account)).migrationId, account.migrationId);
      assert.deepEqual(await cohort(account), pending);
      await native(account);
      const completed = await cohort(account);
      await db.query("UPDATE public.users SET password_hash=$2 WHERE id=$1", [
        account.id,
        await bcrypt.hash(randomUUID(), 4),
      ]);
      assert.equal((await enroll(account)).migrationId, account.migrationId);
      assert.deepEqual(await cohort(account), completed);
      assert.equal(await eligible(account), false);
    });

    test("migration requires a live, unused email-MFA transaction", async () => {
      const account = await enroll(await person());
      const baseline = await accountState(account);
      const cases = [
        { challenge: "NEW_PASSWORD_REQUIRED" as const },
        { attempts: 5 },
        { consumed_at: new Date() },
        {
          created_at: new Date(Date.now() - 360_000),
          expires_at: new Date(Date.now() - 120_000),
        },
      ];
      for (const change of cases)
        await assert.rejects(
          native(account, { attempt: await attempt(change) }),
          authFailure("CHALLENGE_EXPIRED"),
        );
      assert.deepEqual(await accountState(account), baseline);
    });

    test("a trigger role can read eligible credentials only through the view and cannot mutate them", async () => {
      const account = await enroll(await person());
      const role = `cognito_migration_test_${randomUUID().replaceAll("-", "")}`;
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        // The generated identifier is not influenced by configuration or users.
        // CREATE ROLE and every grant disappear with the final rollback.
        await client.query(
          `CREATE ROLE "${role}" NOLOGIN NOCREATEDB NOCREATEROLE`,
        );
        await client.query(`GRANT "${role}" TO CURRENT_USER`);
        await client.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
        await client.query(
          `GRANT SELECT ON public.cognito_migration_credentials TO "${role}"`,
        );
        await client.query(`SET LOCAL ROLE "${role}"`);
        const readable = await client.query(
          "SELECT migration_id FROM public.cognito_migration_credentials WHERE migration_id=$1 AND issuer=$2",
          [account.migrationId, issuer],
        );
        assert.equal(readable.rowCount, 1);
        const privileges = await client.query(`SELECT
          has_table_privilege(current_user,'public.users','SELECT') AS users_read,
          has_table_privilege(current_user,'public.cognito_migration_accounts','SELECT') AS cohort_read,
          has_table_privilege(current_user,'public.cognito_migration_credentials','INSERT,UPDATE,DELETE') AS view_write,
          has_table_privilege(current_user,'public.users','INSERT,UPDATE,DELETE') AS users_write`);
        assert.ok(
          Object.values(privileges.rows[0]).every((value) => value === false),
        );
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      const remaining = await db.query(
        "SELECT 1 FROM pg_roles WHERE rolname=$1",
        [role],
      );
      assert.equal(remaining.rowCount, 0);
    });
  },
);
