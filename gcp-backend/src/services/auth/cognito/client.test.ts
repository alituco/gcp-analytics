import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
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

test("invited native signup sends only email and server proof and returns immutable signup subject", async () => {
  const subject = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const provider = new HttpCognitoClient(config, (async (_url, init) => {
    assert.equal(
      new Headers(init?.headers).get("X-Amz-Target"),
      "AWSCognitoIdentityProviderService.SignUp",
    );
    const input = JSON.parse(String(init?.body));
    assert.deepEqual(input, {
      ClientId: config.clientId,
      Username: "invited@example.test",
      Password: "New-test-password123!",
      SecretHash: createHmac("sha256", config.clientSecret)
        .update(`invited@example.test${config.clientId}`)
        .digest("base64"),
      UserAttributes: [{ Name: "email", Value: "invited@example.test" }],
      ClientMetadata: { enrollment_proof: "signed-test-proof" },
    });
    return Response.json({
      UserSub: subject,
      UserConfirmed: false,
      Session: "ignored-passwordless-session",
      CodeDeliveryDetails: {
        AttributeName: "email",
        DeliveryMedium: "EMAIL",
        Destination: "i***@example.test",
      },
    });
  }) as typeof fetch);
  assert.deepEqual(
    await provider.signUp({
      email: " INVITED@example.test ",
      password: "New-test-password123!",
      enrollmentProof: "signed-test-proof",
    }),
    { subject, deliveryDestination: "i***@example.test" },
  );
});

test("signup confirmation cannot take an alias or turn the confirmation grant into a session", async () => {
  const provider = new HttpCognitoClient(config, (async (_url, init) => {
    const input = JSON.parse(String(init?.body));
    assert.equal(
      new Headers(init?.headers).get("X-Amz-Target"),
      "AWSCognitoIdentityProviderService.ConfirmSignUp",
    );
    assert.deepEqual(input, {
      ClientId: config.clientId,
      Username: "invited@example.test",
      ConfirmationCode: "123456",
      ForceAliasCreation: false,
      SecretHash: createHmac("sha256", config.clientSecret)
        .update(`invited@example.test${config.clientId}`)
        .digest("base64"),
    });
    return Response.json({ Session: "ignored-passwordless-session" });
  }) as typeof fetch);
  assert.equal(
    await provider.confirmSignUp({
      email: "invited@example.test",
      code: "123456",
    }),
    undefined,
  );
});

test("signup preserves opaque provider subjects including Cognito non-RFC UUID variants", async () => {
  for (const subject of [
    "aaaaaaaa-bbbb-7ccc-1ddd-eeeeeeeeeeee",
    "Cognito:Native_Subject/CaseSensitive-123",
  ]) {
    const provider = new HttpCognitoClient(config, (async () =>
      Response.json({
        UserSub: subject,
        UserConfirmed: false,
        CodeDeliveryDetails: {
          AttributeName: "email",
          DeliveryMedium: "EMAIL",
        },
      })) as typeof fetch);
    const result = await provider.signUp({
      email: "invited@example.test",
      password: "synthetic-password",
      enrollmentProof: "signed-proof",
    });
    assert.equal(result.subject, subject);
  }
});

test("signup rejects auto-confirmation, malformed subjects, SMS delivery and unexpected provider results", async () => {
  const base = {
    UserSub: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    UserConfirmed: false,
    CodeDeliveryDetails: { AttributeName: "email", DeliveryMedium: "EMAIL" },
  };
  for (const patch of [
    { UserConfirmed: true },
    { UserConfirmed: undefined },
    { UserSub: "" },
    { UserSub: " leading-space" },
    { UserSub: "subject\nnewline" },
    { UserSub: "x".repeat(256) },
    {
      CodeDeliveryDetails: {
        AttributeName: "phone_number",
        DeliveryMedium: "SMS",
      },
    },
    { CodeDeliveryDetails: undefined },
  ]) {
    const provider = new HttpCognitoClient(config, (async () =>
      Response.json({ ...base, ...patch })) as typeof fetch);
    await assert.rejects(
      () =>
        provider.signUp({
          email: "invited@example.test",
          password: "synthetic-password",
          enrollmentProof: "signed-proof",
        }),
      { code: "AUTH_UNAVAILABLE" },
    );
  }
});

