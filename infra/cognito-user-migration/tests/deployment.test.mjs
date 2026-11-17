import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalDigest,
  desiredSettings,
  requireInvokePolicy,
  requireLogsOnlyRole,
  requireReviewedTarget,
  requireAdmissionDatabasePrivileges,
} from "../deploy-admission-test.mjs";
import {
  TEST_TARGET,
  configuration,
  databaseConfiguration,
} from "../src/migration.mjs";
import { ACCESS_TEST_TARGET } from "../src/access-test-target.mjs";

test("admission database role requires exactly four projection reads and no table, write or inherited authority", () => {
  const target = { database: "synthetic", databaseUser: "synthetic_reader" };
  const privileges = {
    database: target.database,
    role: target.databaseUser,
    read_only: "on",
    migration_read: true,
    native_read: true,
    google_read: true,
    registered_google_read: true,
    other_reads: 0,
    writes: 0,
  };
  const role = {
    rolsuper: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    memberships: 0,
  };
  requireAdmissionDatabasePrivileges(privileges, role, target);
  for (const change of [
    { registered_google_read: false },
    { registered_google_read: undefined },
    { google_read: false },
    { other_reads: 1 },
    { writes: 1 },
    { read_only: "off" },
    { role: "owner" },
  ])
    assert.throws(
      () =>
        requireAdmissionDatabasePrivileges(
          { ...privileges, ...change },
          role,
          target,
        ),
      /DATABASE_PRIVILEGES_NOT_RESTRICTED/,
    );
  for (const change of [
    { rolsuper: true },
    { rolbypassrls: true },
    { memberships: 1 },
  ])
    assert.throws(
      () =>
        requireAdmissionDatabasePrivileges(
          privileges,
          { ...role, ...change },
          target,
        ),
      /DATABASE_ROLE_NOT_RESTRICTED/,
    );
});

test("configuration fingerprints ignore object-key ordering but preserve values and array order", () => {
  const original = {
    Environment: { Variables: { beta: "two", alpha: "one" } },
    Role: "same",
    values: [1, 2],
  };
  const reordered = {
    values: [1, 2],
    Role: "same",
    Environment: { Variables: { alpha: "one", beta: "two" } },
  };
  assert.equal(canonicalDigest(original), canonicalDigest(reordered));
  assert.notEqual(
    canonicalDigest(original),
    canonicalDigest({ ...reordered, values: [2, 1] }),
  );
  assert.notEqual(
    canonicalDigest(original),
    canonicalDigest({
      ...reordered,
      Environment: { Variables: { alpha: "changed", beta: "two" } },
    }),
  );
  assert.equal(
    canonicalDigest(Buffer.from("archive")),
    canonicalDigest("archive"),
  );
});

test("admission deployment and runtime reject an unreviewed clone before cloud/DB access", () => {
  assert.throws(
    () =>
      requireReviewedTarget({
        ...ACCESS_TEST_TARGET,
        databaseHost: "",
        branchId: "",
        sourceBranchId: "",
      }),
    /UNREVIEWED_TEST_TARGET/,
  );
  const target = {
    ...ACCESS_TEST_TARGET,
    databaseHost: "ep-synthetic-test.c-2.us-east-1.aws.neon.tech",
    branchId: "br-synthetic-child",
    sourceBranchId: "br-synthetic-parent",
  };
  assert.doesNotThrow(() => requireReviewedTarget(target));
  for (const change of [
    { databaseHost: TEST_TARGET.databaseHost },
    { branchId: target.sourceBranchId },
    { databaseUser: "neondb_owner" },
    { clientId: "other" },
  ])
    assert.throws(() => requireReviewedTarget({ ...target, ...change }));
  assert.throws(
    () =>
      configuration({
        AWS_REGION: TEST_TARGET.region,
        COGNITO_USER_POOL_ID: TEST_TARGET.poolId,
        COGNITO_CLIENT_ID: ACCESS_TEST_TARGET.clientId,
        EXPECTED_DATABASE_HOST: "unreviewed.neon.tech",
        MIGRATION_DATABASE_URL: "postgresql://not-used",
        ACCESS_ENROLLMENT_PREVIEW: "true",
      }),
    /Authentication failed/,
  );
});

