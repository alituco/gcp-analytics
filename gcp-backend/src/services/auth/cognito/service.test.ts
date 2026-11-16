import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type {
  AuthRepository,
  IdentityRecord,
  NewSession,
  SessionRecord,
  TransactionRecord,
  NativeTransactionRecord,
} from "../../../repositories/cognitoAuth.repo";
import type { CognitoClient, VerifiedTokens } from "./client";
import type { CognitoConfig } from "./config";
import {
  decryptSecret,
  encryptSecret,
  hashToken,
  pkceChallenge,
  randomToken,
} from "./crypto";
import { AuthService } from "./service";
import { AuthError } from "./errors";

function harness() {
  let now = Date.now();
  const config: CognitoConfig = {
    mode: "hybrid",
    region: "us-west-2",
    poolId: "us-west-2_test",
    issuer: "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_test",
    clientId: "test-client",
    clientSecret: "test-secret",
    domain: "https://example.auth.us-west-2.amazoncognito.com",
    callbackUrl: "http://localhost:3010/api/auth/cognito/callback",
    logoutUrl: "http://localhost:3010/",
    publicOrigin: "http://localhost:3010",
    encryptionKey: randomBytes(32),
    encryptionKeyVersion: "v1",
  };
  const identity: IdentityRecord = {
    id: "10",
    user_id: "20",
    issuer: config.issuer,
    subject: "native-subject",
    provider: "cognito",
    verified_email: "alice@example.com",
    email: "alice@example.com",
    is_active: true,
    auth_policy: "cognito",
  };
  const tokens: VerifiedTokens = {
    subject: identity.subject,
    email: identity.email,
    provider: "cognito",
    googleEmailAuthoritative: false,
    authTime: new Date(now),
    accessExpiresAt: new Date(now + 15 * 60_000),
    refreshToken: "private-refresh",
  };
  const rows = new Map<string, SessionRecord>();
  const transactions = new Map<string, TransactionRecord>();
  const nativeTransactions = new Map<string, NativeTransactionRecord>();
  const nativeLocks = new Map<string, Promise<void>>();
  const identities = new Map<string, IdentityRecord>([
    [identity.subject, identity],
  ]);
  const revoked: string[] = [];
  let exchanges = 0;
  let automaticLinks = 0;
  const nativeMigration = {
    calls: 0,
    resolve: async (_input: {
      issuer: string;
      subject: string;
      email: string;
      migrationId: string;
    }): Promise<IdentityRecord> => {
      void _input;
      throw new AuthError("ACCOUNT_NOT_APPROVED", 403);
    },
  };
  const client: CognitoClient = {
    exchange: async () => {
      exchanges++;
      return { ...tokens };
    },
    refresh: async () => ({ ...tokens }),
    revoke: async (value) => {
      revoked.push(value);
    },
  };
  const repository: AuthRepository = {
    saveNativeTransaction: async (transaction) => {
      nativeTransactions.set(transaction.transaction_hash, { ...transaction });
    },
    withLockedNativeTransaction: async (hash, binding, operation) => {
      const priorLock = nativeLocks.get(hash) ?? Promise.resolve();
      let release!: () => void;
      const thisLock = new Promise<void>((resolve) => {
        release = resolve;
      });
      nativeLocks.set(
        hash,
        priorLock.then(() => thisLock),
      );
      await priorLock;
      const row = nativeTransactions.get(hash);
      const tx = row?.browser_binding_hash === binding ? row : null;
      const original = tx ? { ...tx } : null;
      const identitiesBefore = new Map(
        [...identities].map(([key, value]) => [key, { ...value }]),
      );
      const sessionsBefore = new Map(
        [...rows].map(([key, value]) => [key, { ...value }]),
      );
      const accountBefore = { ...identity };
      try {
        return await operation(tx, {
          getSession: (tokenHash) => repository.getSession(tokenHash),
          findIdentity: (issuer, subject) =>
            repository.findIdentity(issuer, subject),
          resolveNativeMigrationIdentity: async (input) => {
            nativeMigration.calls++;
            return nativeMigration.resolve(input);
          },
          failAttempt: async () => {
            if (!tx) throw new Error("missing transaction");
            tx.attempts++;
            if (tx.attempts >= 5) tx.consumed_at = new Date(now);
            return tx.attempts;
          },
          advance: async (challenge, payload, destination) => {
            if (!tx) throw new Error("missing transaction");
            tx.challenge = challenge;
            tx.challenge_payload_enc = payload;
            tx.delivery_destination = destination ?? null;
          },
          consume: async () => {
            if (tx) tx.consumed_at = new Date(now);
          },
          finish: async (value, replacingId) => {
            if (!tx || tx.consumed_at || tx.expires_at.getTime() <= now)
              throw new AuthError("CHALLENGE_EXPIRED", 400);
            tx.consumed_at = new Date(now);
            return repository.createSession(value, replacingId);
          },
        });
      } catch (error) {
        if (original) nativeTransactions.set(hash, original);
        identities.clear();
        for (const [key, value] of identitiesBefore) identities.set(key, value);
        rows.clear();
        for (const [key, value] of sessionsBefore) rows.set(key, value);
        Object.assign(identity, accountBefore);
        throw error;
      } finally {
        release();
      }
    },
    saveTransaction: async (transaction) => {
      transactions.set(transaction.state_hash, { ...transaction });
    },
    consumeTransaction: async (state, binding) => {
      const tx = transactions.get(state);
      if (
        !tx ||
        tx.consumed_at ||
        tx.browser_binding_hash !== binding ||
        tx.expires_at.getTime() <= now
      )
        return null;
      tx.consumed_at = new Date(now);
      return tx;
    },
    getSession: async (hash) => {
      const row = rows.get(hash);
      return row ? { ...row } : null;
    },
    findIdentity: async (_issuer, subject) => identities.get(subject) ?? null,
    resolveApprovedGoogleIdentity: async (input) => {
      automaticLinks++;
      const mapped = {
        ...identity,
        id: "11",
        subject: input.subject,
        provider: "google" as const,
      };
      identities.set(input.subject, mapped);
      return mapped;
    },
    withApprovedGoogleIdentity: async (input, operation) => {
      const before = new Map(
        [...identities].map(([key, value]) => [key, { ...value }]),
      );
      const accountBefore = { ...identity };
      try {
        const mapped = await repository.resolveApprovedGoogleIdentity(input);
        mapped.auth_policy = "cognito";
        identity.auth_policy = "cognito";
        return await operation(mapped, async (value) => {
          await repository.createSession(value);
        });
      } catch (error) {
        identities.clear();
        for (const [key, value] of before) identities.set(key, value);
        Object.assign(identity, accountBefore);
        throw error;
      }
    },
    createSession: async (value: NewSession, replacingId?: string) => {
      let prior: SessionRecord | null = null;
      if (replacingId) {
        for (const row of rows.values())
          if (row.id === replacingId) {
            prior = { ...row };
            row.revoked_at = new Date(now);
          }
      }
      const selectedIdentity = [...identities.values()].find(
        (mapped) => mapped.id === value.identityId,
      )!;
      rows.set(value.tokenHash, {
        id: value.id,
        token_hash: value.tokenHash,
        user_id: value.userId,
        identity_id: value.identityId,
        refresh_token_enc: value.refreshTokenEnc,
        access_expires_at: value.accessExpiresAt,
        expires_at: value.expiresAt,
        native_authenticated_at: value.nativeAuthenticatedAt,
        refresh_generation: "0",
        created_at: new Date(now),
        revoked_at: null,
        issuer: config.issuer,
        subject: selectedIdentity.subject,
        provider: selectedIdentity.provider,
        email: identity.email,
        is_active: true,
        auth_policy: "cognito",
        google_linked: [...identities.values()].some(
          (mapped) =>
            mapped.user_id === value.userId && mapped.provider === "google",
        ),
        remember_me: value.rememberMe === true,
      });
      return prior;
    },
    revokeSession: async (hash) => {
      const row = rows.get(hash);
      if (row) row.revoked_at = new Date(now);
      return row ?? null;
    },
    withLockedSession: async (hash, callback) => {
      const row = rows.get(hash) ?? null;
      return callback(row, {
        refresh: async (value, expiry) => {
          if (row) {
            row.refresh_token_enc = value;
            row.access_expires_at = expiry;
          }
        },
        revoke: async () => {
          if (row) row.revoked_at = new Date(now);
        },
      });
    },
    linkGoogleIdentity: async (input) => {
      identities.set(input.subject, {
        ...identity,
        id: "11",
        subject: input.subject,
        provider: "google",
      });
    },
  };
  const service = new AuthService(config, repository, client, () => now);
  async function login(rememberMe = false) {
    const start = await service.startLogin({ rememberMe });
    return service.completeLogin({
      code: "code",
      state: start.state,
      bindingToken: start.bindingToken,
    });
  }
  return {
    config,
    identity,
    tokens,
    rows,
    transactions,
    nativeTransactions,
    nativeMigration,
    identities,
    revoked,
    client,
    repository,
    service,
    login,
    exchanges: () => exchanges,
    automaticLinks: () => automaticLinks,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    now: () => now,
  };
}