test("registration provider failures retain safe codes without exposing raw messages or resetting profiles", async () => {
  for (const [providerCode, code] of [
    ["UsernameExistsException", "IDENTITY_CONFLICT"],
    ["InvalidPasswordException", "PASSWORD_POLICY"],
    ["LimitExceededException", "RATE_LIMITED"],
  ]) {
    const provider = new HttpCognitoClient(config, (async () =>
      Response.json(
        { __type: providerCode, message: "private provider details" },
        { status: 400 },
      )) as typeof fetch);
    await assert.rejects(
      () =>
        provider.signUp({
          email: "invited@example.test",
          password: "synthetic-password",
          enrollmentProof: "signed-proof",
        }),
      { code, message: code },
    );
  }
  const provider = new HttpCognitoClient(config, (async () =>
    Response.json(
      { __type: "CodeMismatchException", message: "private code" },
      { status: 400 },
    )) as typeof fetch);
  await assert.rejects(
    () =>
      provider.confirmSignUp({ email: "invited@example.test", code: "123456" }),
    { code: "INVALID_CODE", message: "INVALID_CODE" },
  );
});

test("custom password authentication uses public Cognito API and keeps confidential credentials server-side", async () => {
  const subject = new HttpCognitoClient(config, (async (url, options) => {
    assert.equal(String(url), "https://cognito-idp.us-west-2.amazonaws.com/");
    assert.equal(options?.redirect, "error");
    assert.equal(
      (options?.headers as Record<string, string>)["X-Amz-Target"],
      "AWSCognitoIdentityProviderService.InitiateAuth",
    );
    const body = JSON.parse(String(options?.body));
    assert.equal(body.AuthFlow, "USER_PASSWORD_AUTH");
    assert.equal(body.ClientId, config.clientId);
    assert.deepEqual(body.AuthParameters, {
      USERNAME: "alice@example.com",
      PASSWORD: "private-password",
      SECRET_HASH: createHmac("sha256", config.clientSecret)
        .update("alice@example.com" + config.clientId)
        .digest("base64"),
    });
    assert.equal(
      (options?.headers as Record<string, string>).Authorization,
      undefined,
    );
    return Response.json({
      ChallengeName: "EMAIL_OTP",
      Session: "private-session-123456789",
      ChallengeParameters: {
        USERNAME: "canonical-user",
        CODE_DELIVERY_DESTINATION: "a***@example.com",
      },
    });
  }) as typeof fetch);
  assert.deepEqual(
    await subject.initiatePassword(" Alice@Example.com ", "private-password"),
    {
      type: "challenge",
      challenge: "EMAIL_OTP",
      username: "canonical-user",
      session: "private-session-123456789",
      deliveryDestination: "a***@example.com",
    },
  );
});

