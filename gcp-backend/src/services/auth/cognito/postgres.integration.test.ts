import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { CognitoAuthRepository } from "../../../repositories/cognitoAuth.repo";
import type { CognitoClient, VerifiedTokens } from "./client";
import type { CognitoConfig } from "./config";
import { encryptSecret, hashToken, randomToken } from "./crypto";
import { AuthError } from "./errors";
import { AuthService } from "./service";

// Opt in explicitly with an isolated database. Ordinary unit-test/CI runs never
// connect to any DATABASE_URL inherited from the application environment.
const connectionString = process.env.AUTH_INTEGRATION_DATABASE_URL;
const config: CognitoConfig = {
  mode: "hybrid",
  region: "us-west-2",
  poolId: "us-west-2_integration",
  issuer: `https://cognito-idp.us-west-2.amazonaws.com/us-west-2_integration_${randomUUID()}`,
  clientId: "integration-client",
  clientSecret: "integration-secret",
  domain: "https://integration.auth.us-west-2.amazoncognito.com",
  callbackUrl: "http://localhost:3010/api/auth/cognito/callback",
  logoutUrl: "http://localhost:3010/",
  publicOrigin: "http://localhost:3010",
  encryptionKey: randomBytes(32),
  encryptionKeyVersion: "test-v1",
};