test("native login sends PKCE/state/nonce and prompt=login, storing no plaintext verifier", async () => {
  const h = harness();
  const start = await h.service.startLogin({ returnTo: "/app/account" });
  const url = new URL(start.authorizationUrl);
  const tx = h.transactions.get(hashToken(start.state))!;
  const verifier = decryptSecret(
    tx.verifier_enc,
    `transaction:${tx.state_hash}`,
    h.config,
  );
  assert.equal(url.searchParams.get("state"), start.state);
  assert.equal(url.searchParams.get("nonce"), tx.nonce);
  assert.equal(url.searchParams.get("code_challenge"), pkceChallenge(verifier));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("identity_provider"), "COGNITO");
  assert.equal(url.searchParams.get("prompt"), "login");
  assert.ok(!tx.verifier_enc.includes(verifier));
  assert.equal(tx.browser_binding_hash, hashToken(start.bindingToken));
  const ordinaryGoogle = await h.service.startLogin({ provider: "google" });
  assert.equal(
    new URL(ordinaryGoogle.authorizationUrl).searchParams.get("prompt"),
    null,
  );
});

test("wrong browser cannot consume valid state, callback replay cannot exchange again", async () => {
  const h = harness();
  const start = await h.service.startLogin();
  await assert.rejects(
    () =>
      h.service.completeLogin({
        code: "code",
        state: start.state,
        bindingToken: randomToken(),
      }),
    { code: "INVALID_TRANSACTION" },
  );
  assert.equal(h.exchanges(), 0);
  const result = await h.service.completeLogin({
    code: "code",
    state: start.state,
    bindingToken: start.bindingToken,
  });
  assert.match(result.sessionToken, /^s1\./);
  assert.equal(result.userId, 20);
  await assert.rejects(
    () =>
      h.service.completeLogin({
        code: "code",
        state: start.state,
        bindingToken: start.bindingToken,
      }),
    { code: "INVALID_TRANSACTION" },
  );
  assert.equal(h.exchanges(), 1);
});

test("Google linking requires recent native authentication and the exact bound app session", async () => {
  const h = harness();
  const login = await h.login();
  const start = await h.service.beginGoogleLink(login.sessionToken);
  assert.equal(
    new URL(start.authorizationUrl).searchParams.get("prompt"),
    "select_account",
  );
  h.tokens.subject = "google-subject";
  h.tokens.provider = "google";
  await assert.rejects(
    () =>
      h.service.completeLogin({
        code: "code",
        state: start.state,
        bindingToken: start.bindingToken,
        currentSessionToken: `s1.${randomToken()}`,
      }),
    { code: "INVALID_TRANSACTION" },
  );
  assert.equal(h.exchanges(), 1);
  h.advance(6 * 60_000);
  await assert.rejects(() => h.service.beginGoogleLink(login.sessionToken), {
    code: "REAUTH_REQUIRED",
  });
});

test("verified Google email must match the approved account before linking", async () => {
  const h = harness();
  const login = await h.login();
  h.tokens.subject = "google-subject";
  h.tokens.provider = "google";
  h.tokens.email = "other@example.com";
  const start = await h.service.beginGoogleLink(login.sessionToken);
  await assert.rejects(
    () =>
      h.service.completeLogin({
        code: "code",
        state: start.state,
        bindingToken: start.bindingToken,
        currentSessionToken: login.sessionToken,
      }),
    { code: "ACCOUNT_NOT_APPROVED" },
  );
  assert.equal(h.identities.has("google-subject"), false);
  assert.ok(h.revoked.includes("private-refresh"));
});

