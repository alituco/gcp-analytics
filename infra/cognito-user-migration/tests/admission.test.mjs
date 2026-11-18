import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import {
  ADMISSION_ERROR,
  createAdmissionHandler,
  GOOGLE_ADMISSION_QUERY,
  MIGRATION_ADMISSION_QUERY,
  NATIVE_ADMISSION_QUERY,
  verifyEnrollmentProof,
} from "../src/admission.mjs";
import { TEST_TARGET } from "../src/migration.mjs";
import { ACCESS_TEST_TARGET } from "../src/access-test-target.mjs";

const keys = generateKeyPairSync("ed25519");
const now = 1_800_000_000_000;
const config = {
  ...TEST_TARGET,
  clientId: "testclient",
  issuer: `https://cognito-idp.${TEST_TARGET.region}.amazonaws.com/${TEST_TARGET.poolId}`,
};
const email = "invited@example.test";
const enrollment = randomUUID();
const env = {
  AWS_REGION: config.region,
  COGNITO_USER_POOL_ID: config.poolId,
  COGNITO_CLIENT_ID: config.clientId,
  EXPECTED_DATABASE_HOST: config.databaseHost,
  MIGRATION_DATABASE_URL: `postgresql://readonly:synthetic@${config.databaseHost}/preview?sslmode=verify-full`,
  ENROLLMENT_PROOF_PUBLIC_KEYS_JSON: JSON.stringify({
    v1: keys.publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  }),
};
function proof(
  claimChanges = {},
  headerChanges = {},
  privateKey = keys.privateKey,
) {
  const header = {
    alg: "EdDSA",
    typ: "access-enrollment+jwt",
    kid: "v1",
    ...headerChanges,
  };
  const claims = {
    v: 1,
    iss: "dashboard360-enrollment",
    aud: "cognito-presignup",
    pool: config.poolId,
    client: config.clientId,
    email,
    enrollment,
    purpose: "native_signup",
    iat: now / 1000,
    exp: now / 1000 + 120,
    ...claimChanges,
  };
  const message = [header, claims]
    .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
    .join(".");
  return `${message}.${sign(null, Buffer.from(message), privateKey).toString("base64url")}`;
}
function event() {
  return {
    triggerSource: "PreSignUp_SignUp",
    userPoolId: config.poolId,
    region: config.region,
    callerContext: { clientId: config.clientId },
    userName: email,
    request: {
      userAttributes: { email },
      clientMetadata: { enrollment_proof: proof() },
    },
    response: {},
  };
}
function migratedProfile() {
  return {
    ...event(),
    triggerSource: "PreSignUp_AdminCreateUser",
    callerContext: { clientId: "CLIENT_ID_NOT_APPLICABLE" },
    userName: "01234567-89ab-cdef-0123-456789abcdef",
    request: {
      userAttributes: {
        email,
        email_verified: "false",
        "custom:legacy_migration_id": randomUUID(),
      },
      validationData: null,
    },
  };
}
function harness(
  rows = [
    {
      enrollment_id: enrollment,
      email,
      purpose: "native_signup",
      status: "pending",
      eligible: true,
      expires_at: new Date(now + 600_000),
    },
  ],
  environment = env,
) {
  const calls = [];
  let released = 0;
  let closed = 0;
  const handler = createAdmissionHandler({
    env: environment,
    clock: () => now,
    getSecret: () => {
      throw new Error("unexpected secret lookup");
    },
    createPool: (options) => {
      assert.equal(options.host, environment.EXPECTED_DATABASE_HOST);
      assert.equal(options.ssl.rejectUnauthorized, true);
      assert.match(options.options, /default_transaction_read_only=on/);
      return {
        on() {},
        end: async () => {
          closed++;
        },
        connect: async () => ({
          query: async (query) => {
            calls.push(query);
            return { rows };
          },
          release: () => {
            released++;
          },
        }),
      };
    },
  });
  return { handler, calls, cleaned: () => released === 1 && closed === 1 };
}
const rejected = (fn) =>
  assert.rejects(
    fn,
    (error) => error.message === ADMISSION_ERROR && error.cause === undefined,
  );