test("email challenge answers use the canonical username, secret hash and provider session; authenticated tokens are verified", async () => {
  let apiCalls = 0;
  const subject = new HttpCognitoClient(config, (async (url, options) => {
    if (String(url).endsWith("/.well-known/jwks.json"))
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
    apiCalls++;
    const body = JSON.parse(String(options?.body));
    assert.equal(
      (options?.headers as Record<string, string>)["X-Amz-Target"],
      "AWSCognitoIdentityProviderService.RespondToAuthChallenge",
    );
    assert.equal(body.Session, "private-session-123456789");
    assert.deepEqual(body.ChallengeResponses, {
      USERNAME: "canonical-user",
      EMAIL_OTP_CODE: "123456",
      SECRET_HASH: createHmac("sha256", config.clientSecret)
        .update("canonical-user" + config.clientId)
        .digest("base64"),
    });
    const value = tokens();
    return Response.json({
      AuthenticationResult: {
        IdToken: value.id_token,
        AccessToken: value.access_token,
        RefreshToken: value.refresh_token,
        TokenType: "Bearer",
        ExpiresIn: 900,
      },
    });
  }) as typeof fetch);
  const value = await subject.respondNativeChallenge({
    challenge: "EMAIL_OTP",
    username: "canonical-user",
    session: "private-session-123456789",
    code: "123456",
  });
  assert.equal(value.type, "authenticated");
  if (value.type === "authenticated")
    assert.equal(value.tokens.subject, claims.sub);
  assert.equal(apiCalls, 1);
});

test("first-time password setup advances to email MFA without forwarding arbitrary attributes", async () => {
  const subject = new HttpCognitoClient(config, (async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    if (body.AuthFlow)
      return Response.json({
        ChallengeName: "NEW_PASSWORD_REQUIRED",
        Session: "first-session-1234567890",
        ChallengeParameters: {
          USER_ID_FOR_SRP: "canonical-user",
          requiredAttributes: "[]",
        },
      });
    assert.equal(body.ChallengeName, "NEW_PASSWORD_REQUIRED");
    assert.equal(body.ChallengeResponses.NEW_PASSWORD, "NewPassword123!");
    assert.deepEqual(Object.keys(body.ChallengeResponses).sort(), [
      "NEW_PASSWORD",
      "SECRET_HASH",
      "USERNAME",
    ]);
    return Response.json({
      ChallengeName: "EMAIL_OTP",
      Session: "second-session-1234567890",
      ChallengeParameters: {},
    });
  }) as typeof fetch);
  const first = await subject.initiatePassword(
    "alice@example.com",
    "temporary-password",
  );
  assert.equal(first.type, "challenge");
  if (first.type !== "challenge") throw Error("missing challenge");
  assert.equal(first.username, "canonical-user");
  const next = await subject.respondNativeChallenge({
    ...first,
    newPassword: "NewPassword123!",
  });
  assert.equal(next.type, "challenge");
  if (next.type === "challenge") assert.equal(next.challenge, "EMAIL_OTP");
});

const migrationMarker = "7b6a8cdf-3b49-4ab8-9270-06c3a350fef1";
const emailOtpInput = {
  challenge: "EMAIL_OTP" as const,
  username: "canonical-user",
  email: claims.email,
  session: "private-session-123456789",
  code: "123456",
};

function resign(token: string, changes: Record<string, unknown>): string {
  return jwt.sign(
    { ...(jwt.decode(token) as jwt.JwtPayload), ...changes },
    privateKey,
    {
      algorithm: "RS256",
      keyid: "test-key",
    },
  );
}

function otpRecoveryClient(
  initial: TokenSet,
  refreshed: TokenSet,
  options: { refreshFails?: boolean; revokeFails?: boolean } = {},
) {
  const revoked: string[] = [];
  let refreshes = 0;
  let exchanges = 0;
  const subject = new HttpCognitoClient(config, (async (url, init) => {
    if (String(url).endsWith("/.well-known/jwks.json"))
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
    if (String(url) === `${config.domain}/oauth2/revoke`) {
      revoked.push(new URLSearchParams(String(init?.body)).get("token")!);
      return new Response(null, { status: options.revokeFails ? 503 : 200 });
    }
    if (String(url) === `${config.domain}/oauth2/token`) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") === "authorization_code") {
        exchanges++;
        return Response.json(initial);
      }
      assert.equal(form.get("grant_type"), "refresh_token");
      assert.equal(form.get("refresh_token"), initial.refresh_token);
      assert.equal(
        (init?.headers as Record<string, string>).Authorization,
        `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
      );
      refreshes++;
      return options.refreshFails
        ? Response.json(
            { error: "unavailable-private-response" },
            { status: 503 },
          )
        : Response.json(refreshed);
    }
    assert.equal(
      String(url),
      `https://cognito-idp.${config.region}.amazonaws.com/`,
    );
    const request = JSON.parse(String(init?.body));
    assert.equal(request.ClientId, config.clientId);
    if (request.ChallengeResponses)
      assert.equal(request.ChallengeResponses.email, undefined);
    return Response.json({
      AuthenticationResult: {
        IdToken: initial.id_token,
        AccessToken: initial.access_token,
        RefreshToken: initial.refresh_token,
        TokenType: initial.token_type,
        ExpiresIn: initial.expires_in,
      },
    });
  }) as typeof fetch);
  return {
    subject,
    revoked,
    refreshes: () => refreshes,
    exchanges: () => exchanges,
  };
}