test("successful Google linking retains the native session and revokes the unused Google grant", async () => {
  const h = harness();
  const login = await h.login();
  const start = await h.service.beginGoogleLink(login.sessionToken);
  h.tokens.subject = "google-subject";
  h.tokens.provider = "google";
  h.tokens.refreshToken = "google-grant";
  const linked = await h.service.completeLogin({
    code: "code",
    state: start.state,
    bindingToken: start.bindingToken,
    currentSessionToken: login.sessionToken,
  });
  assert.equal(linked.sessionToken, login.sessionToken);
  assert.equal(linked.provider, "cognito");
  assert.equal(h.identities.get("google-subject")?.user_id, "20");
  assert.ok(h.revoked.includes("google-grant"));
});

test("reauthentication rejects stale provider auth_time and another user's native identity", async () => {
  for (const variant of ["stale", "other-user", "google"]) {
    const h = harness();
    const login = await h.login();
    h.advance(6 * 60_000);
    const start = await h.service.beginReauthentication(login.sessionToken);
    if (variant === "other-user") {
      h.identities.set("other-subject", {
        ...h.identity,
        id: "30",
        user_id: "40",
        subject: "other-subject",
      });
      h.tokens.subject = "other-subject";
      h.tokens.authTime = new Date(h.now());
    }
    if (variant === "google") {
      h.tokens.provider = "google";
      h.tokens.authTime = new Date(h.now());
    }
    await assert.rejects(
      () =>
        h.service.completeLogin({
          code: "code",
          state: start.state,
          bindingToken: start.bindingToken,
          currentSessionToken: login.sessionToken,
        }),
      { code: "INVALID_AUTH" },
    );
    assert.equal(h.rows.get(hashToken(login.sessionToken))?.revoked_at, null);
  }
});

test("fresh same-user native reauthentication rotates the opaque session and revokes its predecessor", async () => {
  const h = harness();
  const login = await h.login();
  h.advance(6 * 60_000);
  const start = await h.service.beginReauthentication(login.sessionToken);
  h.tokens.authTime = new Date(h.now());
  h.tokens.refreshToken = "new-native-grant";
  const renewed = await h.service.completeLogin({
    code: "code",
    state: start.state,
    bindingToken: start.bindingToken,
    currentSessionToken: login.sessionToken,
  });
  assert.notEqual(renewed.sessionToken, login.sessionToken);
  assert.equal(await h.service.authenticateSession(login.sessionToken), null);
  assert.equal(
    (await h.service.authenticateSession(renewed.sessionToken))?.userId,
    20,
  );
  assert.ok(h.revoked.includes("private-refresh"));
  assert.ok(!h.revoked.includes("new-native-grant"));
});

test("logout revokes local session even if Cognito is temporarily unavailable", async () => {
  const h = harness();
  const login = await h.login();
  h.client.revoke = async () => {
    throw new Error("unavailable");
  };
  const result = await h.service.revokeSession(login.sessionToken);
  assert.equal(result.providerRevocationPending, true);
  assert.equal(await h.service.authenticateSession(login.sessionToken), null);
  const redirect = new URL(result.logoutUrl);
  assert.equal(redirect.origin, h.config.domain);
  assert.equal(redirect.searchParams.get("logout_uri"), h.config.logoutUrl);
});

test("regular managed login permits a pre-linked Google identity even when launched with the native option", async () => {
  const h = harness();
  h.identities.set("google-subject", {
    ...h.identity,
    id: "11",
    subject: "google-subject",
    provider: "google",
  });
  const start = await h.service.startLogin();
  h.tokens.subject = "google-subject";
  h.tokens.provider = "google";
  const result = await h.service.completeLogin({
    code: "code",
    state: start.state,
    bindingToken: start.bindingToken,
  });
  assert.equal(result.userId, 20);
  assert.equal(result.provider, "google");
  assert.equal(
    h.rows.get(hashToken(result.sessionToken))?.native_authenticated_at,
    null,
  );
});

test("reauthentication revokes the latest refresh token captured while replacing the locked session", async () => {
  const h = harness();
  const login = await h.login();
  h.advance(6 * 60_000);
  const start = await h.service.beginReauthentication(login.sessionToken);
  h.tokens.authTime = new Date(h.now());
  h.tokens.refreshToken = "new-native-grant";
  h.client.exchange = async () => {
    const row = h.rows.get(hashToken(login.sessionToken))!;
    // Emulate another in-flight request rotating the original session after
    // the callback read it but before the callback replaces it under lock.
    row.refresh_token_enc = encryptSecret(
      "latest-old-grant",
      `session:${row.token_hash}`,
      h.config,
    );
    return { ...h.tokens };
  };
  await h.service.completeLogin({
    code: "code",
    state: start.state,
    bindingToken: start.bindingToken,
    currentSessionToken: login.sessionToken,
  });
  assert.ok(h.revoked.includes("latest-old-grant"));
  assert.ok(!h.revoked.includes("private-refresh"));
  assert.ok(!h.revoked.includes("new-native-grant"));
});

test("remembered login gets a fixed 30-day window; other login keeps seven days", async () => {
  for (const rememberMe of [false, true]) {
    const h = harness();
    const began = h.now();
    const login = await h.login(rememberMe);
    const expectedDays = rememberMe ? 30 : 7;
    assert.equal(login.rememberMe, rememberMe);
    assert.equal(
      login.expiresAt.getTime(),
      began + expectedDays * 24 * 60 * 60_000,
    );
    assert.equal(
      h.rows.get(hashToken(login.sessionToken))?.remember_me,
      rememberMe,
    );
    assert.equal(
      (await h.service.authenticateSession(login.sessionToken))?.rememberMe,
      rememberMe,
    );
  }
});

test("remember choice is stored at start and cannot be changed by callback parameters", async () => {
  for (const rememberMe of [false, true]) {
    const h = harness();
    const start = await h.service.startLogin({ rememberMe });
    assert.equal(
      h.transactions.get(hashToken(start.state))?.remember_me,
      rememberMe,
    );
    const callbackInput = {
      code: "code",
      state: start.state,
      bindingToken: start.bindingToken,
      // Unknown input from an HTTP query cannot override server-side OAuth state.
      rememberMe: !rememberMe,
    };
    const login = await h.service.completeLogin(callbackInput);
    assert.equal(login.rememberMe, rememberMe);
    assert.equal(
      login.expiresAt.getTime() - h.now(),
      (rememberMe ? 30 : 7) * 24 * 60 * 60_000,
    );
  }
});

test("only a boolean true opts into persistent login", async () => {
  const h = harness();
  const start = await h.service.startLogin({
    rememberMe: "true" as unknown as boolean,
  });
  assert.equal(h.transactions.get(hashToken(start.state))?.remember_me, false);
});

