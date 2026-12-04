import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto";
import test from "node:test";
import bcrypt from "bcryptjs";
import {
  PRODUCTION_TARGET as target,
  createProductionHandler,
} from "../production/handler.mjs";
import {
  QUERY,
  TEST_TARGET,
  configuration as previewConfiguration,
} from "../src/migration.mjs";
import {
  GOOGLE_ADMISSION_QUERY,
  MIGRATION_ADMISSION_QUERY,
  NATIVE_ADMISSION_QUERY,
} from "../src/admission.mjs";

const arn = `arn:aws:lambda:${target.region}:${target.account}:function:${target.functionName}`;
const email = "existing@example.invalid";
const password = randomBytes(24).toString("base64url");
const hash = await bcrypt.hash(password, 4);
const enrollment = randomUUID();
const migrationId = randomUUID();
const keys = generateKeyPairSync("ed25519");
const url = new URL(
  `postgresql://${target.databaseHost}/${target.databaseName}`,
);
url.username = target.databaseUser;
url.password = randomBytes(32).toString("hex");
url.searchParams.set("sslmode", "verify-full");

const environment = {
  AWS_LAMBDA_FUNCTION_NAME: target.functionName,
  AWS_REGION: target.region,
  COGNITO_USER_POOL_ID: target.poolId,
  COGNITO_CLIENT_ID: target.clientId,
  EXPECTED_DATABASE_HOST: target.databaseHost,
  MIGRATION_DATABASE_URL: url.href,
  ENROLLMENT_PROOF_PUBLIC_KEYS_JSON: JSON.stringify({
    current: keys.publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  }),
};
const migration = {
  triggerSource: "UserMigration_Authentication",
  userPoolId: target.poolId,
  region: target.region,
  callerContext: { clientId: target.clientId },
  userName: email,
  request: { password },
};
const google = {
  ...migration,
  triggerSource: "PreSignUp_ExternalProvider",
  userName: "Google_01234",
  request: { userAttributes: { email, email_verified: "true" } },
};

function harness(env, rows = []) {
  const calls = [];
  const handler = createProductionHandler({
    env,
    createPool(options) {
      calls.push({ options });
      return {
        on() {},
        end: async () => {},
        connect: async () => ({
          release() {},
          query: async (query) => {
            calls.push({ query });
            return { rows };
          },
        }),
      };
    },
  });
  return { handler, calls };
}

function signedInvitation() {
  const iat = Math.floor(Date.now() / 1000);
  const parts = [
    { alg: "EdDSA", kid: "current", typ: "access-enrollment+jwt" },
    {
      v: 1,
      iss: "dashboard360-enrollment",
      aud: "cognito-presignup",
      pool: target.poolId,
      client: target.clientId,
      email,
      enrollment,
      purpose: "native_signup",
      iat,
      exp: iat + 90,
    },
  ].map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"));
  const payload = parts.join(".");
  return `${payload}.${sign(null, Buffer.from(payload), keys.privateKey).toString("base64url")}`;
}

test("production password migration uses the pinned reader with read-only TLS", async () => {
  const h = harness(environment, [
    { migration_id: migrationId, email, password_hash: hash },
  ]);
  const result = await h.handler(migration, { invokedFunctionArn: arn });
  assert.equal(result.response.messageAction, "SUPPRESS");
  assert.deepEqual(result.response.userAttributes, {
    email,
    email_verified: "false",
    "custom:legacy_migration_id": migrationId,
  });
  const [connection, call] = h.calls;
  assert.equal(connection.options.user, target.databaseUser);
  assert.equal(connection.options.database, target.databaseName);
  assert.equal(connection.options.application_name, target.functionName);
  assert.equal(connection.options.ssl.rejectUnauthorized, true);
  assert.equal(connection.options.ssl.servername, target.databaseHost);
  assert.match(connection.options.options, /default_transaction_read_only=on/);
  assert.deepEqual(call.query, {
    text: QUERY,
    values: [
      `https://cognito-idp.${target.region}.amazonaws.com/${target.poolId}`,
      email,
    ],
  });
  const admission = harness(environment, [{ email, eligible: true }]);
  const followup = await admission.handler(
    {
      triggerSource: "PreSignUp_AdminCreateUser",
      userPoolId: target.poolId,
      region: target.region,
      callerContext: { clientId: "CLIENT_ID_NOT_APPLICABLE" },
      userName: randomUUID(),
      request: {
        userAttributes: result.response.userAttributes,
        validationData: null,
      },
    },
    { invokedFunctionArn: arn },
  );
  assert.deepEqual(admission.calls[1].query, {
    text: MIGRATION_ADMISSION_QUERY,
    values: [
      `https://cognito-idp.${target.region}.amazonaws.com/${target.poolId}`,
      email,
      migrationId,
    ],
  });
  assert.deepEqual(followup.response, {
    autoConfirmUser: false,
    autoVerifyEmail: false,
    autoVerifyPhone: false,
  });
});