test("completed email MFA refreshes a stale verification claim once and retains the correct refresh grant", async () => {
  for (const marker of [undefined, migrationMarker]) {
    for (const rotated of [undefined, "rotated-refresh"]) {
      const identity = { "custom:legacy_migration_id": marker };
      const initial = tokens({ ...identity, email_verified: false });
      const refreshed = { ...tokens(identity), refresh_token: rotated };
      const flow = otpRecoveryClient(initial, refreshed);
      const result = await flow.subject.respondNativeChallenge(emailOtpInput);
      assert.equal(result.type, "authenticated");
      if (result.type !== "authenticated")
        throw Error("missing authentication");
      assert.equal(result.tokens.subject, claims.sub);
      assert.equal(result.tokens.email, claims.email);
      assert.equal(result.tokens.provider, "cognito");
      assert.equal(result.tokens.legacyMigrationId, marker);
      assert.equal(result.tokens.authTime.getTime(), claims.auth_time * 1000);
      assert.equal(
        result.tokens.refreshToken,
        rotated ?? initial.refresh_token,
      );
      assert.equal(flow.refreshes(), 1);
      assert.deepEqual(flow.revoked, []);
    }
  }
  const verified = otpRecoveryClient(tokens(), tokens());
  await verified.subject.respondNativeChallenge(emailOtpInput);
  assert.equal(verified.refreshes(), 0);
});