test("native step-up preserves both the remember choice and original absolute expiry", async () => {
  for (const rememberMe of [false, true]) {
    const h = harness();
    const login = await h.login(rememberMe);
    h.advance(6 * 60_000);
    const start = await h.service.startLogin({
      purpose: "reauth",
      sessionToken: login.sessionToken,
      rememberMe: !rememberMe,
    });
    assert.equal(
      h.transactions.get(hashToken(start.state))?.remember_me,
      rememberMe,
    );
    h.tokens.authTime = new Date(h.now());
    const renewed = await h.service.completeLogin({
      code: "code",
      state: start.state,
      bindingToken: start.bindingToken,
      currentSessionToken: login.sessionToken,
    });
    assert.equal(renewed.rememberMe, rememberMe);
    assert.equal(
      renewed.expiresAt.toISOString(),
      login.expiresAt.toISOString(),
    );
    assert.notEqual(renewed.sessionToken, login.sessionToken);
    assert.equal(
      h.rows.get(hashToken(renewed.sessionToken))?.remember_me,
      rememberMe,
    );
  }
});

test("Google linking retains the current cookie persistence choice and absolute expiry", async () => {
  for (const rememberMe of [false, true]) {
    const h = harness();
    const login = await h.login(rememberMe);
    const start = await h.service.beginGoogleLink(login.sessionToken);
    h.tokens.provider = "google";
    h.tokens.subject = "google-subject";
    const linked = await h.service.completeLogin({
      code: "code",
      state: start.state,
      bindingToken: start.bindingToken,
      currentSessionToken: login.sessionToken,
    });
    assert.equal(linked.rememberMe, rememberMe);
    assert.equal(linked.expiresAt.toISOString(), login.expiresAt.toISOString());
    assert.equal(linked.sessionToken, login.sessionToken);
  }
});

test("refreshing a remembered session never extends its original 30-day deadline", async () => {
  const h = harness();
  const login = await h.login(true);
  h.advance(24 * 60 * 60_000);
  h.tokens.accessExpiresAt = new Date(h.now() + 15 * 60_000);
  h.tokens.refreshToken = "rotated-day-two";
  const refreshed = await h.service.authenticateSession(login.sessionToken);
  assert.equal(refreshed?.rememberMe, true);
  assert.equal(refreshed?.email, "alice@example.com");
  assert.equal(
    refreshed?.expiresAt.toISOString(),
    login.expiresAt.toISOString(),
  );
  assert.equal(
    h.rows.get(hashToken(login.sessionToken))?.expires_at.toISOString(),
    login.expiresAt.toISOString(),
  );
  h.advance(29 * 24 * 60 * 60_000);
  assert.equal(await h.service.authenticateSession(login.sessionToken), null);
});

test("first authoritative Google login resolves the existing approved account and preserves remembered sessions", async () => {
  for (const rememberMe of [false, true]) {
    const h = harness();
    h.tokens.subject = "new-google-subject";
    h.tokens.provider = "google";
    h.tokens.googleEmailAuthoritative = true;
    const started = h.now();
    const login = await h.login(rememberMe);
    assert.equal(h.automaticLinks(), 1);
    assert.equal(login.userId, 20);
    assert.equal(login.provider, "google");
    assert.equal(login.rememberMe, rememberMe);
    assert.equal(
      login.expiresAt.getTime() - started,
      (rememberMe ? 30 : 7) * 24 * 60 * 60_000,
    );
    const session = await h.service.authenticateSession(login.sessionToken);
    assert.equal(session?.userId, 20);
    assert.equal(session?.email, "alice@example.com");
    assert.equal(session?.googleLinked, true);
    assert.equal(session?.nativeAuthenticatedAt, null);
  }
});

test("Google email verification without authoritative ownership proof never looks up account approval", async () => {
  for (const authority of [false, undefined, "true"]) {
    const h = harness();
    h.tokens.subject = "new-google-subject";
    h.tokens.provider = "google";
    h.tokens.googleEmailAuthoritative = authority as unknown as boolean;
    await assert.rejects(() => h.login(), {
      code: "GOOGLE_VERIFICATION_REQUIRED",
      status: 403,
    });
    assert.equal(h.automaticLinks(), 0);
    assert.equal(h.rows.size, 0);
    assert.ok(h.revoked.includes("private-refresh"));
  }
});

test("an existing manually connected Google subject can sign in without automatic-link authority", async () => {
  const h = harness();
  h.identities.set("manual-google-subject", {
    ...h.identity,
    id: "11",
    subject: "manual-google-subject",
    provider: "google",
  });
  h.tokens.subject = "manual-google-subject";
  h.tokens.provider = "google";
  h.tokens.googleEmailAuthoritative = false;
  const login = await h.login();
  assert.equal(login.userId, 20);
  assert.equal(login.provider, "google");
  assert.equal(h.automaticLinks(), 0);
});

test("an existing subject with mismatched account email cannot be moved by the automatic path", async () => {
  const h = harness();
  h.identities.set("existing-google-subject", {
    ...h.identity,
    id: "11",
    subject: "existing-google-subject",
    provider: "google",
    email: "someone-else@example.com",
  });
  h.tokens.subject = "existing-google-subject";
  h.tokens.provider = "google";
  h.tokens.googleEmailAuthoritative = true;
  await assert.rejects(() => h.login(), { code: "ACCOUNT_NOT_APPROVED" });
  assert.equal(h.automaticLinks(), 0);
  assert.equal(h.rows.size, 0);
});

test("native login, manual Google linking, and native reauthentication cannot invoke automatic email linking", async () => {
  const h = harness();
  h.tokens.subject = "unknown-native";
  h.tokens.googleEmailAuthoritative = true;
  await assert.rejects(() => h.login(), { code: "ACCOUNT_NOT_APPROVED" });
  assert.equal(h.automaticLinks(), 0);
  h.tokens.subject = h.identity.subject;
  const login = await h.login();
  const start = await h.service.beginGoogleLink(login.sessionToken);
  h.tokens.subject = "manual-google";
  h.tokens.provider = "google";
  h.tokens.googleEmailAuthoritative = false;
  await h.service.completeLogin({
    code: "code",
    state: start.state,
    bindingToken: start.bindingToken,
    currentSessionToken: login.sessionToken,
  });
  assert.equal(h.automaticLinks(), 0);
  const stepUp = await h.service.beginReauthentication(login.sessionToken);
  h.tokens.googleEmailAuthoritative = true;
  await assert.rejects(
    () =>
      h.service.completeLogin({
        code: "code",
        state: stepUp.state,
        bindingToken: stepUp.bindingToken,
        currentSessionToken: login.sessionToken,
      }),
    { code: "INVALID_AUTH" },
  );
  assert.equal(h.automaticLinks(), 0);
});