test("valid native proof requires current read-only enrollment and never auto-confirms or verifies", async () => {
  const h = harness();
  const result = await h.handler(event());
  assert.deepEqual(result.response, {
    autoConfirmUser: false,
    autoVerifyEmail: false,
    autoVerifyPhone: false,
  });
  assert.equal(h.calls[0].text, NATIVE_ADMISSION_QUERY);
  assert.deepEqual(h.calls[0].values, [
    enrollment,
    config.issuer,
    config.clientId,
    email,
  ]);
  assert.equal(h.cleaned(), true);
});

test("staging target preserves signed native admission and verified Google eligibility", async () => {
  const environment = {
    ...env,
    ACCESS_ENROLLMENT_PREVIEW: "true",
    ACCESS_ENROLLMENT_DATABASE_TARGET: "staging",
    COGNITO_CLIENT_ID: ACCESS_TEST_TARGET.clientId,
  };
  const native = event();
  native.callerContext.clientId = ACCESS_TEST_TARGET.clientId;
  native.request.clientMetadata.enrollment_proof = proof({
    client: ACCESS_TEST_TARGET.clientId,
  });
  const h = harness(undefined, environment);
  const accepted = await h.handler(native);
  assert.equal(accepted.response.autoConfirmUser, false);
  assert.equal(h.calls[0].text, NATIVE_ADMISSION_QUERY);
  assert.equal(h.calls[0].values[2], ACCESS_TEST_TARGET.clientId);
  assert.equal(h.cleaned(), true);
  await rejected(() =>
    harness(undefined, environment).handler({
      ...native,
      request: { userAttributes: { email } },
    }),
  );
  const google = {
    ...native,
    triggerSource: "PreSignUp_ExternalProvider",
    userName: "Google_123456789",
    request: { userAttributes: { email, email_verified: "true" } },
  };
  const g = harness([{ email, eligible: true }], environment);
  await g.handler(google);
  assert.equal(g.calls[0].text, GOOGLE_ADMISSION_QUERY);
  assert.equal(g.cleaned(), true);
  await rejected(() => harness([], environment).handler(google));
});

for (const [name, claims, header] of [
  ["wrong email", { email: "other@example.test" }],
  ["wrong pool", { pool: "other" }],
  ["wrong client", { client: "other" }],
  ["wrong issuer", { iss: "other" }],
  ["wrong audience", { aud: "other" }],
  ["wrong purpose", { purpose: "google_login" }],
  ["invalid enrollment", { enrollment: "known-email-is-not-proof" }],
  ["expired", { exp: now / 1000 }],
  ["future", { iat: now / 1000 + 6 }],
  ["long lifetime", { exp: now / 1000 + 121 }],
  ["missing claim", { email: undefined }],
  ["extra claim", { invitation_token: "must-not-be-transmitted" }],
  ["algorithm confusion", {}, { alg: "HS256" }],
  ["none algorithm", {}, { alg: "none" }],
  ["key URL injection", {}, { jku: "https://attacker.invalid/key" }],
  ["wrong key id", {}, { kid: "other" }],
])
  test(`signed assertion rejects ${name} before any DB access`, async () => {
    const h = harness();
    const input = event();
    input.request.clientMetadata.enrollment_proof = proof(claims, header);
    await rejected(() => h.handler(input));
    assert.equal(h.calls.length, 0);
  });

test("forged signatures, no proof, raw invitation tokens and malformed metadata cannot admit signup", async () => {
  for (const value of [
    undefined,
    "raw-invitation-token",
    proof({}, {}, generateKeyPairSync("ed25519").privateKey),
    `${proof()}=`,
    "a.b.c",
  ]) {
    const h = harness();
    const input = event();
    input.request.clientMetadata.enrollment_proof = value;
    await rejected(() => h.handler(input));
    assert.equal(h.calls.length, 0);
  }
});