test("reviewed copy runtime accepts only its exact host and preserves original test target", () => {
  assert.doesNotThrow(() => requireReviewedTarget());
  const base = {
    AWS_REGION: TEST_TARGET.region,
    COGNITO_USER_POOL_ID: TEST_TARGET.poolId,
    COGNITO_CLIENT_ID: ACCESS_TEST_TARGET.clientId,
    MIGRATION_DATABASE_URL: "postgresql://not-used",
  };
  assert.doesNotThrow(() =>
    configuration({
      ...base,
      EXPECTED_DATABASE_HOST: ACCESS_TEST_TARGET.databaseHost,
      ACCESS_ENROLLMENT_PREVIEW: "true",
    }),
  );
  assert.doesNotThrow(() =>
    configuration({
      ...base,
      EXPECTED_DATABASE_HOST: TEST_TARGET.databaseHost,
    }),
  );
  for (const change of [
    {
      ACCESS_ENROLLMENT_PREVIEW: "true",
      EXPECTED_DATABASE_HOST: TEST_TARGET.databaseHost,
    },
    { EXPECTED_DATABASE_HOST: ACCESS_TEST_TARGET.databaseHost },
    {
      ACCESS_ENROLLMENT_PREVIEW: "true",
      EXPECTED_DATABASE_HOST: `evil-${ACCESS_TEST_TARGET.databaseHost}`,
    },
  ])
    assert.throws(
      () => configuration({ ...base, ...change }),
      /Authentication failed/,
    );
});

test("explicit staging enrollment accepts only the original exact test database and pinned client", () => {
  const env = {
    AWS_REGION: TEST_TARGET.region,
    COGNITO_USER_POOL_ID: TEST_TARGET.poolId,
    COGNITO_CLIENT_ID: ACCESS_TEST_TARGET.clientId,
    ACCESS_ENROLLMENT_PREVIEW: "true",
    ACCESS_ENROLLMENT_DATABASE_TARGET: "staging",
    EXPECTED_DATABASE_HOST: TEST_TARGET.databaseHost,
    MIGRATION_DATABASE_URL: `postgresql://${ACCESS_TEST_TARGET.databaseUser}:synthetic@${TEST_TARGET.databaseHost}/neondb?sslmode=verify-full`,
  };
  const config = configuration(env);
  const database = databaseConfiguration(
    JSON.stringify({ DATABASE_URL: config.databaseUrl }),
    config,
  );
  assert.equal(config.databaseHost, TEST_TARGET.databaseHost);
  assert.equal(config.clientId, ACCESS_TEST_TARGET.clientId);
  assert.equal(database.host, TEST_TARGET.databaseHost);
  assert.equal(database.user, ACCESS_TEST_TARGET.databaseUser);
  assert.equal(database.ssl.rejectUnauthorized, true);
  assert.equal(database.ssl.servername, TEST_TARGET.databaseHost);
  assert.match(database.options, /default_transaction_read_only=on/);
  for (const change of [
    { ACCESS_ENROLLMENT_PREVIEW: undefined },
    { ACCESS_ENROLLMENT_PREVIEW: "false" },
    { ACCESS_ENROLLMENT_DATABASE_TARGET: undefined },
    { ACCESS_ENROLLMENT_DATABASE_TARGET: "isolated" },
    { ACCESS_ENROLLMENT_DATABASE_TARGET: "production" },
    { ACCESS_ENROLLMENT_DATABASE_TARGET: "" },
    { EXPECTED_DATABASE_HOST: ACCESS_TEST_TARGET.databaseHost },
    { EXPECTED_DATABASE_HOST: `evil-${TEST_TARGET.databaseHost}` },
    { EXPECTED_DATABASE_HOST: "production.neon.tech" },
    { COGNITO_CLIENT_ID: "otherclient" },
    { COGNITO_USER_POOL_ID: "us-west-2_other" },
    { AWS_REGION: "us-east-1" },
    {
      MIGRATION_DATABASE_URL: undefined,
      MIGRATION_DATABASE_SECRET_ARN:
        "arn:aws:secretsmanager:us-west-2:000000000000:secret:other-123456",
    },
  ])
    assert.throws(
      () => configuration({ ...env, ...change }),
      /Authentication failed/,
    );
  assert.throws(
    () =>
      databaseConfiguration(
        JSON.stringify({
          DATABASE_URL: env.MIGRATION_DATABASE_URL.replace(
            TEST_TARGET.databaseHost,
            ACCESS_TEST_TARGET.databaseHost,
          ),
        }),
        config,
      ),
    /Authentication failed/,
  );
  assert.doesNotThrow(() =>
    configuration({
      ...env,
      ACCESS_ENROLLMENT_DATABASE_TARGET: "isolated",
      EXPECTED_DATABASE_HOST: ACCESS_TEST_TARGET.databaseHost,
    }),
  );
});