test("email-MFA recovery requires literal false and a fully verified native pair before any refresh", async (t) => {
  const initial = () =>
    tokens({
      email_verified: false,
      "custom:legacy_migration_id": migrationMarker,
    });
  const scenarios: Array<[string, (value: TokenSet) => TokenSet]> = [
    ["missing verification", () => tokens({ email_verified: undefined })],
    ["string verification", () => tokens({ email_verified: "false" })],
    [
      "Google provider",
      () =>
        tokens({
          email_verified: false,
          identities: [{ providerName: "Google" }],
        }),
    ],
    [
      "unknown provider",
      () =>
        tokens({
          email_verified: false,
          identities: [{ providerName: "Other" }],
        }),
    ],
    [
      "malformed marker",
      () =>
        tokens({
          email_verified: false,
          "custom:legacy_migration_id": "not-a-uuid",
        }),
    ],
    [
      "mismatched email",
      () => tokens({ email_verified: false, email: "another@example.com" }),
    ],
    ["missing refresh", (value) => ({ ...value, refresh_token: undefined })],
    ["empty refresh", (value) => ({ ...value, refresh_token: "" })],
    [
      "malformed refresh",
      (value) => ({ ...value, refresh_token: "contains whitespace" }),
    ],
    [
      "wrong ID client",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { aud: "another-client" }),
      }),
    ],
    [
      "wrong access client",
      (value) => ({
        ...value,
        access_token: resign(value.access_token, {
          client_id: "another-client",
        }),
      }),
    ],
    [
      "wrong issuer",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { iss: "https://wrong.invalid/pool" }),
      }),
    ],
    [
      "wrong token use",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { token_use: "access" }),
      }),
    ],
    [
      "different subjects",
      (value) => ({
        ...value,
        access_token: resign(value.access_token, { sub: "another-user" }),
      }),
    ],
    [
      "wrong access hash",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { at_hash: "wrong-hash" }),
      }),
    ],
    [
      "expired ID",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, {
          exp: Math.floor(Date.now() / 1000) - 60,
        }),
      }),
    ],
    [
      "expired access",
      (value) => ({
        ...value,
        access_token: resign(value.access_token, {
          exp: Math.floor(Date.now() / 1000) - 60,
        }),
      }),
    ],
    [
      "invalid authentication time",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { auth_time: 0 }),
      }),
    ],
    [
      "future authentication time",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, {
          auth_time: Math.floor(Date.now() / 1000) + 1000,
        }),
      }),
    ],
    [
      "bad signature",
      (value) => {
        const parts = value.id_token.split(".");
        parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
        return { ...value, id_token: parts.join(".") };
      },
    ],
  ];
  for (const [name, change] of scenarios)
    await t.test(name, async () => {
      const flow = otpRecoveryClient(change(initial()), tokens());
      await assert.rejects(
        () => flow.subject.respondNativeChallenge(emailOtpInput),
        isUnauthorized,
      );
      assert.equal(flow.refreshes(), 0);
    });
  for (const email of [undefined, "", "different@example.com"]) {
    const flow = otpRecoveryClient(initial(), tokens());
    await assert.rejects(
      () => flow.subject.respondNativeChallenge({ ...emailOtpInput, email }),
      isUnauthorized,
    );
    assert.equal(flow.refreshes(), 0);
  }
});

test("strict validation, Google exchange, ordinary refresh and non-OTP responses never recover unverified email", async () => {
  const unverified = tokens({ email_verified: false });
  for (const operation of [
    "validate",
    "password",
    "newPassword",
    "exchange",
    "refresh",
  ] as const) {
    const flow = otpRecoveryClient(unverified, unverified);
    await assert.rejects(async () => {
      if (operation === "validate")
        return flow.subject.validateTokens(unverified);
      if (operation === "password")
        return flow.subject.initiatePassword(claims.email, "private-password");
      if (operation === "exchange")
        return flow.subject.exchange("code", "verifier", "nonce");
      if (operation === "refresh")
        return flow.subject.refresh(unverified.refresh_token!);
      return flow.subject.respondNativeChallenge({
        ...emailOtpInput,
        challenge: "NEW_PASSWORD_REQUIRED",
        newPassword: "PrivateNewPassword123!",
      });
    }, isUnauthorized);
    assert.equal(flow.refreshes(), operation === "refresh" ? 1 : 0);
    assert.equal(flow.exchanges(), operation === "exchange" ? 1 : 0);
  }
  const google = tokens({
    email_verified: false,
    identities: [{ providerName: "Google" }],
  });
  const flow = otpRecoveryClient(google, tokens());
  await assert.rejects(
    () => flow.subject.exchange("code", "verifier", "nonce"),
    isUnauthorized,
  );
  assert.equal(flow.refreshes(), 0);
});