test("production signup checks the native invitation or verified Google account", async () => {
  const rows = [
    {
      enrollment_id: enrollment,
      email,
      purpose: "native_signup",
      status: "pending",
      expires_at: new Date(Date.now() + 600_000),
      eligible: true,
    },
  ];
  const native = harness(environment, rows);
  const event = {
    ...migration,
    triggerSource: "PreSignUp_SignUp",
    request: {
      userAttributes: { email },
      clientMetadata: { enrollment_proof: signedInvitation() },
    },
  };
  const accepted = await native.handler(event, {
    invokedFunctionArn: arn + ":1",
  });
  assert.equal(accepted.response.autoConfirmUser, false);
  assert.equal(native.calls[1].query.text, NATIVE_ADMISSION_QUERY);
  const registered = harness(environment, [{ email, eligible: true }]);
  await registered.handler(google, { invokedFunctionArn: arn + ":live" });
  assert.equal(registered.calls[1].query.text, GOOGLE_ADMISSION_QUERY);
  await assert.rejects(
    harness(environment).handler(google, { invokedFunctionArn: arn }),
    /Registration not approved/,
  );
  await assert.rejects(
    harness(environment).handler(migration, { invokedFunctionArn: arn }),
    /Authentication failed/,
  );
});

test("production handlers reject drift, preview configuration and unapproved events before a connection", async () => {
  assert.throws(() => previewConfiguration(environment));
  const invalidArn = [
    undefined,
    arn.replace(target.account, "000000000000"),
    arn.replace(target.functionName, TEST_TARGET.functionName),
    arn.replace(target.region, "us-east-1"),
    arn + "-other",
    arn + ":invalid:part",
  ];
  const envChanges = [
    { AWS_LAMBDA_FUNCTION_NAME: TEST_TARGET.functionName },
    { AWS_REGION: "us-east-1" },
    { COGNITO_USER_POOL_ID: TEST_TARGET.poolId },
    { COGNITO_CLIENT_ID: "other" },
    { EXPECTED_DATABASE_HOST: TEST_TARGET.databaseHost },
    { ACCESS_ENROLLMENT_PREVIEW: "true" },
    { ACCESS_ENROLLMENT_DATABASE_TARGET: "staging" },
    { MIGRATION_DATABASE_SECRET_ARN: "unused" },
    { MIGRATION_DATABASE_URL: "" },
  ];
  for (const [key, value] of Object.entries({
    username: "app_owner",
    pathname: "/other",
    hostname: TEST_TARGET.databaseHost,
    search: "?sslmode=disable",
    port: "5433",
  })) {
    const badUrl = new URL(url);
    badUrl[key] = value;
    envChanges.push({ MIGRATION_DATABASE_URL: badUrl.href });
  }
  for (const event of [migration, google]) {
    const expected =
      event === migration
        ? /Authentication failed/
        : /Registration not approved/;
    for (const invokedFunctionArn of invalidArn) {
      const h = harness(environment);
      await assert.rejects(h.handler(event, { invokedFunctionArn }), expected);
      assert.equal(h.calls.length, 0);
    }
    for (const change of envChanges) {
      const h = harness({ ...environment, ...change });
      await assert.rejects(
        h.handler(event, { invokedFunctionArn: arn }),
        expected,
      );
      assert.equal(h.calls.length, 0);
    }
    for (const change of [
      { userPoolId: TEST_TARGET.poolId },
      { region: "us-east-1" },
      { callerContext: { clientId: "other" } },
    ]) {
      const h = harness(environment);
      await assert.rejects(
        h.handler({ ...event, ...change }, { invokedFunctionArn: arn }),
        expected,
      );
      assert.equal(h.calls.length, 0);
    }
  }
  for (const triggerSource of [
    "PreSignUp_AdminCreateUser",
    "UserMigration_ForgotPassword",
  ]) {
    const h = harness(environment);
    await assert.rejects(
      h.handler({ ...migration, triggerSource }, { invokedFunctionArn: arn }),
    );
    assert.equal(h.calls.length, 0);
  }
});

test("malformed events and missing recipient proofs receive redacted errors without a query", async () => {
  const h = harness(environment);
  for (const source of [null, 123, true, {}]) {
    await assert.rejects(
      h.handler(
        { ...migration, triggerSource: source },
        { invokedFunctionArn: arn },
      ),
      { message: "Authentication failed" },
    );
  }
  for (const event of [
    {
      ...google,
      request: { userAttributes: { email, email_verified: "false" } },
    },
    {
      ...migration,
      triggerSource: "PreSignUp_SignUp",
      request: { userAttributes: { email } },
    },
  ]) {
    await assert.rejects(h.handler(event, { invokedFunctionArn: arn }), {
      message: "Registration not approved",
    });
  }
  assert.equal(h.calls.length, 0);
});