test("pool, client and trigger restrictions also deny direct managed/admin signup without admission", async () => {
  for (const changes of [
    { userPoolId: "other" },
    { region: "us-east-1" },
    { callerContext: { clientId: "other" } },
    { triggerSource: "PreSignUp_AdminCreateUser" },
    { triggerSource: "UserMigration_ForgotPassword" },
  ]) {
    const h = harness();
    await rejected(() => h.handler({ ...event(), ...changes }));
    assert.equal(h.calls.length, 0);
  }
  for (const attributes of [
    { email, "custom:legacy_migration_id": randomUUID() },
    { email, email_verified: "true" },
    { email, phone_number: "+15555550123" },
  ]) {
    const h = harness();
    const input = event();
    input.request.userAttributes = attributes;
    await rejected(() => h.handler(input));
    assert.equal(h.calls.length, 0);
  }
});

test("service account creation only accepts the exact pending password migration", async () => {
  const input = migratedProfile();
  const grants = harness([{ email, eligible: true }]);
  const { response } = await grants.handler(input);
  assert.deepEqual(response, {
    autoConfirmUser: false,
    autoVerifyEmail: false,
    autoVerifyPhone: false,
  });
  assert.deepEqual(grants.calls, [
    {
      text: MIGRATION_ADMISSION_QUERY,
      values: [
        config.issuer,
        email,
        input.request.userAttributes["custom:legacy_migration_id"],
      ],
    },
  ]);
  assert.match(
    MIGRATION_ADMISSION_QUERY,
    /FROM public\.cognito_migration_credentials WHERE issuer=\$1 AND email=\$2 AND migration_id=\$3::uuid/,
  );
  assert.doesNotMatch(MIGRATION_ADMISSION_QUERY, /password|hash|SELECT\s+\*/i);
  assert.equal(grants.cleaned(), true);
  for (const rows of [
    [],
    [{ email, eligible: false }],
    [{ email: "other@example.test", eligible: true }],
  ]) {
    const h = harness(rows);
    await rejected(() => h.handler(input));
    assert.equal(h.cleaned(), true);
  }
});

test("an ordinary signup or admin creation cannot claim a password migration", async () => {
  const input = migratedProfile();
  const { request } = input;
  const attrs = request.userAttributes;
  const requests = [
    { ...request, clientMetadata: { enrollment_proof: proof() } },
    { ...request, validationData: { email } },
    { ...request, userAttributes: { email, email_verified: "false" } },
    {
      ...request,
      userAttributes: { ...attrs, "custom:legacy_migration_id": "bad" },
    },
    { ...request, userAttributes: { ...attrs, email: email.toUpperCase() } },
    { ...request, userAttributes: { ...attrs, email_verified: "true" } },
    { ...request, userAttributes: { ...attrs, phone_number_verified: "true" } },
  ];
  for (const changes of [
    { userName: email },
    { userName: attrs["custom:legacy_migration_id"] },
    { region: "wrong-region" },
    { userPoolId: "wrong-pool" },
    { callerContext: { clientId: config.clientId } },
    { triggerSource: "PreSignUp_SignUp" },
    { triggerSource: "PreSignUp_ExternalProvider" },
    ...requests.map((request) => ({ request })),
  ]) {
    const h = harness([{ email, eligible: true }]);
    await rejected(() => h.handler({ ...input, ...changes }));
    assert.equal(h.calls.length, 0);
  }
  const h = harness([{ email, eligible: true }]);
  await rejected(() =>
    h.handler(input, { getRemainingTimeInMillis: () => 200 }),
  );
  assert.equal(h.calls.length, 0);
});

