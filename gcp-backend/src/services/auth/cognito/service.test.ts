import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type {
  AuthRepository,
  IdentityRecord,
  NewSession,
  SessionRecord,
  TransactionRecord,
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
  const identities = new Map<string, IdentityRecord>([
    [identity.subject, identity],
  ]);
  const revoked: string[] = [];
  let exchanges = 0;
  let automaticLinks = 0;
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