test("deployment preserves unrelated pool/client settings and only adds the guard and3040 callback/logout", () => {
  const arn = `arn:aws:lambda:${TEST_TARGET.region}:${TEST_TARGET.account}:function:${TEST_TARGET.functionName}`;
  const pool = {
    Id: TEST_TARGET.poolId,
    Name: "dashboard360-test",
    MfaConfiguration: "ON",
    AdminCreateUserConfig: {
      AllowAdminCreateUserOnly: true,
      InviteMessageTemplate: { EmailSubject: "preserve" },
    },
    LambdaConfig: { UserMigration: arn, PostAuthentication: "preserve" },
    EmailConfiguration: { EmailSendingAccount: "DEVELOPER" },
  };
  const client = {
    UserPoolId: TEST_TARGET.poolId,
    ClientId: ACCESS_TEST_TARGET.clientId,
    ExplicitAuthFlows: ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    SupportedIdentityProviders: ["COGNITO", "Google"],
    ReadAttributes: ["email", "custom:legacy_migration_id"],
    WriteAttributes: ["email"],
    CallbackURLs: ["http://localhost:3010/api/auth/cognito/callback"],
    LogoutURLs: ["http://localhost:3010/"],
    AccessTokenValidity: 5,
  };
  const result = desiredSettings(pool, client, arn);
  assert.deepEqual(result.pool, {
    ...pool,
    LambdaConfig: { ...pool.LambdaConfig, PreSignUp: arn },
  });
  assert.deepEqual(result.client, {
    ...client,
    CallbackURLs: [
      ...client.CallbackURLs,
      "http://localhost:3040/api/auth/cognito/callback",
    ],
    LogoutURLs: [...client.LogoutURLs, "http://localhost:3040/"],
  });
  assert.equal(pool.LambdaConfig.PreSignUp, undefined);
  for (const change of [
    { MfaConfiguration: "OFF" },
    { Id: "production" },
    { LambdaConfig: { UserMigration: arn, PreSignUp: "another-function" } },
  ])
    assert.throws(() => desiredSettings({ ...pool, ...change }, client, arn));
  assert.throws(() =>
    desiredSettings(
      pool,
      {
        ...client,
        WriteAttributes: [
          ...client.WriteAttributes,
          "custom:legacy_migration_id",
        ],
      },
      arn,
    ),
  );
});

test("deployment reuses only Lambda-trusted logs-only roles and rejects added authority", () => {
  const role = {
    AssumeRolePolicyDocument: {
      Statement: [
        {
          Effect: "Allow",
          Action: "sts:AssumeRole",
          Principal: { Service: "lambda.amazonaws.com" },
        },
      ],
    },
  };
  const logs = {
    Statement: [
      {
        Effect: "Allow",
        Action: [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents",
        ],
        Resource: "*",
      },
    ],
  };
  assert.doesNotThrow(() => requireLogsOnlyRole(role, [logs]));
  for (const action of [
    "*",
    "cognito-idp:AdminCreateUser",
    "secretsmanager:GetSecretValue",
    "s3:GetObject",
  ])
    assert.throws(
      () =>
        requireLogsOnlyRole(role, [
          { Statement: [{ Effect: "Allow", Action: action, Resource: "*" }] },
        ]),
      /ROLE_IS_NOT_LOGS_ONLY/,
    );
  assert.throws(
    () =>
      requireLogsOnlyRole(
        {
          AssumeRolePolicyDocument: {
            Statement: [
              {
                Effect: "Allow",
                Action: "sts:AssumeRole",
                Principal: { AWS: "*" },
              },
            ],
          },
        },
        [logs],
      ),
    /UNEXPECTED_ROLE_TRUST/,
  );
});

test("existing invoke grant must bind exact function, pool and account; wildcard grants are rejected", () => {
  const functionArn = `arn:aws:lambda:${TEST_TARGET.region}:${TEST_TARGET.account}:function:${TEST_TARGET.functionName}`;
  const poolArn = `arn:aws:cognito-idp:${TEST_TARGET.region}:${TEST_TARGET.account}:userpool/${TEST_TARGET.poolId}`;
  const statement = {
    Effect: "Allow",
    Action: "lambda:InvokeFunction",
    Resource: functionArn,
    Principal: { Service: "cognito-idp.amazonaws.com" },
    Condition: {
      ArnLike: { "AWS:SourceArn": poolArn },
      StringEquals: { "AWS:SourceAccount": TEST_TARGET.account },
    },
  };
  assert.doesNotThrow(() =>
    requireInvokePolicy({ Statement: [statement] }, functionArn, poolArn),
  );
  for (const change of [
    { Resource: "*" },
    { Principal: "*" },
    {
      Condition: {
        ArnLike: { "AWS:SourceArn": "*" },
        StringEquals: { "AWS:SourceAccount": TEST_TARGET.account },
      },
    },
    { Condition: { ArnLike: { "AWS:SourceArn": poolArn } } },
  ])
    assert.throws(() =>
      requireInvokePolicy(
        { Statement: [{ ...statement, ...change }] },
        functionArn,
        poolArn,
      ),
    );
});
