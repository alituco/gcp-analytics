import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import test from "node:test";
import jwt from "jsonwebtoken";
import { HttpCognitoClient, type TokenSet } from "./client";
import { getCognitoConfig, type CognitoConfig } from "./config";
import { AuthError } from "./errors";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const config: CognitoConfig = {
  mode: "hybrid",
  region: "us-west-2",
  poolId: "us-west-2_test",
  issuer: "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_test",
  clientId: "approved-client",
  clientSecret: "test-secret",
  domain: "https://example.auth.us-west-2.amazoncognito.com",
  callbackUrl: "http://localhost:3010/api/auth/cognito/callback",
  logoutUrl: "http://localhost:3010/",
  publicOrigin: "http://localhost:3010",
  encryptionKey: randomBytes(32),
  encryptionKeyVersion: "v1",
};
const claims = {
  sub: "approved-user",
  auth_time: Math.floor(Date.now() / 1000),
  email: "alice@example.com",
  email_verified: true,
};
function tokens(
  id: Record<string, unknown> = {},
  access: Record<string, unknown> = {},
): TokenSet {
  const sign = (payload: Record<string, unknown>) =>
    jwt.sign(payload, privateKey, {
      algorithm: "RS256",
      keyid: "test-key",
      expiresIn: 900,
      issuer: config.issuer,
    });
  return {
    id_token: sign({
      ...claims,
      nonce: "nonce",
      token_use: "id",
      aud: config.clientId,
      ...id,
    }),
    access_token: sign({
      sub: claims.sub,
      token_use: "access",
      client_id: config.clientId,
      ...access,
    }),
    refresh_token: "opaque-refresh",
    token_type: "Bearer",
    expires_in: 900,
  };
}
function client() {
  let requests = 0;
  const fetcher = (async (url: string | URL | Request) => {
    assert.equal(String(url), `${config.issuer}/.well-known/jwks.json`);
    requests++;
    return Response.json({
      keys: [
        {
          ...publicKey.export({ format: "jwk" }),
          kid: "test-key",
          use: "sig",
          alg: "RS256",
        },
      ],
    });
  }) as typeof fetch;
  return {
    client: new HttpCognitoClient(config, fetcher),
    requests: () => requests,
  };
}
const isUnauthorized = (error: unknown) =>
  error instanceof AuthError && error.status === 401;

test("validates both token signatures, normalizes email, and caches only pinned issuer keys", async () => {
  const subject = client();
  const verified = await subject.client.validateTokens(
    tokens({ email: "Alice@Example.com" }),
    "nonce",
  );
  assert.equal(verified.subject, claims.sub);
  assert.equal(verified.email, "alice@example.com");
  assert.equal(verified.provider, "cognito");
  assert.equal(subject.requests(), 1);
  await subject.client.validateTokens(tokens(), "nonce");
  assert.equal(subject.requests(), 1);
});