test("recovery rejects changed or still-unverified refreshed identities and revokes unused grants", async (t) => {
  const initial = tokens({
    email_verified: false,
    "custom:legacy_migration_id": migrationMarker,
  });
  const good = {
    ...tokens({ "custom:legacy_migration_id": migrationMarker }),
    refresh_token: "rotated-refresh",
  };
  const scenarios: Array<[string, (value: TokenSet) => TokenSet]> = [
    [
      "still unverified",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { email_verified: false }),
      }),
    ],
    [
      "missing verification",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { email_verified: undefined }),
      }),
    ],
    [
      "changed subject",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { sub: "other-user" }),
        access_token: resign(value.access_token, { sub: "other-user" }),
      }),
    ],
    [
      "changed email",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { email: "other@example.com" }),
      }),
    ],
    [
      "changed provider",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, {
          identities: [{ providerName: "Google" }],
        }),
      }),
    ],
    [
      "changed marker",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, {
          "custom:legacy_migration_id": "8b6a8cdf-3b49-4ab8-9270-06c3a350fef1",
        }),
      }),
    ],
    [
      "removed marker",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, {
          "custom:legacy_migration_id": undefined,
        }),
      }),
    ],
    [
      "changed authentication time",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { auth_time: claims.auth_time + 1 }),
      }),
    ],
    [
      "wrong issuer",
      (value) => ({
        ...value,
        id_token: resign(value.id_token, { iss: "https://wrong.invalid/pool" }),
      }),
    ],
    [
      "wrong client",
      (value) => ({
        ...value,
        access_token: resign(value.access_token, { client_id: "wrong-client" }),
      }),
    ],
  ];
  for (const [name, change] of scenarios)
    await t.test(name, async () => {
      const flow = otpRecoveryClient(initial, change(good));
      await assert.rejects(
        () => flow.subject.respondNativeChallenge(emailOtpInput),
        isUnauthorized,
      );
      assert.equal(flow.refreshes(), 1);
      assert.deepEqual(
        flow.revoked.sort(),
        [initial.refresh_token, good.refresh_token].sort(),
      );
    });
  const addedMarker = otpRecoveryClient(
    tokens({ email_verified: false }),
    good,
  );
  await assert.rejects(
    () => addedMarker.subject.respondNativeChallenge(emailOtpInput),
    isUnauthorized,
  );
  assert.equal(addedMarker.refreshes(), 1);
  for (const refresh_token of ["", "bad refresh"]) {
    const malformed = otpRecoveryClient(initial, { ...good, refresh_token });
    await assert.rejects(
      () => malformed.subject.respondNativeChallenge(emailOtpInput),
      isUnauthorized,
    );
    assert.equal(malformed.refreshes(), 1);
    assert.deepEqual(malformed.revoked, [initial.refresh_token]);
  }
});

test("recovery and revocation failures preserve the original sanitized error without retrying", async () => {
  const initial = tokens({ email_verified: false });
  const flow = otpRecoveryClient(initial, tokens(), {
    refreshFails: true,
    revokeFails: true,
  });
  await assert.rejects(
    () => flow.subject.respondNativeChallenge(emailOtpInput),
    (error: unknown) =>
      error instanceof AuthError &&
      error.code === "AUTH_UNAVAILABLE" &&
      error.message === "AUTH_UNAVAILABLE",
  );
  assert.equal(flow.refreshes(), 1);
  assert.deepEqual(flow.revoked, [initial.refresh_token]);
});

test("custom authentication sanitizes provider errors and rejects unsupported challenges", async () => {
  for (const [providerCode, expected, operation] of [
    ["NotAuthorizedException", "INVALID_AUTH", "start"],
    ["UserNotFoundException", "INVALID_AUTH", "start"],
    ["CodeMismatchException", "INVALID_CODE", "continue"],
    ["ExpiredCodeException", "CHALLENGE_EXPIRED", "continue"],
    ["NotAuthorizedException", "CHALLENGE_EXPIRED", "continue"],
    ["InvalidPasswordException", "PASSWORD_POLICY", "continue"],
    ["PasswordHistoryPolicyViolationException", "PASSWORD_POLICY", "continue"],
    ["TooManyRequestsException", "RATE_LIMITED", "start"],
    ["InternalErrorException", "AUTH_UNAVAILABLE", "start"],
  ]) {
    const subject = new HttpCognitoClient(config, (async () =>
      Response.json(
        {
          __type: `aws#${providerCode}`,
          message: "secret-password-and-session",
        },
        { status: 400 },
      )) as typeof fetch);
    await assert.rejects(
      () =>
        operation === "start"
          ? subject.initiatePassword("alice@example.com", "password")
          : subject.respondNativeChallenge({
              challenge: "EMAIL_OTP",
              username: "canonical",
              session: "private-session-123456789",
              code: "123456",
            }),
      (error: unknown) =>
        error instanceof AuthError &&
        error.code === expected &&
        !error.message.includes("secret"),
    );
  }
  for (const body of [
    {
      ChallengeName: "SOFTWARE_TOKEN_MFA",
      Session: "private-session-123456789",
    },
    {
      ChallengeName: "NEW_PASSWORD_REQUIRED",
      Session: "private-session-123456789",
      ChallengeParameters: { requiredAttributes: '["email"]' },
    },
    { ChallengeName: "EMAIL_OTP", Session: "too-short" },
  ]) {
    const subject = new HttpCognitoClient(config, (async () =>
      Response.json(body)) as typeof fetch);
    await assert.rejects(
      () => subject.initiatePassword("alice@example.com", "password"),
      { code: "AUTH_UNAVAILABLE" },
    );
  }
});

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