describe(
  "Cognito PostgreSQL integration",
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
        "Explicit test database write opt-in is required",
      );
      assert.equal(
        url.hostname,
        process.env.AUTH_INTEGRATION_DATABASE_HOST,
        "Confirm the exact isolated database hostname separately",
      );
      db = new Pool({
        connectionString,
        ssl:
          url.hostname === "localhost" || url.hostname === "127.0.0.1"
            ? false
            : { rejectUnauthorized: false },
        max: 12,
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 1_000,
      });
      repository = new CognitoAuthRepository(db);
      const migrated = await db.query(
        "SELECT to_regclass('public.auth_sessions') AS sessions, to_regclass('public.auth_transactions') AS transactions",
      );
      assert.ok(
        migrated.rows[0].sessions && migrated.rows[0].transactions,
        "Run migration 0070 on this isolated database first",
      );
    });

    after(async () => {
      if (!db) return;
      try {
        if (transactionHashes.length)
          await db.query(
            "DELETE FROM public.auth_transactions WHERE state_hash=ANY($1::text[])",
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

    async function identity() {
      const email = `cognito-integration-${randomUUID()}@example.invalid`;
      const { rows } = await db.query(
        "INSERT INTO public.users(email,password_hash,role,is_active,auth_policy) VALUES ($1,NULL,'viewer',true,'legacy') RETURNING id",
        [email],
      );
      const userId = String(rows[0].id);
      userIds.push(userId);
      const subject = randomUUID();
      await repository.provisionNativeIdentity({
        userId: Number(userId),
        issuer: config.issuer,
        subject,
        email,
      });
      const record = await repository.findIdentity(config.issuer, subject);
      assert.ok(record);
      return { userId, subject, email, identityId: record.id };
    }

    async function session(
      options: { expiredAccess?: boolean; expiredSession?: boolean } = {},
    ) {
      const person = await identity();
      const id = randomUUID();
      const token = `s1.${randomToken()}`;
      const refreshToken = randomToken();
      const expiresAt = new Date(
        Date.now() + (options.expiredSession ? -60_000 : 7 * 24 * 60 * 60_000),
      );
      await repository.createSession({
        id,
        tokenHash: hashToken(token),
        userId: person.userId,
        identityId: person.identityId,
        refreshTokenEnc: encryptSecret(
          refreshToken,
          `session:${hashToken(token)}`,
          config,
        ),
        accessExpiresAt: new Date(
          Date.now() + (options.expiredAccess ? -60_000 : 15 * 60_000),
        ),
        expiresAt,
        nativeAuthenticatedAt: new Date(),
        email: person.email,
      });
      return { ...person, id, token, refreshToken, expiresAt };
    }

    function fakeProvider(
      person: { subject: string; email: string },
      overrides: Partial<CognitoClient> = {},
    ): CognitoClient {
      const tokens = (): VerifiedTokens => ({
        subject: person.subject,
        email: person.email,
        provider: "cognito",
        googleEmailAuthoritative: false,
        authTime: new Date(),
        accessExpiresAt: new Date(Date.now() + 15 * 60_000),
        refreshToken: randomToken(),
      });
      return {
        exchange: async () => tokens(),
        refresh: async () => tokens(),
        revoke: async () => undefined,
        ...overrides,
      };
    }

    test("operator provisioning changes only the intended account's authentication policy", async () => {
      const person = await identity();
      const { rows } = await db.query(
        "SELECT role,is_active,auth_policy,legacy_auth_valid_after FROM public.users WHERE id=$1",
        [person.userId],
      );
      assert.equal(rows[0].role, "viewer");
      assert.equal(rows[0].is_active, true);
      assert.equal(rows[0].auth_policy, "cognito");
      assert.ok(rows[0].legacy_auth_valid_after);
      await repository.provisionNativeIdentity({
        userId: Number(person.userId),
        issuer: config.issuer,
        subject: person.subject,
        email: person.email,
      });
      const count = await db.query(
        "SELECT count(*)::int AS n FROM public.user_auth_identities WHERE user_id=$1",
        [person.userId],
      );
      assert.equal(count.rows[0].n, 1);
    });

    test("OAuth state is browser-bound, expires, and can be consumed once under concurrent callbacks", async () => {
      const stateHash = hashToken(randomToken());
      const bindingHash = hashToken(randomToken());
      transactionHashes.push(stateHash);
      await repository.saveTransaction({
        state_hash: stateHash,
        browser_binding_hash: bindingHash,
        verifier_enc: "encrypted-test-verifier",
        nonce: randomToken(),
        purpose: "login",
        expected_provider: "cognito",
        remember_me: false,
        bound_user_id: null,
        bound_session_id: null,
        return_to: "/app",
        created_at: new Date(),
        expires_at: new Date(Date.now() + 60_000),
      });
      assert.equal(
        await repository.consumeTransaction(
          stateHash,
          hashToken("wrong-browser"),
        ),
        null,
      );
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          repository.consumeTransaction(stateHash, bindingHash),
        ),
      );
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(
        await repository.consumeTransaction(stateHash, bindingHash),
        null,
      );

      const expiredHash = hashToken(randomToken());
      transactionHashes.push(expiredHash);
      await repository.saveTransaction({
        state_hash: expiredHash,
        browser_binding_hash: bindingHash,
        verifier_enc: "encrypted-test-verifier",
        nonce: randomToken(),
        purpose: "login",
        expected_provider: "cognito",
        remember_me: false,
        bound_user_id: null,
        bound_session_id: null,
        return_to: "/app",
        created_at: new Date(Date.now() - 120_000),
        expires_at: new Date(Date.now() - 60_000),
      });
      assert.equal(
        await repository.consumeTransaction(expiredHash, bindingHash),
        null,
      );
    });

    test("concurrent refresh writers serialize and observe the committed generation", async () => {
      const s = await session({ expiredAccess: true });
      let refreshes = 0;
      const operate = () =>
        repository.withLockedSession(
          hashToken(s.token),
          async (record, writer) => {
            assert.ok(record);
            if (record.access_expires_at.getTime() <= Date.now()) {
              refreshes++;
              await new Promise((resolve) => setTimeout(resolve, 100));
              await writer.refresh(
                "new-encrypted-refresh-token",
                new Date(Date.now() + 15 * 60_000),
              );
            }
            return record.id;
          },
        );
      const results = await Promise.all(Array.from({ length: 6 }, operate));
      assert.deepEqual(new Set(results), new Set([s.id]));
      assert.equal(refreshes, 1);
      const afterRefresh = await repository.getSession(hashToken(s.token));
      assert.equal(Number(afterRefresh?.refresh_generation), 1);
      assert.equal(
        afterRefresh?.expires_at.toISOString(),
        s.expiresAt.toISOString(),
      );
    });

    test("parallel authenticated requests make exactly one provider refresh and keep the absolute session expiry", async () => {
      const s = await session({ expiredAccess: true });
      let refreshes = 0;
      const client = fakeProvider(s, {
        refresh: async (token) => {
          assert.equal(token, s.refreshToken);
          refreshes++;
          await new Promise((resolve) => setTimeout(resolve, 100));
          return {
            subject: s.subject,
            email: s.email,
            provider: "cognito",
            googleEmailAuthoritative: false,
            authTime: new Date(),
            accessExpiresAt: new Date(Date.now() + 15 * 60_000),
            refreshToken: "rotated-test-refresh-token",
          };
        },
      });
      // Separate service instances emulate requests handled by different workers.
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          new AuthService(config, repository, client).authenticateSession(
            s.token,
          ),
        ),
      );
      assert.equal(refreshes, 1);
      assert.ok(results.every((result) => result?.userId === Number(s.userId)));
      const record = await repository.getSession(hashToken(s.token));
      assert.equal(Number(record?.refresh_generation), 1);
      assert.equal(record?.expires_at.toISOString(), s.expiresAt.toISOString());
      assert.ok(
        record?.refresh_token_enc &&
          !record.refresh_token_enc.includes("rotated-test-refresh-token"),
      );
    });

    for (const rememberMe of [false, true]) {
      test(`${rememberMe ? "remembered 30-day" : "ordinary seven-day"} login preserves its choice and deadline through refresh and reauthentication`, async () => {
        const person = await identity();
        let now = Date.now();
        const startedAt = now;
        let refreshes = 0;
        const tokens = (): VerifiedTokens => ({
          subject: person.subject,
          email: person.email,
          provider: "cognito",
          googleEmailAuthoritative: false,
          authTime: new Date(now),
          accessExpiresAt: new Date(now + 15 * 60_000),
          refreshToken: randomToken(),
        });
        const service = new AuthService(
          config,
          repository,
          {
            exchange: async () => tokens(),
            refresh: async () => {
              refreshes++;
              return tokens();
            },
            revoke: async () => undefined,
          },
          () => now,
        );
        const start = await service.startLogin({ rememberMe });
        transactionHashes.push(hashToken(start.state));
        const storedChoice = await db.query(
          "SELECT remember_me FROM public.auth_transactions WHERE state_hash=$1",
          [hashToken(start.state)],
        );
        assert.equal(storedChoice.rows[0].remember_me, rememberMe);
        const initial = await service.completeLogin({
          code: "remembered-login-code",
          state: start.state,
          bindingToken: start.bindingToken,
        });
        const expectedExpiry =
          startedAt + (rememberMe ? 30 : 7) * 24 * 60 * 60_000;
        assert.equal(initial.expiresAt.getTime(), expectedExpiry);
        assert.equal(initial.rememberMe, rememberMe);
        assert.equal(
          (await repository.getSession(hashToken(initial.sessionToken)))
            ?.remember_me,
          rememberMe,
        );

        now += 16 * 60_000;
        const refreshed = await service.authenticateSession(
          initial.sessionToken,
        );
        assert.equal(refreshes, 1);
        assert.equal(refreshed?.rememberMe, rememberMe);
        assert.equal(refreshed?.expiresAt.getTime(), expectedExpiry);

        // A conflicting choice supplied during step-up cannot replace the
        // preference bound to the original session.
        const reauth = await service.startLogin({
          purpose: "reauth",
          provider: "COGNITO",
          sessionToken: initial.sessionToken,
          rememberMe: !rememberMe,
        });
        transactionHashes.push(hashToken(reauth.state));
        const replaced = await service.completeLogin({
          code: "step-up-code",
          state: reauth.state,
          bindingToken: reauth.bindingToken,
          currentSessionToken: initial.sessionToken,
        });
        assert.notEqual(replaced.sessionToken, initial.sessionToken);
        assert.equal(replaced.rememberMe, rememberMe);
        assert.equal(replaced.expiresAt.getTime(), expectedExpiry);
        assert.equal(
          await service.authenticateSession(initial.sessionToken),
          null,
        );
        const active = await repository.getSession(
          hashToken(replaced.sessionToken),
        );
        assert.ok(active);
        assert.equal(active.remember_me, rememberMe);
        assert.equal(active.expires_at.getTime(), expectedExpiry);

        const replacement = {
          id: randomUUID(),
          tokenHash: hashToken(`s1.${randomToken()}`),
          userId: person.userId,
          identityId: person.identityId,
          refreshTokenEnc: "encrypted-test-token",
          accessExpiresAt: new Date(now + 15 * 60_000),
          nativeAuthenticatedAt: new Date(now),
          email: person.email,
          expiresAt: new Date(expectedExpiry),
          rememberMe,
        };
        await assert.rejects(
          repository.createSession(
            { ...replacement, expiresAt: new Date(expectedExpiry + 1) },
            active.id,
          ),
          { code: "INVALID_AUTH" },
        );
        await assert.rejects(
          repository.createSession(
            { ...replacement, rememberMe: !rememberMe },
            active.id,
          ),
          { code: "INVALID_AUTH" },
        );
        assert.equal(
          (await repository.getSession(hashToken(replaced.sessionToken)))
            ?.revoked_at,
          null,
        );
      });
    }

    test("transient provider failures preserve the session and a subsequent request can refresh", async () => {
      const s = await session({ expiredAccess: true });
      const beforeRefresh = await repository.getSession(hashToken(s.token));
      const failing = new AuthService(
        config,
        repository,
        fakeProvider(s, {
          refresh: async () => {
            throw new AuthError("AUTH_UNAVAILABLE", 503);
          },
        }),
      );
      await assert.rejects(failing.authenticateSession(s.token), {
        code: "AUTH_UNAVAILABLE",
        status: 503,
      });
      const afterFailure = await repository.getSession(hashToken(s.token));
      assert.equal(afterFailure?.revoked_at, null);
      assert.equal(
        afterFailure?.refresh_token_enc,
        beforeRefresh?.refresh_token_enc,
      );
      assert.equal(Number(afterFailure?.refresh_generation), 0);
      const recovered = await new AuthService(
        config,
        repository,
        fakeProvider(s),
      ).authenticateSession(s.token);
      assert.equal(recovered?.userId, Number(s.userId));
    });

    test("a rejected provider refresh commits revocation instead of rolling it back", async () => {
      const s = await session({ expiredAccess: true });
      const service = new AuthService(
        config,
        repository,
        fakeProvider(s, {
          refresh: async () => {
            throw new AuthError("INVALID_AUTH", 401);
          },
        }),
      );
      assert.equal(await service.authenticateSession(s.token), null);
      assert.ok((await repository.getSession(hashToken(s.token)))?.revoked_at);
      assert.equal(
        await new AuthService(
          config,
          repository,
          fakeProvider(s),
        ).authenticateSession(s.token),
        null,
      );
    });

    test("expired, revoked, and newly disabled users are denied even with unexpired access tokens", async () => {
      const expired = await session({ expiredSession: true });
      assert.equal(
        await new AuthService(
          config,
          repository,
          fakeProvider(expired),
        ).authenticateSession(expired.token),
        null,
      );
      const revoked = await session();
      await repository.revokeSession(hashToken(revoked.token));
      assert.equal(
        await new AuthService(
          config,
          repository,
          fakeProvider(revoked),
        ).authenticateSession(revoked.token),
        null,
      );
      const disabled = await session();
      const service = new AuthService(
        config,
        repository,
        fakeProvider(disabled),
      );
      assert.ok(await service.authenticateSession(disabled.token));
      await db.query("UPDATE public.users SET is_active=false WHERE id=$1", [
        disabled.userId,
      ]);
      assert.equal(await service.authenticateSession(disabled.token), null);
    });

    test("row-lock contention fails transiently without revoking the session", async () => {
      const s = await session({ expiredAccess: true });
      let refreshes = 0;
      const service = new AuthService(
        config,
        repository,
        fakeProvider(s, {
          refresh: async () => {
            refreshes++;
            return {
              subject: s.subject,
              email: s.email,
              provider: "cognito",
              googleEmailAuthoritative: false,
              authTime: new Date(),
              accessExpiresAt: new Date(Date.now() + 15 * 60_000),
              refreshToken: randomToken(),
            };
          },
        }),
      );
      const holder = await db.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT id FROM public.auth_sessions WHERE id=$1 FOR UPDATE",
          [s.id],
        );
        // PostgreSQL's lock timeout must propagate as an operational failure, not
        // become a 401 or trigger credential fallback. HTTP middleware maps it to503.
        await assert.rejects(service.authenticateSession(s.token), {
          code: "55P03",
        });
        assert.equal(refreshes, 0);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      assert.equal(
        (await repository.getSession(hashToken(s.token)))?.revoked_at,
        null,
      );
      assert.ok(await service.authenticateSession(s.token));
      assert.equal(refreshes, 1);
    });

    test("concurrent callback replay exchanges the authorization code once and creates one session", async () => {
      const person = await identity();
      let exchanges = 0;
      const provider = fakeProvider(person);
      const service = new AuthService(config, repository, {
        ...provider,
        exchange: async (...args) => {
          exchanges++;
          return provider.exchange(...args);
        },
      });
      const start = await service.startLogin({ returnTo: "/app/account" });
      transactionHashes.push(hashToken(start.state));
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          service.completeLogin({
            code: "test-authorization-code",
            state: start.state,
            bindingToken: start.bindingToken,
          }),
        ),
      );
      assert.equal(
        results.filter((result) => result.status === "fulfilled").length,
        1,
      );
      assert.equal(exchanges, 1);
      for (const result of results)
        if (result.status === "rejected")
          assert.equal(result.reason.code, "INVALID_TRANSACTION");
      const count = await db.query(
        "SELECT count(*)::int AS n FROM public.auth_sessions WHERE user_id=$1",
        [person.userId],
      );
      assert.equal(count.rows[0].n, 1);
    });

    test("a verified Google email without authoritative ownership proof does not automatically grant access", async () => {
      const person = await identity();
      const service = new AuthService(
        config,
        repository,
        fakeProvider(person, {
          exchange: async () => ({
            subject: `google-${randomUUID()}`,
            email: person.email,
            provider: "google",
            googleEmailAuthoritative: false,
            authTime: new Date(),
            accessExpiresAt: new Date(Date.now() + 15 * 60_000),
            refreshToken: randomToken(),
          }),
        }),
      );
      const start = await service.startLogin({ provider: "Google" });
      transactionHashes.push(hashToken(start.state));
      await assert.rejects(
        service.completeLogin({
          code: "google-authorization-code",
          state: start.state,
          bindingToken: start.bindingToken,
        }),
        { code: "GOOGLE_VERIFICATION_REQUIRED", status: 403 },
      );
      const count = await db.query(
        "SELECT count(*)::int AS n FROM public.auth_sessions WHERE user_id=$1",
        [person.userId],
      );
      assert.equal(count.rows[0].n, 0);
    });

    test("authoritative first Google login preserves the approved user's permissions, policy, and remembered session", async () => {
      const person = await identity();
      await db.query(
        "INSERT INTO public.dbac_access_grants(user_id,access_level) VALUES ($1,'read')",
        [person.userId],
      );
      const beforeUser = await db.query(
        "SELECT * FROM public.users WHERE id=$1",
        [person.userId],
      );
      const beforeGrant = await db.query(
        "SELECT * FROM public.dbac_access_grants WHERE user_id=$1",
        [person.userId],
      );
      const googleSubject = `google-${randomUUID()}`;
      const tokens: VerifiedTokens = {
        subject: googleSubject,
        email: person.email,
        provider: "google",
        googleEmailAuthoritative: true,
        authTime: new Date(),
        accessExpiresAt: new Date(Date.now() + 15 * 60_000),
        refreshToken: randomToken(),
      };
      const provider = fakeProvider(person, { exchange: async () => tokens });
      const service = new AuthService(config, repository, provider);
      const before = Date.now();
      const start = await service.startLogin({
        provider: "google",
        rememberMe: true,
      });
      transactionHashes.push(hashToken(start.state));
      const result = await service.completeLogin({
        code: "google-code",
        state: start.state,
        bindingToken: start.bindingToken,
      });
      assert.equal(result.userId, Number(person.userId));
      assert.equal(result.provider, "google");
      assert.equal(result.rememberMe, true);
      const saved = await repository.getSession(hashToken(result.sessionToken));
      assert.ok(saved);
      assert.equal(saved.native_authenticated_at, null);
      assert.equal(saved.google_linked, true);
      assert.equal(saved.remember_me, true);
      assert.ok(saved.expires_at.getTime() >= before + 30 * 24 * 60 * 60_000);
      assert.ok(
        saved.expires_at.getTime() <= Date.now() + 30 * 24 * 60 * 60_000,
      );
      const afterUser = await db.query(
        "SELECT * FROM public.users WHERE id=$1",
        [person.userId],
      );
      const afterGrant = await db.query(
        "SELECT * FROM public.dbac_access_grants WHERE user_id=$1",
        [person.userId],
      );
      assert.deepEqual(afterUser.rows, beforeUser.rows);
      assert.deepEqual(afterGrant.rows, beforeGrant.rows);
      assert.equal(
        (await repository.findIdentity(config.issuer, googleSubject))?.user_id,
        person.userId,
      );
      assert.equal(
        (await repository.findIdentity(config.issuer, person.subject))
          ?.provider,
        "cognito",
      );
      // Once linked, the durable subject mapping supports ordinary login without
      // repeating automatic email approval or requiring the provider proof again.
      tokens.googleEmailAuthoritative = false;
      const returning = await service.startLogin({ provider: "google" });
      transactionHashes.push(hashToken(returning.state));
      const second = await service.completeLogin({
        code: "returning-code",
        state: returning.state,
        bindingToken: returning.bindingToken,
      });
      assert.equal(second.userId, Number(person.userId));
      assert.equal(second.rememberMe, false);
    });

    test("automatic Google linking rejects unknown, inactive, legacy, and ambiguous normalized emails without creating or upgrading users", async () => {
      const unknown = `cognito-integration-unknown-${randomUUID()}@example.invalid`;
      await assert.rejects(
        repository.resolveApprovedGoogleIdentity({
          issuer: config.issuer,
          subject: randomUUID(),
          email: unknown,
        }),
        { code: "ACCOUNT_NOT_APPROVED", status: 403 },
      );
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.users WHERE email=$1",
            [unknown],
          )
        ).rows[0].n,
        0,
      );
      for (const change of ["is_active=false", "auth_policy='legacy'"]) {
        const person = await identity();
        await db.query(`UPDATE public.users SET ${change} WHERE id=$1`, [
          person.userId,
        ]);
        const before = await db.query(
          "SELECT * FROM public.users WHERE id=$1",
          [person.userId],
        );
        await assert.rejects(
          repository.resolveApprovedGoogleIdentity({
            issuer: config.issuer,
            subject: randomUUID(),
            email: person.email,
          }),
          { code: "ACCOUNT_NOT_APPROVED", status: 403 },
        );
        assert.deepEqual(
          (
            await db.query("SELECT * FROM public.users WHERE id=$1", [
              person.userId,
            ])
          ).rows,
          before.rows,
        );
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.user_auth_identities WHERE user_id=$1 AND provider='google'",
              [person.userId],
            )
          ).rows[0].n,
          0,
        );
      }
      const duplicate = await identity();
      // Case-sensitive database uniqueness permits this legacy duplicate. Even an
      // inactive second row must block arbitrary selection by normalized email.
      const other = await db.query(
        "INSERT INTO public.users(email,password_hash,role,is_active,auth_policy) VALUES ($1,NULL,'viewer',false,'legacy') RETURNING id",
        [duplicate.email.toUpperCase()],
      );
      userIds.push(String(other.rows[0].id));
      await assert.rejects(
        repository.resolveApprovedGoogleIdentity({
          issuer: config.issuer,
          subject: randomUUID(),
          email: duplicate.email,
        }),
        { code: "ACCOUNT_NOT_APPROVED", status: 403 },
      );
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.user_auth_identities WHERE user_id=$1 AND provider='google'",
            [duplicate.userId],
          )
        ).rows[0].n,
        0,
      );
    });

    test("automatic Google linking matches only exact normalized email, not domain, aliases, or plus-address variants", async () => {
      const person = await identity();
      const normalized = await repository.resolveApprovedGoogleIdentity({
        issuer: config.issuer,
        subject: `google-${randomUUID()}`,
        email: `  ${person.email.toUpperCase()}  `,
      });
      assert.equal(normalized.user_id, person.userId);
      assert.equal(normalized.verified_email, person.email);
      const [local, domain] = person.email.split("@");
      for (const email of [
        `${local}+alias@${domain}`,
        `other-${local}@${domain}`,
        `${local}@different.invalid`,
      ]) {
        await assert.rejects(
          repository.resolveApprovedGoogleIdentity({
            issuer: config.issuer,
            subject: randomUUID(),
            email,
          }),
          { code: "ACCOUNT_NOT_APPROVED" },
        );
      }
    });

    test("concurrent first Google linking is idempotent for one subject and refuses different subjects for one approved user", async () => {
      const person = await identity();
      const subject = `google-${randomUUID()}`;
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          repository.resolveApprovedGoogleIdentity({
            issuer: config.issuer,
            subject,
            email: person.email,
          }),
        ),
      );
      assert.equal(new Set(results.map((row) => row.id)).size, 1);
      assert.equal(results[0].user_id, person.userId);
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.user_auth_identities WHERE user_id=$1 AND provider='google'",
            [person.userId],
          )
        ).rows[0].n,
        1,
      );
      const second = await identity();
      const subjects = [`google-${randomUUID()}`, `google-${randomUUID()}`];
      const races = await Promise.allSettled(
        subjects.map((candidate) =>
          repository.resolveApprovedGoogleIdentity({
            issuer: config.issuer,
            subject: candidate,
            email: second.email,
          }),
        ),
      );
      assert.equal(
        races.filter((result) => result.status === "fulfilled").length,
        1,
      );
      const rejected = races.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      assert.equal(rejected?.reason.code, "IDENTITY_CONFLICT");
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.user_auth_identities WHERE user_id=$1 AND provider='google'",
            [second.userId],
          )
        ).rows[0].n,
        1,
      );
    });

    test("automatic Google linking cannot reassign a linked subject or overwrite a native identity", async () => {
      const first = await identity();
      const second = await identity();
      const subject = `google-${randomUUID()}`;
      await repository.resolveApprovedGoogleIdentity({
        issuer: config.issuer,
        subject,
        email: first.email,
      });
      await assert.rejects(
        repository.resolveApprovedGoogleIdentity({
          issuer: config.issuer,
          subject,
          email: second.email,
        }),
        { code: "IDENTITY_CONFLICT", status: 409 },
      );
      assert.equal(
        (await repository.findIdentity(config.issuer, subject))?.user_id,
        first.userId,
      );
      await assert.rejects(
        repository.resolveApprovedGoogleIdentity({
          issuer: config.issuer,
          subject: second.subject,
          email: second.email,
        }),
        { code: "IDENTITY_CONFLICT", status: 409 },
      );
      assert.equal(
        (await repository.findIdentity(config.issuer, second.subject))
          ?.provider,
        "cognito",
      );
    });

    test("Google linking requires a live, recently native-authenticated session and prevents identity reassignment", async () => {
      const first = await session();
      const second = await session();
      const googleSubject = `google-${randomUUID()}`;
      await repository.linkGoogleIdentity({
        issuer: config.issuer,
        subject: googleSubject,
        email: first.email,
        userId: first.userId,
        sessionId: first.id,
      });
      assert.equal(
        (await repository.getSession(hashToken(first.token)))?.google_linked,
        true,
      );
      await assert.rejects(
        repository.linkGoogleIdentity({
          issuer: config.issuer,
          subject: googleSubject,
          email: second.email,
          userId: second.userId,
          sessionId: second.id,
        }),
        { code: "IDENTITY_CONFLICT" },
      );
      await repository.revokeSession(hashToken(second.token));
      await assert.rejects(
        repository.linkGoogleIdentity({
          issuer: config.issuer,
          subject: `google-${randomUUID()}`,
          email: second.email,
          userId: second.userId,
          sessionId: second.id,
        }),
        { code: "REAUTH_REQUIRED" },
      );
      const linked = await repository.findIdentity(
        config.issuer,
        googleSubject,
      );
      assert.equal(linked?.user_id, first.userId);
    });
  },
);