test("rejects token substitution, wrong client, nonce, use, subject, email, and unknown provider", async () => {
  for (const [id, access] of [
    [{ aud: "other-client" }, {}],
    [{ token_use: "access" }, {}],
    [{ nonce: "attacker" }, {}],
    [{ email_verified: false }, {}],
    [{ email_verified: "true" }, {}],
    [{ email: "" }, {}],
    [{ identities: [{ providerName: "Other" }] }, {}],
    [{ identities: "Google" }, {}],
    [{}, { client_id: "other-client" }],
    [{}, { token_use: "id" }],
    [{}, { sub: "other-user" }],
    [{ auth_time: Math.floor(Date.now() / 1000) + 1000 }, {}],
  ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
    await assert.rejects(
      () => client().client.validateTokens(tokens(id, access), "nonce"),
      isUnauthorized,
    );
  }
});

test("federated identities are recognized from signed provider claims", async () => {
  const result = await client().client.validateTokens(
    tokens({ identities: [{ providerName: "Google", userId: "external-id" }] }),
    "nonce",
  );
  assert.equal(result.provider, "google");
});

test("rejects tokens from another pool, algorithm downgrade, and expired tokens", async () => {
  const set = tokens();
  set.id_token = jwt.sign(
    { ...claims, token_use: "id", aud: config.clientId, nonce: "nonce" },
    privateKey,
    {
      algorithm: "RS256",
      keyid: "test-key",
      expiresIn: 900,
      issuer: "https://untrusted.invalid/pool",
    },
  );
  await assert.rejects(
    () => client().client.validateTokens(set, "nonce"),
    isUnauthorized,
  );
  set.id_token = jwt.sign(
    { ...claims, token_use: "id", aud: config.clientId },
    "attacker-secret",
    { algorithm: "HS256" },
  );
  await assert.rejects(
    () => client().client.validateTokens(set),
    isUnauthorized,
  );
  set.id_token = jwt.sign(
    { ...claims, token_use: "id", aud: config.clientId },
    privateKey,
    {
      algorithm: "RS256",
      keyid: "test-key",
      expiresIn: -30,
      issuer: config.issuer,
    },
  );
  await assert.rejects(
    () => client().client.validateTokens(set),
    isUnauthorized,
  );
});

test("network/key-provider failures are retryable, not an authentication rejection", async () => {
  const failed = new HttpCognitoClient(config, (async () => {
    throw new Error("network with secret details");
  }) as typeof fetch);
  await assert.rejects(
    () => failed.validateTokens(tokens()),
    (error: unknown) =>
      error instanceof AuthError &&
      error.status === 503 &&
      error.message === "AUTH_UNAVAILABLE",
  );
});

test("refresh invalid_grant rejects, service failures remain retryable, requests use confidential auth", async () => {
  for (const [status, response, expected] of [
    [400, { error: "invalid_grant" }, 401],
    [503, { error: "unavailable" }, 503],
    [401, { error: "invalid_client" }, 503],
  ] as const) {
    const subject = new HttpCognitoClient(config, (async (url, options) => {
      assert.equal(String(url), `${config.domain}/oauth2/token`);
      assert.equal(
        (options?.headers as Record<string, string>).Authorization,
        `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
      );
      assert.equal(
        new URLSearchParams(String(options?.body)).get("refresh_token"),
        "refresh-private",
      );
      assert.equal(options?.redirect, "error");
      return Response.json(response, { status });
    }) as typeof fetch);
    await assert.rejects(
      () => subject.refresh("refresh-private"),
      (error: unknown) =>
        error instanceof AuthError &&
        error.status === expected &&
        !error.message.includes("refresh-private"),
    );
  }
});

test("legacy does not require Cognito settings; enabled mode validates region, URLs, and encryption key", () => {
  assert.equal(getCognitoConfig({ AUTH_MODE: "legacy" }), null);
  assert.throws(
    () => getCognitoConfig({ AUTH_MODE: "hybrid" }),
    /Missing Cognito/,
  );
  const env = {
    AUTH_MODE: "hybrid",
    COGNITO_REGION: config.region,
    COGNITO_USER_POOL_ID: config.poolId,
    COGNITO_CLIENT_ID: config.clientId,
    COGNITO_CLIENT_SECRET: config.clientSecret,
    COGNITO_DOMAIN: config.domain,
    COGNITO_CALLBACK_URL: config.callbackUrl,
    COGNITO_LOGOUT_URL: config.logoutUrl,
    AUTH_PUBLIC_ORIGIN: config.publicOrigin,
    AUTH_SESSION_ENCRYPTION_KEY: config.encryptionKey.toString("base64"),
  };
  assert.equal(getCognitoConfig(env)?.callbackUrl, config.callbackUrl);
  assert.throws(
    () => getCognitoConfig({ ...env, COGNITO_REGION: "us-east-1" }),
    /do not match/,
  );
  assert.throws(
    () =>
      getCognitoConfig({
        ...env,
        COGNITO_CALLBACK_URL: "https://attacker.invalid/callback",
      }),
    /redirect URLs/,
  );
  assert.throws(
    () =>
      getCognitoConfig({ ...env, AUTH_PUBLIC_ORIGIN: "http://example.com" }),
    /HTTPS/,
  );
  assert.throws(
    () => getCognitoConfig({ ...env, AUTH_SESSION_ENCRYPTION_KEY: "bad-key" }),
    /32-byte/,
  );
});