test("valid proof still fails closed for revoked/expired/disabled/historical/ambiguous or already-used eligibility", async () => {
  const base = {
    enrollment_id: enrollment,
    email,
    purpose: "native_signup",
    status: "pending",
    eligible: true,
    expires_at: new Date(now + 600_000),
  };
  for (const rows of [
    [],
    [base, base],
    [{ ...base, eligible: false }],
    [{ ...base, eligible: "true" }],
    [{ ...base, expires_at: new Date(now - 1) }],
    [{ ...base, expires_at: new Date(now + 60_000) }],
    [{ ...base, status: "provider_created" }],
    [{ ...base, purpose: "native_link" }],
    [{ ...base, enrollment_id: randomUUID() }],
  ]) {
    const h = harness(rows);
    await rejected(() => h.handler(event()));
    assert.equal(h.cleaned(), true);
  }
});

test("Google profile admission requires trusted provider verified email and a current approved projection", async () => {
  const input = {
    ...event(),
    triggerSource: "PreSignUp_ExternalProvider",
    userName: "Google_123456789",
    request: {
      userAttributes: {
        email,
        email_verified: "true",
        "custom:google_access_token": "synthetic-ephemeral",
      },
    },
  };
  const h = harness([{ email, eligible: true }]);
  const response = await h.handler(input);
  assert.equal(h.calls[0].text, GOOGLE_ADMISSION_QUERY);
  assert.deepEqual(h.calls[0].values, [config.issuer, email]);
  assert.equal(response.response.autoVerifyEmail, false);
  for (const change of [
    { userName: "SAML_123" },
    { request: { userAttributes: { email, email_verified: "false" } } },
    {
      request: {
        userAttributes: {
          email,
          email_verified: "true",
          "custom:legacy_migration_id": randomUUID(),
        },
      },
    },
  ]) {
    const untrusted = harness([{ email, eligible: true }]);
    await rejected(() => untrusted.handler({ ...input, ...change }));
    assert.equal(untrusted.calls.length, 0);
  }
  await rejected(() => harness([{ email, eligible: false }]).handler(input));
});

test("registered-email admission cannot bypass the exact pool/client/provider gates or admit missing/ambiguous rows", async () => {
  const input = {
    ...event(),
    triggerSource: "PreSignUp_ExternalProvider",
    userName: "Google_123456789",
    request: { userAttributes: { email, email_verified: "true" } },
  };
  for (const change of [
    { userPoolId: "other-pool" },
    { callerContext: { clientId: "other-client" } },
    { region: "us-east-1" },
    { userName: "SAML_123" },
    { request: { userAttributes: { email, email_verified: "false" } } },
  ]) {
    const h = harness([{ email, eligible: true }]);
    await rejected(() => h.handler({ ...input, ...change }));
    assert.equal(h.calls.length, 0);
  }
  for (const rows of [
    [],
    [{ email, eligible: false }],
    [
      { email, eligible: true },
      { email, eligible: true },
    ],
    [{ email: "other@example.test", eligible: true }],
  ])
    await rejected(() => harness(rows).handler(input));
  const h = harness([{ email, eligible: true }]);
  await h.handler(input);
  assert.match(
    h.calls[0].text,
    /access_registered_google_admissions WHERE email=\$2/,
  );
  assert.deepEqual(h.calls[0].values, [config.issuer, email]);
});

test("DB failures and deadlines expose only the fixed admission error", async () => {
  const handler = createAdmissionHandler({
    env,
    clock: () => now,
    budgetMs: 5,
    createPool: () => ({
      on() {},
      end: async () => {},
      connect: async () => {
        throw new Error("private database URL / password");
      },
    }),
  });
  await rejected(() => handler(event()));
  const timeout = createAdmissionHandler({
    env,
    clock: () => now,
    budgetMs: 5,
    createPool: () => ({
      on() {},
      end: async () => {},
      connect: () => new Promise(() => {}),
    }),
  });
  await rejected(() => timeout(event()));
});

test("key parser refuses wrong asymmetric key types without accepting an algorithm downgrade", () => {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = {
    ...env,
    ENROLLMENT_PROOF_PUBLIC_KEYS_JSON: JSON.stringify({
      v1: rsa.publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64"),
    }),
  };
  assert.throws(
    () => verifyEnrollmentProof(proof(), config, other, email, now),
    { message: ADMISSION_ERROR },
  );
});