test("migration provenance is accepted only as a strict UUID from a verified native ID token", async () => {
  const migrationId = "7b6a8cdf-3b49-4ab8-9270-06c3a350fef1";
  const subject = client();
  const native = await subject.client.validateTokens(
    tokens({
      "custom:legacy_migration_id": migrationId.toUpperCase(),
    }),
  );
  assert.equal(native.legacyMigrationId, migrationId);
  assert.equal(
    (
      await subject.client.validateTokens(
        tokens(
          {},
          {
            "custom:legacy_migration_id": migrationId,
          },
        ),
      )
    ).legacyMigrationId,
    undefined,
  );
  for (const invalidId of [
    "",
    "not-a-uuid",
    ` ${migrationId}`,
    `${migrationId}\n`,
    "00000000-0000-0000-0000-000000000000",
    migrationId.replace("-4ab8-", "-0ab8-"),
    42,
    null,
  ]) {
    await assert.rejects(
      subject.client.validateTokens(
        tokens({
          "custom:legacy_migration_id": invalidId,
        }),
      ),
      isUnauthorized,
    );
  }
  const google = await subject.client.validateTokens(
    tokens({
      identities: [{ providerName: "Google", userId: "google-id" }],
      "custom:legacy_migration_id": migrationId,
    }),
  );
  assert.equal(google.legacyMigrationId, undefined);
});

test("upstream Google proof is bound to the signed Google subject and is not itself an ownership decision", async () => {
  const subject = client();
  const proof = {
    identities: [{ providerName: "Google", userId: "google-subject" }],
    "custom:google_access_token": "upstream-private-token",
    "custom:google_hd": "stale-workspace.example",
  };
  const result = await subject.client.validateTokens(tokens(proof), "nonce");
  assert.deepEqual(result.googleProof, {
    subject: "google-subject",
    accessToken: "upstream-private-token",
  });
  assert.equal(result.googleEmailAuthoritative, false);
  // Refresh validation never calls Google. Its upstream token may have expired.
  await subject.client.validateTokens(tokens(proof));
  assert.equal(subject.requests(), 1);
  const native = await subject.client.validateTokens(
    tokens({ "custom:google_access_token": "forged" }),
  );
  assert.equal(native.googleProof, undefined);
  for (const attributes of [
    {
      identities: [{ providerName: "Google" }],
      "custom:google_access_token": "token",
    },
    { ...proof, "custom:google_access_token": "token\r\ninjection" },
    { ...proof, "custom:google_access_token": "x".repeat(2049) },
  ]) {
    assert.equal(
      (await subject.client.validateTokens(tokens(attributes))).googleProof,
      undefined,
    );
  }
});

async function proofTokens(email = "alice@example.com") {
  return client().client.validateTokens(
    tokens({
      email,
      identities: [{ providerName: "Google", userId: "google-subject" }],
      "custom:google_access_token": "upstream-private-token",
    }),
    "nonce",
  );
}