test("fresh Google ownership verification is used only for an unknown subject's first login", async () => {
  const h = harness();
  h.tokens.subject = "new-google-subject";
  h.tokens.provider = "google";
  h.tokens.googleEmailAuthoritative = false;
  let proofs = 0;
  h.client.verifyGoogleEmailAuthority = async (tokens) => {
    proofs++;
    assert.equal(tokens.subject, "new-google-subject");
    return true;
  };
  const first = await h.login(true);
  assert.equal(proofs, 1);
  assert.equal(h.automaticLinks(), 1);
  await h.login();
  assert.equal(proofs, 1);
  assert.equal(h.automaticLinks(), 1);
  h.advance(15 * 60_000);
  h.tokens.accessExpiresAt = new Date(h.now() + 15 * 60_000);
  assert.equal(
    (await h.service.authenticateSession(first.sessionToken))?.userId,
    20,
  );
  assert.equal(proofs, 1);
});

test("failed or unavailable current Google proof cannot create mappings or sessions", async () => {
  for (const unavailable of [false, true]) {
    const h = harness();
    h.tokens.subject = "new-google-subject";
    h.tokens.provider = "google";
    h.client.verifyGoogleEmailAuthority = async () => {
      if (unavailable) throw new AuthError("AUTH_UNAVAILABLE", 503);
      return false;
    };
    await assert.rejects(() => h.login(), {
      code: unavailable ? "AUTH_UNAVAILABLE" : "GOOGLE_VERIFICATION_REQUIRED",
    });
    assert.equal(h.automaticLinks(), 0);
    assert.equal(h.rows.size, 0);
    assert.ok(h.revoked.includes("private-refresh"));
  }
});

test("trusted Google mailbox proof still cannot bypass local account approval or identity conflicts", async () => {
  for (const code of ["ACCOUNT_NOT_APPROVED", "IDENTITY_CONFLICT"] as const) {
    const h = harness();
    h.tokens.subject = "new-google-subject";
    h.tokens.provider = "google";
    h.tokens.googleEmailAuthoritative = true;
    h.repository.resolveApprovedGoogleIdentity = async () => {
      throw new AuthError(code, code === "IDENTITY_CONFLICT" ? 409 : 403);
    };
    await assert.rejects(() => h.login(), { code });
    assert.equal(h.rows.size, 0);
    assert.ok(h.revoked.includes("private-refresh"));
  }
});

function nativeHarness() {
  const h = harness();
  let responses = 0;
  h.client.initiatePassword = async () => ({
    type: "challenge",
    challenge: "EMAIL_OTP",
    username: h.identity.subject,
    session: "private-provider-session",
    deliveryDestination: "a***@e***.com",
  });
  h.client.respondNativeChallenge = async () => {
    responses++;
    return { type: "authenticated", tokens: { ...h.tokens } };
  };
  const begin = (
    options: Partial<Parameters<AuthService["beginNativeLogin"]>[0]> = {},
  ) =>
    h.service.beginNativeLogin({
      email: h.identity.email,
      password: "TestPassword1!",
      ...options,
    });
  return { ...h, begin, responses: () => responses };
}

test("native challenges bind the browser and encrypt username, requested email, and provider Session without storing the password", async () => {
  const h = nativeHarness();
  const start = await h.begin({
    rememberMe: true,
    email: "  ALICE@EXAMPLE.COM  ",
  });
  const tx = h.nativeTransactions.get(hashToken(start.transactionId))!;
  assert.equal(start.type, "challenge");
  assert.equal(tx.browser_binding_hash, hashToken(start.bindingToken));
  assert.equal(tx.remember_me, true);
  assert.equal(tx.expires_at.getTime() - tx.created_at.getTime(), 5 * 60_000);
  const stored = JSON.stringify(tx);
  for (const secret of [
    "TestPassword1!",
    h.identity.subject,
    "private-provider-session",
    h.identity.email,
    start.transactionId,
    start.bindingToken,
  ])
    assert.ok(!stored.includes(secret));
  const payload = JSON.parse(
    decryptSecret(
      tx.challenge_payload_enc,
      `native:${hashToken(start.transactionId)}`,
      h.config,
    ),
  );
  assert.equal(payload.username, h.identity.subject);
  assert.equal(payload.email, h.identity.email);
  assert.equal(payload.session, "private-provider-session");
  assert.equal(h.rows.size, 0);
});

test("native email OTP completes a fixed seven or thirty-day session and ignores continuation remember tampering", async () => {
  for (const rememberMe of [false, true]) {
    const h = nativeHarness();
    const start = await h.begin({ rememberMe });
    const input = {
      transactionId: start.transactionId,
      bindingToken: start.bindingToken,
      code: "123456",
      rememberMe: !rememberMe,
    };
    const result = await h.service.continueNativeLogin(input);
    assert.equal(result.type, "authenticated");
    if (result.type !== "authenticated")
      throw new Error("expected authenticated result");
    assert.equal(result.rememberMe, rememberMe);
    assert.equal(
      result.expiresAt.getTime() - h.now(),
      (rememberMe ? 30 : 7) * 24 * 60 * 60_000,
    );
    assert.equal(result.userId, 20);
    assert.ok(
      h.nativeTransactions.get(hashToken(start.transactionId))?.consumed_at,
    );
    assert.equal(h.rows.size, 1);
    assert.equal(h.responses(), 1);
    assert.ok(
      !JSON.stringify([...h.nativeTransactions.values()]).includes("123456"),
    );
  }
});

test("password-only success and new-password success cannot bypass the required email OTP", async () => {
  const immediate = nativeHarness();
  immediate.client.initiatePassword = async () => ({
    type: "authenticated",
    tokens: { ...immediate.tokens },
  });
  await assert.rejects(immediate.begin(), { code: "AUTH_UNAVAILABLE" });
  assert.equal(immediate.nativeTransactions.size, 0);
  assert.equal(immediate.rows.size, 0);
  assert.ok(immediate.revoked.includes("private-refresh"));
  const h = nativeHarness();
  h.client.initiatePassword = async () => ({
    type: "challenge",
    challenge: "NEW_PASSWORD_REQUIRED",
    username: h.identity.subject,
    session: "new-password-session",
  });
  const start = await h.begin();
  await assert.rejects(
    h.service.continueNativeLogin({
      ...start,
      newPassword: "NewTestPassword1!",
    }),
    { code: "INVALID_AUTH" },
  );
  assert.ok(
    h.nativeTransactions.get(hashToken(start.transactionId))?.consumed_at,
  );
  assert.equal(h.rows.size, 0);
  assert.ok(h.revoked.includes("private-refresh"));
});

