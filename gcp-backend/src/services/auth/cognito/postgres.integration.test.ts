import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import {
  CognitoAuthRepository,
  type NativeTransactionRecord,
  type NativeTransactionWriter,
} from "../../../repositories/cognitoAuth.repo";
import type { CognitoClient, VerifiedTokens } from "./client";
import type { CognitoConfig } from "./config";
import { decryptSecret, encryptSecret, hashToken, randomToken } from "./crypto";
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
    const nativeTransactionHashes: string[] = [];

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
        "SELECT to_regclass('public.auth_sessions') AS sessions, to_regclass('public.auth_transactions') AS transactions, to_regclass('public.auth_native_transactions') AS native_transactions",
      );
      assert.ok(
        migrated.rows[0].sessions &&
          migrated.rows[0].transactions &&
          migrated.rows[0].native_transactions,
        "Run migrations 0070 through 0072 on this isolated database first",
      );
    });

    after(async () => {
      if (!db) return;
      try {
        if (nativeTransactionHashes.length)
          await db.query(
            "DELETE FROM public.auth_native_transactions WHERE transaction_hash=ANY($1::text[])",
            [nativeTransactionHashes],
          );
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

    async function nativeHarness(nativeRepository = repository) {
      const person = await identity();
      let now = Date.now();
      let responses = 0;
      const revoked: string[] = [];
      const tokens = (): VerifiedTokens => ({
        subject: person.subject,
        email: person.email,
        provider: "cognito",
        googleEmailAuthoritative: false,
        authTime: new Date(now),
        accessExpiresAt: new Date(now + 15 * 60_000),
        refreshToken: randomToken(),
      });
      const provider = fakeProvider(person, {
        initiatePassword: async () => ({
          type: "challenge",
          challenge: "EMAIL_OTP",
          username: person.subject,
          session: "private-native-provider-session",
          deliveryDestination: "a***@e***.invalid",
        }),
        respondNativeChallenge: async () => {
          responses++;
          return { type: "authenticated", tokens: tokens() };
        },
        refresh: async () => tokens(),
        revoke: async (token) => {
          revoked.push(token);
        },
      });
      const service = new AuthService(
        config,
        nativeRepository,
        provider,
        () => now,
      );
      const begin = async (
        options: Partial<Parameters<AuthService["beginNativeLogin"]>[0]> = {},
      ) => {
        const start = await service.beginNativeLogin({
          email: person.email,
          password: "NativeTestPassword1!",
          ...options,
        });
        nativeTransactionHashes.push(hashToken(start.transactionId));
        return start;
      };
      return {
        person,
        provider,
        service,
        begin,
        tokens,
        revoked,
        responses: () => responses,
        now: () => now,
        advance: (milliseconds: number) => {
          now += milliseconds;
        },
      };
    }

    async function nativeTransaction(transactionId: string) {
      const result = await db.query<NativeTransactionRecord>(
        "SELECT * FROM public.auth_native_transactions WHERE transaction_hash=$1",
        [hashToken(transactionId)],
      );
      assert.equal(result.rowCount, 1);
      return result.rows[0];
    }

    async function sessionCounts(userId: string) {
      const result = await db.query<{ total: number; active: number }>(
        `SELECT count(*)::int AS total,
          (count(*) FILTER (WHERE revoked_at IS NULL))::int AS active
          FROM public.auth_sessions WHERE user_id=$1`,
        [userId],
      );
      return result.rows[0];
    }

    for (const rememberMe of [false, true]) {
      test(`native ${rememberMe ? "remembered thirty-day" : "ordinary seven-day"} login and reauthentication preserve the persisted preference and absolute deadline`, async () => {
        const h = await nativeHarness();
        const start = await h.begin({ rememberMe });
        const pending = await nativeTransaction(start.transactionId);
        assert.equal(pending.remember_me, rememberMe);
        assert.equal(
          pending.browser_binding_hash,
          hashToken(start.bindingToken),
        );
        assert.deepEqual(await sessionCounts(h.person.userId), {
          total: 0,
          active: 0,
        });
        for (const secret of [
          "NativeTestPassword1!",
          "private-native-provider-session",
          start.transactionId,
          start.bindingToken,
        ])
          assert.ok(!JSON.stringify(pending).includes(secret));

        h.advance(1_000);
        const initial = await h.service.continueNativeLogin({
          ...start,
          code: "123456",
        });
        assert.equal(initial.type, "authenticated");
        if (initial.type !== "authenticated")
          throw new Error("Expected completed native login");
        const expectedExpiry =
          h.now() + (rememberMe ? 30 : 7) * 24 * 60 * 60_000;
        assert.equal(initial.rememberMe, rememberMe);
        assert.equal(initial.expiresAt.getTime(), expectedExpiry);
        const original = await repository.getSession(
          hashToken(initial.sessionToken),
        );
        assert.ok(original);
        assert.equal(original.remember_me, rememberMe);
        assert.equal(original.expires_at.getTime(), expectedExpiry);
        assert.ok((await nativeTransaction(start.transactionId)).consumed_at);
        const previousRefresh = decryptSecret(
          original.refresh_token_enc,
          `session:${hashToken(initial.sessionToken)}`,
          config,
        );

        h.advance(60_000);
        const reauth = await h.begin({
          purpose: "reauth",
          currentSessionToken: initial.sessionToken,
          rememberMe: !rememberMe,
        });
        const bound = await nativeTransaction(reauth.transactionId);
        assert.equal(bound.bound_user_id, h.person.userId);
        assert.equal(bound.bound_session_id, original.id);
        assert.equal(bound.remember_me, rememberMe);
        const replacement = await h.service.continueNativeLogin({
          ...reauth,
          code: "123456",
          currentSessionToken: initial.sessionToken,
        });
        assert.equal(replacement.type, "authenticated");
        if (replacement.type !== "authenticated")
          throw new Error("Expected completed reauthentication");
        assert.notEqual(replacement.sessionToken, initial.sessionToken);
        assert.equal(replacement.returnTo, "/app/account");
        assert.equal(replacement.rememberMe, rememberMe);
        assert.equal(replacement.expiresAt.getTime(), expectedExpiry);
        assert.ok(
          (await repository.getSession(hashToken(initial.sessionToken)))
            ?.revoked_at,
        );
        assert.equal(
          await h.service.authenticateSession(initial.sessionToken),
          null,
        );
        const active = await repository.getSession(
          hashToken(replacement.sessionToken),
        );
        assert.ok(active);
        assert.equal(active.remember_me, rememberMe);
        assert.equal(active.expires_at.getTime(), expectedExpiry);
        assert.equal(active.native_authenticated_at?.getTime(), h.now());
        assert.deepEqual(await sessionCounts(h.person.userId), {
          total: 2,
          active: 1,
        });
        assert.ok((await nativeTransaction(reauth.transactionId)).consumed_at);
        assert.ok(h.revoked.includes(previousRefresh));
      });
    }

    test("native wrong-code counters commit through the fifth attempt while transient failures preserve the challenge for retry", async () => {
      const h = await nativeHarness();
      const complete = h.provider.respondNativeChallenge!;
      const start = await h.begin();
      let rejectedCodes = 0;
      h.provider.respondNativeChallenge = async () => {
        rejectedCodes++;
        throw new AuthError("INVALID_CODE", 400);
      };
      for (let attempt = 1; attempt <= 5; attempt++) {
        await assert.rejects(
          h.service.continueNativeLogin({ ...start, code: "123456" }),
          { code: attempt === 5 ? "CHALLENGE_EXPIRED" : "INVALID_CODE" },
        );
        const stored = await nativeTransaction(start.transactionId);
        assert.equal(stored.attempts, attempt);
        assert.equal(Boolean(stored.consumed_at), attempt === 5);
      }
      await assert.rejects(
        h.service.continueNativeLogin({ ...start, code: "123456" }),
        { code: "CHALLENGE_EXPIRED" },
      );
      assert.equal(rejectedCodes, 5);
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 0,
        active: 0,
      });

      const retry = await h.begin();
      const beforeFailure = await nativeTransaction(retry.transactionId);
      for (const error of [
        new AuthError("AUTH_UNAVAILABLE", 503),
        new AuthError("RATE_LIMITED", 429),
      ]) {
        h.provider.respondNativeChallenge = async () => {
          throw error;
        };
        await assert.rejects(
          h.service.continueNativeLogin({ ...retry, code: "123456" }),
          { code: error.code, status: error.status },
        );
        assert.deepEqual(
          await nativeTransaction(retry.transactionId),
          beforeFailure,
        );
        assert.deepEqual(await sessionCounts(h.person.userId), {
          total: 0,
          active: 0,
        });
      }
      h.provider.respondNativeChallenge = complete;
      assert.equal(
        (await h.service.continueNativeLogin({ ...retry, code: "123456" }))
          .type,
        "authenticated",
      );
      assert.equal((await nativeTransaction(retry.transactionId)).attempts, 0);
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 1,
        active: 1,
      });
    });

    test("simultaneous native challenge submissions in separate workers call the provider once and commit one session", async () => {
      const h = await nativeHarness();
      const complete = h.provider.respondNativeChallenge!;
      h.provider.respondNativeChallenge = async (input) => {
        // Hold the real PostgreSQL row lock while another worker submits the same code.
        await new Promise((resolve) => setTimeout(resolve, 100));
        return complete(input);
      };
      const start = await h.begin();
      const results = await Promise.allSettled(
        Array.from({ length: 2 }, () =>
          new AuthService(
            config,
            repository,
            h.provider,
            h.now,
          ).continueNativeLogin({ ...start, code: "123456" }),
        ),
      );
      assert.equal(
        results.filter((result) => result.status === "fulfilled").length,
        1,
      );
      assert.equal(h.responses(), 1);
      const denied = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      assert.equal(denied?.reason.code, "CHALLENGE_EXPIRED");
      assert.ok((await nativeTransaction(start.transactionId)).consumed_at);
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 1,
        active: 1,
      });
    });

    test("native first-password setup advances the stored transaction to email OTP without creating an early session", async () => {
      const h = await nativeHarness();
      h.provider.initiatePassword = async () => ({
        type: "challenge",
        challenge: "NEW_PASSWORD_REQUIRED",
        username: h.person.subject,
        session: "private-first-password-session",
      });
      const start = await h.begin({ rememberMe: true });
      const pending = await nativeTransaction(start.transactionId);
      assert.equal(start.challenge, "NEW_PASSWORD_REQUIRED");
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 0,
        active: 0,
      });
      h.advance(60_000);
      h.provider.respondNativeChallenge = async (input) => {
        assert.equal(input.challenge, "NEW_PASSWORD_REQUIRED");
        assert.equal(input.session, "private-first-password-session");
        assert.equal(input.newPassword, "ReplacementTestPassword1!");
        assert.equal(input.code, undefined);
        return {
          type: "challenge",
          challenge: "EMAIL_OTP",
          username: h.person.subject,
          session: "private-new-email-session",
          deliveryDestination: "a***@e***.invalid",
        };
      };
      const next = await h.service.continueNativeLogin({
        ...start,
        newPassword: "ReplacementTestPassword1!",
      });
      assert.equal(next.type, "challenge");
      if (next.type !== "challenge")
        throw new Error("Email verification must remain required");
      assert.equal(next.challenge, "EMAIL_OTP");
      assert.equal(next.transactionId, start.transactionId);
      assert.equal(next.bindingToken, start.bindingToken);
      assert.equal(next.expiresAt.getTime(), start.expiresAt.getTime());
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 0,
        active: 0,
      });
      const advanced = await nativeTransaction(start.transactionId);
      assert.equal(advanced.challenge, "EMAIL_OTP");
      assert.equal(advanced.consumed_at, null);
      assert.equal(advanced.remember_me, true);
      assert.equal(advanced.browser_binding_hash, pending.browser_binding_hash);
      assert.equal(advanced.expires_at.getTime(), pending.expires_at.getTime());
      assert.notEqual(
        advanced.challenge_payload_enc,
        pending.challenge_payload_enc,
      );
      assert.ok(
        !JSON.stringify(advanced).includes("ReplacementTestPassword1!"),
      );
      const payload = JSON.parse(
        decryptSecret(
          advanced.challenge_payload_enc,
          `native:${hashToken(start.transactionId)}`,
          config,
        ),
      );
      assert.equal(payload.session, "private-new-email-session");
      assert.equal(payload.email, h.person.email);
      h.provider.respondNativeChallenge = async (input) => {
        assert.equal(input.challenge, "EMAIL_OTP");
        assert.equal(input.session, "private-new-email-session");
        assert.equal(input.code, "123456");
        assert.equal(input.newPassword, undefined);
        return { type: "authenticated", tokens: h.tokens() };
      };
      assert.equal(
        (await h.service.continueNativeLogin({ ...start, code: "123456" }))
          .type,
        "authenticated",
      );
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 1,
        active: 1,
      });
      assert.ok((await nativeTransaction(start.transactionId)).consumed_at);
    });

    test("native browser mismatch, cancellation and persisted expiry deny completion without contacting Cognito", async () => {
      const h = await nativeHarness();
      const start = await h.begin();
      const original = await nativeTransaction(start.transactionId);
      const otherBrowser = { ...start, bindingToken: randomToken() };
      await assert.rejects(
        h.service.continueNativeLogin({ ...otherBrowser, code: "123456" }),
        { code: "CHALLENGE_EXPIRED" },
      );
      await h.service.cancelNativeLogin(otherBrowser);
      assert.deepEqual(await nativeTransaction(start.transactionId), original);
      await h.service.cancelNativeLogin(start);
      await h.service.cancelNativeLogin(start);
      assert.ok((await nativeTransaction(start.transactionId)).consumed_at);
      await assert.rejects(
        h.service.continueNativeLogin({ ...start, code: "123456" }),
        { code: "CHALLENGE_EXPIRED" },
      );

      const expired = await h.begin();
      await db.query(
        "UPDATE public.auth_native_transactions SET created_at=now()-interval '6 minutes',expires_at=now()-interval '1 minute' WHERE transaction_hash=$1",
        [hashToken(expired.transactionId)],
      );
      assert.ok(
        (await nativeTransaction(expired.transactionId)).expires_at.getTime() <
          h.now(),
      );
      await assert.rejects(
        h.service.continueNativeLogin({ ...expired, code: "123456" }),
        { code: "CHALLENGE_EXPIRED" },
      );
      assert.equal(h.responses(), 0);
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 0,
        active: 0,
      });
    });

    test("native reauthentication rejects a different session for the same account and does not revoke either valid session", async () => {
      const h = await nativeHarness();
      const first = await h.service.continueNativeLogin({
        ...(await h.begin()),
        code: "123456",
      });
      const second = await h.service.continueNativeLogin({
        ...(await h.begin()),
        code: "123456",
      });
      assert.equal(first.type, "authenticated");
      assert.equal(second.type, "authenticated");
      if (first.type !== "authenticated" || second.type !== "authenticated")
        throw new Error("Expected initial sessions");
      const beforeResponses = h.responses();
      for (const currentSessionToken of [undefined, second.sessionToken]) {
        const reauth = await h.begin({
          purpose: "reauth",
          currentSessionToken: first.sessionToken,
        });
        await assert.rejects(
          h.service.continueNativeLogin({
            ...reauth,
            code: "123456",
            currentSessionToken,
          }),
          { code: "REAUTH_REQUIRED", status: 403 },
        );
        assert.ok((await nativeTransaction(reauth.transactionId)).consumed_at);
        assert.equal(
          (await repository.getSession(hashToken(first.sessionToken)))
            ?.revoked_at,
          null,
        );
        assert.equal(
          (await repository.getSession(hashToken(second.sessionToken)))
            ?.revoked_at,
          null,
        );
        assert.deepEqual(await sessionCounts(h.person.userId), {
          total: 2,
          active: 2,
        });
      }
      assert.equal(h.responses(), beforeResponses);
    });

    test("a failure after native session writes rolls back challenge consumption, insertion and old-session revocation together", async () => {
      let failNextCompletion = false;
      class FailAfterSessionWriteRepository extends CognitoAuthRepository {
        override withLockedNativeTransaction<T>(
          transactionHash: string,
          bindingHash: string,
          operation: (
            record: NativeTransactionRecord | null,
            writer: NativeTransactionWriter,
          ) => Promise<T>,
        ): Promise<T> {
          return super.withLockedNativeTransaction(
            transactionHash,
            bindingHash,
            (record, writer) =>
              operation(record, {
                ...writer,
                finish: async (...args) => {
                  const prior = await writer.finish(...args);
                  if (failNextCompletion) {
                    failNextCompletion = false;
                    // Fail after all real SQL writes but before the transaction commits.
                    throw new AuthError("AUTH_UNAVAILABLE", 503);
                  }
                  return prior;
                },
              }),
          );
        }
      }
      const h = await nativeHarness(new FailAfterSessionWriteRepository(db));
      const initial = await h.service.continueNativeLogin({
        ...(await h.begin({ rememberMe: true })),
        code: "123456",
      });
      assert.equal(initial.type, "authenticated");
      if (initial.type !== "authenticated")
        throw new Error("Expected initial session");
      const original = await repository.getSession(
        hashToken(initial.sessionToken),
      );
      assert.ok(original);
      const previousRefresh = decryptSecret(
        original.refresh_token_enc,
        `session:${hashToken(initial.sessionToken)}`,
        config,
      );
      h.advance(60_000);
      const reauth = await h.begin({
        purpose: "reauth",
        currentSessionToken: initial.sessionToken,
        rememberMe: false,
      });
      const beforeFailure = await nativeTransaction(reauth.transactionId);
      failNextCompletion = true;
      await assert.rejects(
        h.service.continueNativeLogin({
          ...reauth,
          code: "123456",
          currentSessionToken: initial.sessionToken,
        }),
        { code: "AUTH_UNAVAILABLE", status: 503 },
      );
      assert.deepEqual(
        await nativeTransaction(reauth.transactionId),
        beforeFailure,
      );
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 1,
        active: 1,
      });
      assert.equal(
        (await repository.getSession(hashToken(initial.sessionToken)))
          ?.revoked_at,
        null,
      );
      assert.equal(
        h.revoked.length,
        1,
        "New provider credentials are revoked after a failed commit",
      );
      assert.ok(
        !h.revoked.includes(previousRefresh),
        "The still-valid original provider credentials must survive rollback",
      );

      const retried = await h.service.continueNativeLogin({
        ...reauth,
        code: "123456",
        currentSessionToken: initial.sessionToken,
      });
      assert.equal(retried.type, "authenticated");
      if (retried.type !== "authenticated")
        throw new Error("Expected completed reauthentication");
      assert.equal(retried.rememberMe, true);
      assert.equal(retried.expiresAt.getTime(), initial.expiresAt.getTime());
      assert.ok((await nativeTransaction(reauth.transactionId)).consumed_at);
      assert.ok(
        (await repository.getSession(hashToken(initial.sessionToken)))
          ?.revoked_at,
      );
      assert.deepEqual(await sessionCounts(h.person.userId), {
        total: 2,
        active: 1,
      });
      assert.ok(h.revoked.includes(previousRefresh));
    });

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