test("automatic linking trusts current Gmail or Workspace ownership from the pinned Google endpoint", async () => {
  for (const [email, hd] of [
    ["alice@gmail.com", undefined],
    ["alice@example.com", "parent-company.example"],
  ]) {
    let requests = 0;
    const verifier = new HttpCognitoClient(config, (async (url, options) => {
      assert.equal(
        String(url),
        "https://openidconnect.googleapis.com/v1/userinfo",
      );
      assert.equal(
        (options?.headers as Record<string, string>).Authorization,
        "Bearer upstream-private-token",
      );
      assert.equal(options?.redirect, "error");
      assert.ok(options?.signal instanceof AbortSignal);
      requests++;
      return Response.json({
        sub: "google-subject",
        email,
        email_verified: true,
        ...(hd ? { hd } : {}),
      });
    }) as typeof fetch);
    assert.equal(
      await verifier.verifyGoogleEmailAuthority(await proofTokens(email)),
      true,
    );
    assert.equal(requests, 1);
  }
});

test("automatic linking rejects other subjects, changed/unverified emails, and non-authoritative Google accounts", async () => {
  for (const profile of [
    {
      sub: "attacker-subject",
      email: "alice@example.com",
      email_verified: true,
      hd: "example.com",
    },
    {
      sub: "google-subject",
      email: "other@example.com",
      email_verified: true,
      hd: "example.com",
    },
    {
      sub: "google-subject",
      email: "alice@example.com",
      email_verified: false,
      hd: "example.com",
    },
    {
      sub: "google-subject",
      email: "alice@example.com",
      email_verified: "true",
      hd: "example.com",
    },
    { sub: "google-subject", email: "alice@example.com", email_verified: true },
    {
      sub: "google-subject",
      email: "alice@example.com",
      email_verified: true,
      hd: "   ",
    },
    {
      sub: "google-subject",
      email: "alice@example.com",
      email_verified: true,
      hd: true,
    },
  ]) {
    const verifier = new HttpCognitoClient(config, (async () =>
      Response.json(profile)) as typeof fetch);
    assert.equal(
      await verifier.verifyGoogleEmailAuthority(await proofTokens()),
      false,
    );
  }
  const verifier = new HttpCognitoClient(config, (async () =>
    Response.json({
      sub: "google-subject",
      email: "alice@notgmail.com",
      email_verified: true,
    })) as typeof fetch);
  assert.equal(
    await verifier.verifyGoogleEmailAuthority(
      await proofTokens("alice@notgmail.com"),
    ),
    false,
  );
});

test("missing or expired Google proof requires verification; Google outages remain retryable without leaking credentials", async () => {
  const unavailable = new HttpCognitoClient(config, (async () => {
    throw new Error("sensitive upstream-private-token");
  }) as typeof fetch);
  const signed = await proofTokens();
  assert.equal(
    await unavailable.verifyGoogleEmailAuthority({
      ...signed,
      googleProof: undefined,
    }),
    false,
  );
  assert.equal(
    await unavailable.verifyGoogleEmailAuthority({
      ...signed,
      provider: "cognito",
    }),
    false,
  );
  await assert.rejects(() => unavailable.verifyGoogleEmailAuthority(signed), {
    code: "AUTH_UNAVAILABLE",
    message: "AUTH_UNAVAILABLE",
  });
  for (const status of [401, 403, 503]) {
    const verifier = new HttpCognitoClient(config, (async () =>
      Response.json({ error: "token expired" }, { status })) as typeof fetch);
    if (status === 503)
      await assert.rejects(() => verifier.verifyGoogleEmailAuthority(signed), {
        code: "AUTH_UNAVAILABLE",
      });
    else assert.equal(await verifier.verifyGoogleEmailAuthority(signed), false);
  }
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