test("new password advances to email OTP while preserving the original browser binding, email and expiry", async () => {
  const h = nativeHarness();
  h.client.initiatePassword = async () => ({
    type: "challenge",
    challenge: "NEW_PASSWORD_REQUIRED",
    username: h.identity.subject,
    session: "password-session",
  });
  const start = await h.begin({ rememberMe: true });
  h.advance(60_000);
  h.client.respondNativeChallenge = async (input) => {
    assert.equal(input.challenge, "NEW_PASSWORD_REQUIRED");
    assert.equal(input.newPassword, "NewTestPassword1!");
    return {
      type: "challenge",
      challenge: "EMAIL_OTP",
      username: h.identity.subject,
      session: "otp-session",
    };
  };
  const next = await h.service.continueNativeLogin({
    ...start,
    newPassword: "NewTestPassword1!",
  });
  assert.equal(next.type, "challenge");
  assert.equal(next.expiresAt.getTime(), start.expiresAt.getTime());
  assert.equal(h.rows.size, 0);
  const tx = h.nativeTransactions.get(hashToken(start.transactionId))!;
  assert.equal(tx.challenge, "EMAIL_OTP");
  assert.equal(tx.remember_me, true);
  const payload = JSON.parse(
    decryptSecret(
      tx.challenge_payload_enc,
      `native:${hashToken(start.transactionId)}`,
      h.config,
    ),
  );
  assert.equal(payload.email, h.identity.email);
  assert.equal(payload.session, "otp-session");
  assert.ok(!JSON.stringify(tx).includes("NewTestPassword1!"));
  h.client.respondNativeChallenge = async () => ({
    type: "authenticated",
    tokens: { ...h.tokens },
  });
  assert.equal(
    (await h.service.continueNativeLogin({ ...start, code: "123456" })).type,
    "authenticated",
  );
});

test("native challenge wrong-browser, expiration, and cancellation do not reach the provider", async () => {
  const h = nativeHarness();
  const start = await h.begin();
  await assert.rejects(
    h.service.continueNativeLogin({
      ...start,
      bindingToken: randomToken(),
      code: "123456",
    }),
    { code: "CHALLENGE_EXPIRED" },
  );
  await h.service.cancelNativeLogin({ ...start, bindingToken: randomToken() });
  assert.equal(
    h.nativeTransactions.get(hashToken(start.transactionId))?.consumed_at,
    null,
  );
  await h.service.cancelNativeLogin(start);
  await assert.rejects(
    h.service.continueNativeLogin({ ...start, code: "123456" }),
    { code: "CHALLENGE_EXPIRED" },
  );
  const second = await h.begin();
  h.advance(5 * 60_000);
  await assert.rejects(
    h.service.continueNativeLogin({ ...second, code: "123456" }),
    { code: "CHALLENGE_EXPIRED" },
  );
  assert.equal(h.responses(), 0);
});

test("invalid native codes commit attempts and the fifth failure consumes the flow", async () => {
  const h = nativeHarness();
  const start = await h.begin();
  let attempts = 0;
  h.client.respondNativeChallenge = async () => {
    attempts++;
    throw new AuthError("INVALID_CODE", 400);
  };
  for (let i = 1; i <= 5; i++) {
    await assert.rejects(
      h.service.continueNativeLogin({ ...start, code: "123456" }),
      { code: i === 5 ? "CHALLENGE_EXPIRED" : "INVALID_CODE" },
    );
    assert.equal(
      h.nativeTransactions.get(hashToken(start.transactionId))?.attempts,
      i,
    );
  }
  await assert.rejects(
    h.service.continueNativeLogin({ ...start, code: "123456" }),
    { code: "CHALLENGE_EXPIRED" },
  );
  assert.equal(attempts, 5);
  assert.equal(h.rows.size, 0);
});

test("native provider unavailability preserves the challenge and attempt budget for retry", async () => {
  const h = nativeHarness();
  const start = await h.begin();
  h.client.respondNativeChallenge = async () => {
    throw new AuthError("AUTH_UNAVAILABLE", 503);
  };
  await assert.rejects(
    h.service.continueNativeLogin({ ...start, code: "123456" }),
    { code: "AUTH_UNAVAILABLE" },
  );
  const tx = h.nativeTransactions.get(hashToken(start.transactionId))!;
  assert.equal(tx.attempts, 0);
  assert.equal(tx.consumed_at, null);
  h.client.respondNativeChallenge = async () => ({
    type: "authenticated",
    tokens: { ...h.tokens },
  });
  assert.equal(
    (await h.service.continueNativeLogin({ ...start, code: "123456" })).type,
    "authenticated",
  );
});

test("concurrent native completion exchanges a challenge once and creates one session", async () => {
  const h = nativeHarness();
  const start = await h.begin();
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      h.service.continueNativeLogin({ ...start, code: "123456" }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(h.responses(), 1);
  assert.equal(h.rows.size, 1);
});

test("native reauthentication is bound to the original account and session and preserves the deadline and remember choice", async () => {
  const h = nativeHarness();
  const existing = await h.login(true);
  h.advance(60_000);
  h.tokens.authTime = new Date(h.now());
  const start = await h.begin({
    purpose: "reauth",
    rememberMe: false,
    currentSessionToken: existing.sessionToken,
  });
  const result = await h.service.continueNativeLogin({
    ...start,
    code: "123456",
    currentSessionToken: existing.sessionToken,
  });
  assert.equal(result.type, "authenticated");
  if (result.type !== "authenticated") throw new Error("expected session");
  assert.equal(result.rememberMe, true);
  assert.equal(result.expiresAt.getTime(), existing.expiresAt.getTime());
  assert.notEqual(result.sessionToken, existing.sessionToken);
  assert.equal(result.returnTo, "/app/account");
  assert.ok(h.rows.get(hashToken(existing.sessionToken))?.revoked_at);
  assert.ok(h.revoked.includes("private-refresh"));
});

test("native reauthentication cannot switch its bound session or requested account", async () => {
  const h = nativeHarness();
  const existing = await h.login();
  await assert.rejects(
    h.begin({
      purpose: "reauth",
      currentSessionToken: existing.sessionToken,
      email: "other@example.com",
    }),
    { code: "INVALID_AUTH" },
  );
  const start = await h.begin({
    purpose: "reauth",
    currentSessionToken: existing.sessionToken,
  });
  const different = await h.login();
  await assert.rejects(
    h.service.continueNativeLogin({
      ...start,
      code: "123456",
      currentSessionToken: different.sessionToken,
    }),
    { code: "REAUTH_REQUIRED" },
  );
  assert.equal(h.responses(), 0);
  assert.equal(h.rows.size, 2);
});

test("native completion rejects Google tokens, another approved email, stale authentication, and disabled users and revokes unused grants", async () => {
  for (const changed of ["google", "email", "stale", "disabled"]) {
    const h = nativeHarness();
    const start = await h.begin();
    if (changed === "google") h.tokens.provider = "google";
    if (changed === "email") {
      h.tokens.email = "different@example.com";
      h.identity.email = h.tokens.email;
    }
    if (changed === "stale") h.tokens.authTime = new Date(h.now() - 60_000);
    if (changed === "disabled") h.identity.is_active = false;
    await assert.rejects(
      h.service.continueNativeLogin({ ...start, code: "123456" }),
      {
        code: changed === "disabled" ? "ACCOUNT_NOT_APPROVED" : "INVALID_AUTH",
      },
    );
    assert.equal(h.rows.size, 0);
    assert.ok(h.revoked.includes("private-refresh"));
    assert.ok(
      h.nativeTransactions.get(hashToken(start.transactionId))?.consumed_at,
    );
  }
});

test("an OTP response arriving after expiry is rejected and its grant revoked", async () => {
  const h = nativeHarness();
  const start = await h.begin();
  h.client.respondNativeChallenge = async () => {
    h.advance(5 * 60_000);
    return { type: "authenticated", tokens: { ...h.tokens } };
  };
  await assert.rejects(
    h.service.continueNativeLogin({ ...start, code: "123456" }),
    { code: "CHALLENGE_EXPIRED" },
  );
  assert.equal(h.rows.size, 0);
  assert.ok(h.revoked.includes("private-refresh"));
});

function migrationHarness() {
  const h = nativeHarness();
  h.identity.auth_policy = "legacy";
  h.identities.clear();
  h.tokens.legacyMigrationId = "7b6a8cdf-3b49-4ab8-9270-06c3a350fef1";
  h.nativeMigration.resolve = async (input) => {
    assert.equal(input.migrationId, h.tokens.legacyMigrationId);
    assert.equal(input.issuer, h.config.issuer);
    assert.equal(input.email, h.identity.email);
    h.identity.auth_policy = "cognito";
    const mapped = { ...h.identity, subject: input.subject };
    h.identities.set(mapped.subject, mapped);
    return mapped;
  };
  return h;
}

test("historical accounts keep the same application identity with Google-first or native-first migration", async () => {
  for (const order of ["google-first", "native-first"]) {
    const h = migrationHarness();
    const googleLogin = async () => {
      h.tokens.provider = "google";
      h.tokens.subject = "historical-google";
      h.tokens.googleEmailAuthoritative = true;
      const login = await h.login();
      assert.equal(login.userId, 20);
      assert.equal(login.provider, "google");
      assert.equal(
        h.rows.get(hashToken(login.sessionToken))?.native_authenticated_at,
        null,
      );
    };
    if (order === "google-first") {
      await googleLogin();
      assert.equal(h.nativeMigration.calls, 0);
      assert.equal(h.identities.has("native-subject"), false);
    }
    h.tokens.provider = "cognito";
    h.tokens.subject = "native-subject";
    const start = await h.begin();
    assert.equal(h.nativeMigration.calls, 0);
    const native = await h.service.continueNativeLogin({
      ...start,
      code: "123456",
    });
    assert.equal(native.type, "authenticated");
    if (native.type !== "authenticated") throw new Error("expected session");
    assert.equal(native.userId, 20);
    assert.equal(h.nativeMigration.calls, 1);
    assert.equal(h.identity.auth_policy, "cognito");
    if (order === "native-first") await googleLogin();
    assert.equal(h.identities.get("native-subject")?.user_id, "20");
    assert.equal(h.identities.get("historical-google")?.user_id, "20");
    // Once owned, this native subject no longer relies on historical migration
    // eligibility (or the old password after a provider-side password change).
    h.tokens.provider = "cognito";
    h.tokens.subject = "native-subject";
    h.nativeMigration.resolve = async () => {
      throw new Error("must not remigrate");
    };
    const repeat = await h.begin();
    await h.service.continueNativeLogin({ ...repeat, code: "123456" });
    assert.equal(h.nativeMigration.calls, 1);
  }
});

test("an arbitrary unmapped native subject with the same email cannot claim a historical account", async () => {
  for (const path of ["onsite-without-provenance", "managed-with-provenance"]) {
    const h = migrationHarness();
    if (path === "onsite-without-provenance") {
      delete h.tokens.legacyMigrationId;
      const start = await h.begin();
      await assert.rejects(
        h.service.continueNativeLogin({ ...start, code: "123456" }),
        {
          code: "ACCOUNT_NOT_APPROVED",
        },
      );
    } else {
      await assert.rejects(h.login(), { code: "ACCOUNT_NOT_APPROVED" });
    }
    assert.equal(h.nativeMigration.calls, 0);
    assert.equal(h.identities.size, 0);
    assert.equal(h.rows.size, 0);
    assert.equal(h.identity.auth_policy, "legacy");
  }
});

test("migration never begins for password-only success, a failed OTP, cancellation, or expiry", async () => {
  for (const outcome of [
    "password-only",
    "wrong-code",
    "cancelled",
    "expired",
  ]) {
    const h = migrationHarness();
    if (outcome === "password-only") {
      h.client.initiatePassword = async () => ({
        type: "authenticated",
        tokens: h.tokens,
      });
      await assert.rejects(h.begin(), { code: "AUTH_UNAVAILABLE" });
    } else {
      const start = await h.begin();
      if (outcome === "wrong-code") {
        h.client.respondNativeChallenge = async () => {
          throw new AuthError("INVALID_CODE", 400);
        };
      } else if (outcome === "cancelled") {
        await h.service.cancelNativeLogin(start);
      } else h.advance(5 * 60_000);
      await assert.rejects(
        h.service.continueNativeLogin({ ...start, code: "123456" }),
        {
          code: outcome === "wrong-code" ? "INVALID_CODE" : "CHALLENGE_EXPIRED",
        },
      );
    }
    assert.equal(h.nativeMigration.calls, 0);
    assert.equal(h.identities.size, 0);
    assert.equal(h.rows.size, 0);
    assert.equal(h.identity.auth_policy, "legacy");
  }
});

test("native migration and cutover roll back when session creation fails, including nontransient errors", async () => {
  for (const failure of [
    new AuthError("ACCOUNT_NOT_APPROVED", 403),
    new AuthError("AUTH_UNAVAILABLE", 503),
  ]) {
    const h = migrationHarness();
    h.repository.createSession = async () => {
      throw failure;
    };
    const start = await h.begin();
    await assert.rejects(
      h.service.continueNativeLogin({ ...start, code: "123456" }),
      {
        code: failure.code,
      },
    );
    assert.equal(h.nativeMigration.calls, 1);
    assert.equal(h.identities.size, 0);
    assert.equal(h.rows.size, 0);
    assert.equal(h.identity.auth_policy, "legacy");
    assert.equal(
      h.nativeTransactions.get(hashToken(start.transactionId))?.consumed_at,
      null,
    );
    assert.ok(h.revoked.includes("private-refresh"));
  }
});

test("Google migration does not leave a mapping or cutover when session creation fails", async () => {
  const h = migrationHarness();
  h.tokens.provider = "google";
  h.tokens.subject = "historical-google";
  h.tokens.googleEmailAuthoritative = true;
  h.repository.createSession = async () => {
    throw new AuthError("AUTH_UNAVAILABLE", 503);
  };
  await assert.rejects(h.login(), { code: "AUTH_UNAVAILABLE" });
  assert.equal(h.identity.auth_policy, "legacy");
  assert.equal(h.identities.size, 0);
  assert.equal(h.rows.size, 0);
  assert.equal(h.nativeMigration.calls, 0);
  assert.ok(h.revoked.includes("private-refresh"));
});

test("enrollment login requires the server's exact browser-bound approval before provider authentication", async () => {
  const h = nativeHarness();
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const binding = randomToken();
  await assert.rejects(
    () => h.begin({ onboardingId: id, bindingToken: binding }),
    { code: "INVALID_TRANSACTION" },
  );
  let approvals = 0;
  h.repository.prepareEnrollmentLogin = async (input) => {
    approvals++;
    assert.equal(input.id, id);
    assert.equal(input.bindingHash, hashToken(binding));
    assert.equal(input.issuer, h.config.issuer);
    assert.equal(input.clientId, h.config.clientId);
    return { email: "wrong@example.com" };
  };
  await assert.rejects(
    () => h.begin({ onboardingId: id, bindingToken: binding }),
    { code: "INVALID_AUTH" },
  );
  assert.equal(approvals, 1);
  assert.equal(h.nativeTransactions.size, 0);
  await assert.rejects(
    () =>
      h.service.startLogin({
        provider: "cognito",
        onboardingId: id,
        bindingToken: binding,
      }),
    { code: "INVALID_TRANSACTION" },
  );
});

test("native enrollment resolves the reserved subject only after exact EMAIL_OTP completion, never legacy provenance", async () => {
  for (const marker of [undefined, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]) {
    const h = nativeHarness();
    const binding = randomToken();
    h.repository.prepareEnrollmentLogin = async () => ({
      email: h.identity.email,
    });
    let resolutions = 0;
    const locked = h.repository.withLockedNativeTransaction;
    h.repository.withLockedNativeTransaction = (hash, bindingHash, operation) =>
      locked(hash, bindingHash, (tx, writer) =>
        operation(tx, {
          ...writer,
          resolveNativeEnrollmentIdentity: async (input) => {
            resolutions++;
            assert.equal(input.subject, h.tokens.subject);
            assert.equal(input.email, h.tokens.email);
            return h.identity;
          },
        }),
      );
    h.tokens.legacyMigrationId = marker;
    const start = await h.begin({
      onboardingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      bindingToken: binding,
    });
    assert.equal(
      h.nativeTransactions.get(hashToken(start.transactionId))?.onboarding_id,
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    );
    const finish = () =>
      h.service.continueNativeLogin({
        transactionId: start.transactionId,
        bindingToken: binding,
        code: "123456",
      });
    if (marker) {
      await assert.rejects(finish, { code: "INVALID_AUTH" });
      assert.equal(resolutions, 0);
      assert.equal(h.rows.size, 0);
    } else {
      assert.equal((await finish()).type, "authenticated");
      assert.equal(resolutions, 1);
      assert.equal(h.rows.size, 1);
    }
    assert.equal(h.nativeMigration.calls, 0);
  }
});

test("Google enrollment requires fresh authoritative mailbox proof and never falls through ordinary email linking", async () => {
  for (const scenario of ["valid", "unproven", "stale", "native"] as const) {
    const h = harness();
    const binding = randomToken();
    const onboardingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    h.repository.prepareEnrollmentLogin = async () => ({
      email: h.identity.email,
    });
    h.tokens.provider = scenario === "native" ? "cognito" : "google";
    h.tokens.subject =
      scenario === "native" ? h.identity.subject : "new-google-subject";
    h.tokens.googleEmailAuthoritative = scenario !== "unproven";
    if (scenario === "stale") h.tokens.authTime = new Date(h.now() - 10_000);
    let resolutions = 0;
    h.repository.withEnrolledGoogleIdentity = async (input, operation) => {
      resolutions++;
      assert.equal(input.onboardingId, onboardingId);
      assert.equal(input.bindingHash, hashToken(binding));
      assert.equal(input.subject, h.tokens.subject);
      assert.equal(input.email, h.tokens.email);
      const mapped = {
        ...h.identity,
        id: "11",
        provider: "google" as const,
        subject: input.subject,
      };
      h.identities.set(mapped.subject, mapped);
      return operation(mapped, async (value) => {
        await h.repository.createSession(value);
      });
    };
    const start = await h.service.startLogin({
      provider: "google",
      onboardingId,
      bindingToken: binding,
    });
    assert.equal(
      new URL(start.authorizationUrl).searchParams.get("prompt"),
      "select_account",
    );
    const finish = () =>
      h.service.completeLogin({
        code: "synthetic-code",
        state: start.state,
        bindingToken: binding,
      });
    if (scenario === "valid") {
      assert.equal((await finish()).provider, "google");
      assert.equal(resolutions, 1);
      assert.equal(h.rows.size, 1);
    } else {
      await assert.rejects(finish);
      assert.equal(resolutions, 0);
      assert.equal(h.rows.size, 0);
      assert.ok(h.revoked.includes("private-refresh"));
    }
    assert.equal(h.automaticLinks(), 0);
  }
});
