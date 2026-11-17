// Opt-in live acceptance for synthetic accounts only. Never run before deployment review.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import {
  TEST_TARGET as target,
  databaseConfiguration,
} from "./src/migration.mjs";

// AWS explicitly supports success+label addresses for Cognito test messages:
// https://docs.aws.amazon.com/cognito/latest/developerguide/signing-up-users-in-your-app.html
// The simulator accepts delivery but does not expose the OTP to this harness.
const backend = fileURLToPath(new URL("../../gcp-backend/", import.meta.url));
const requireBackend = createRequire(path.join(backend, "package.json"));
const bcrypt = requireBackend("bcrypt");
const env = requireBackend("dotenv").parse(
  fs.readFileSync(path.join(backend, "staging.env")),
);
const option = (name) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const profile = option("--profile") ?? "dev";
const clientId = "6sja61u4oh8e2oqi0qpgtm7t5k";
const issuer = `https://cognito-idp.${target.region}.amazonaws.com/${target.poolId}`;
const functionArn = `arn:aws:lambda:${target.region}:${target.account}:function:${target.functionName}`;
const marker = "custom:legacy_migration_id";
const role = "dashboard360_cognito_migration_test";
const summary = {
  passed: false,
  guardsPassed: false,
  directInvocationCount: 0,
  fixtureCount: 0,
  lambdaDurationsMs: {},
  lambdaWallLatenciesMs: {},
  checks: {},
  cleanup: {
    cognitoProfilesRemoved: 0,
    databaseFixturesRemoved: 0,
    complete: false,
  },
  successfulOtpCompletionTested: false,
  simulatorCodesReadable: false,
};
let stage = "guards";
let output;
let db;
let account;
let cognitoAttempted = false;
let initialProfileAbsent = false;
const userIds = [];

class HarnessFailure extends Error {
  constructor(code) {
    super(code);
    this.safeCode = code;
  }
}
const check = (condition, code) => {
  if (!condition) throw new HarnessFailure(code);
};
const awsCodes = new Set([
  "AccessDenied",
  "AccessDeniedException",
  "ExpiredToken",
  "ExpiredTokenException",
  "InvalidClientTokenId",
  "UnrecognizedClientException",
  "ResourceNotFoundException",
  "UserNotFoundException",
  "UserLambdaValidationException",
  "NotAuthorizedException",
  "InvalidLambdaResponseException",
  "UnexpectedLambdaException",
  "TooManyRequestsException",
  "CodeMismatchException",
  "InvalidParameterException",
  "ServiceException",
  "InternalErrorException",
  "ForbiddenException",
  "InvalidEmailRoleAccessPolicyException",
]);
function safeFailureCode(error) {
  if (error instanceof HarnessFailure) return error.safeCode;
  const code = awsErrorCode(error);
  return awsCodes.has(code) ? `aws_${code}` : "unclassified_failure";
}
function withPrivateAwsFiles(input, operation) {
  check(Boolean(output), "private_output_directory_required");
  const directory = fs.mkdtempSync(path.join(output, ".aws-call-"));
  fs.chmodSync(directory, 0o700);
  try {
    const inputFile = path.join(directory, "input.json");
    const responseFile = path.join(directory, "response.json");
    fs.writeFileSync(inputFile, JSON.stringify(input), {
      mode: 0o600,
      flag: "wx",
    });
    fs.writeFileSync(responseFile, "", { mode: 0o600, flag: "wx" });
    return operation(inputFile, responseFile);
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {
      throw new HarnessFailure("temporary_aws_files_cleanup_failed");
    }
  }
}
const prefix = [
  "--profile",
  profile,
  "--region",
  target.region,
  "--no-cli-pager",
  "--output",
  "json",
  "--cli-binary-format",
  "base64",
];
function aws(service, operation, input = {}, query) {
  // Some macOS AWS CLI installs cannot reopen Node's /dev/stdin pipe.
  // Private files avoid that restriction and never put credentials in argv.
  return withPrivateAwsFiles(input, (inputFile) => {
    const args = [
      ...prefix,
      service,
      operation,
      "--cli-input-json",
      `file://${inputFile}`,
    ];
    if (query) args.push("--query", query);
    const result = execFileSync("aws", args, {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return result.trim() ? JSON.parse(result) : {};
  });
}
function awsErrorCode(error) {
  return /\(([A-Za-z0-9]+)\) when calling/.exec(
    String(error.stderr ?? ""),
  )?.[1];
}
async function invoke(label, email, password, expectedSuccess) {
  const event = {
    version: "1",
    triggerSource: "UserMigration_Authentication",
    region: target.region,
    userPoolId: target.poolId,
    callerContext: { clientId },
    userName: email,
    request: { password },
    response: {},
  };
  // The response repeats this synthetic password. Keep its file mode 0600,
  // read it only in memory, and remove the whole 0700 call directory in finally.
  const started = performance.now();
  const { metadata, body } = withPrivateAwsFiles(
    event,
    (inputFile, responseFile) => {
      const raw = execFileSync(
        "aws",
        [
          ...prefix,
          "lambda",
          "invoke",
          "--function-name",
          target.functionName,
          "--invocation-type",
          "RequestResponse",
          "--log-type",
          "Tail",
          "--payload",
          `fileb://${inputFile}`,
          responseFile,
        ],
        {
          encoding: "utf8",
          timeout: 30_000,
          maxBuffer: 2 * 1024 * 1024,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      return {
        metadata: JSON.parse(raw),
        body: JSON.parse(fs.readFileSync(responseFile, "utf8")),
      };
    },
  );
  summary.lambdaWallLatenciesMs[label] = Number(
    (performance.now() - started).toFixed(3),
  );
  check(metadata?.StatusCode === 200, "lambda_invocation_failed");
  const logs = Buffer.from(metadata.LogResult ?? "", "base64").toString("utf8");
  const duration = /REPORT[^\n]*?\bDuration:\s*([\d.]+)\s*ms/.exec(logs);
  summary.directInvocationCount++;
  summary.lambdaDurationsMs[label] =
    duration && Number.isFinite(Number(duration[1]))
      ? Number(duration[1])
      : null;
  if (label === "firstValid")
    summary.checks.lambdaColdStartObserved =
      Boolean(duration) && /\bInit Duration:\s*[\d.]+\s*ms/.test(logs);
  if (expectedSuccess) {
    const response = body.response;
    check(
      !metadata.FunctionError &&
        response?.finalUserStatus === "CONFIRMED" &&
        response.messageAction === "SUPPRESS" &&
        response.forceAliasCreation === false,
      "unexpected_migration_success_shape",
    );
    check(
      response.userAttributes?.email === account.email &&
        response.userAttributes.email_verified === "false" &&
        response.userAttributes[marker] === account.migrationId,
      "migration_provenance_mismatch",
    );
    check(
      Object.keys(response.userAttributes).sort().join(",") ===
        [marker, "email", "email_verified"].sort().join(","),
      "unexpected_migration_attributes",
    );
  } else
    check(
      Boolean(metadata.FunctionError) &&
        body.errorMessage === "Authentication failed",
      "denial_not_generic",
    );
  summary.checks[label] = true;
}
function secretHash(username) {
  return createHmac("sha256", env.COGNITO_CLIENT_SECRET)
    .update(username + clientId)
    .digest("base64");
}
async function nativeRequest(operation, body) {
  const response = await fetch(
    `https://cognito-idp.${target.region}.amazonaws.com/`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": `AWSCognitoIdentityProviderService.${operation}`,
      },
      body: JSON.stringify({ ClientId: clientId, ...body }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  const data = await response.json();
  return {
    ok: response.ok,
    data,
    errorCode: String(data.__type ?? "")
      .split("#")
      .at(-1),
  };
}
const initiate = () =>
  nativeRequest("InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH",
    AuthParameters: {
      USERNAME: account.email,
      PASSWORD: account.password,
      SECRET_HASH: secretHash(account.email),
    },
  });
function readSyntheticProfile() {
  try {
    return aws(
      "cognito-idp",
      "admin-get-user",
      { UserPoolId: target.poolId, Username: account.email },
      "{Username:Username,Enabled:Enabled,UserStatus:UserStatus,Attributes:UserAttributes[?Name=='email' || Name=='custom:legacy_migration_id']}",
    );
  } catch (error) {
    if (awsErrorCode(error) === "UserNotFoundException") return null;
    throw error;
  }
}
function ownedProfile(record) {
  const attributes = Object.fromEntries(
    (record?.Attributes ?? []).map((item) => [item.Name, item.Value]),
  );
  return (
    initialProfileAbsent &&
    attributes.email === account.email &&
    attributes[marker] === account.migrationId
  );
}
async function unchangedAccount() {
  const result = await db.query(
    `SELECT u.auth_policy,u.role,u.password_hash=$2 AS hash_unchanged,
    u.legacy_auth_valid_after IS NULL AS legacy_cutoff_unchanged,c.native_completed_at IS NULL AS migration_pending,
    (SELECT count(*)::int FROM public.auth_sessions WHERE user_id=u.id) AS sessions,
    (SELECT count(*)::int FROM public.user_auth_identities WHERE user_id=u.id) AS identities
    FROM public.users u JOIN public.cognito_migration_accounts c ON c.user_id=u.id
    WHERE u.id=$1 AND c.issuer=$3 AND c.migration_id=$4`,
    [account.id, account.hash, issuer, account.migrationId],
  );
  const row = result.rows[0];
  check(
    result.rowCount === 1 &&
      row.auth_policy === "legacy" &&
      row.role === "viewer" &&
      row.hash_unchanged &&
      row.legacy_cutoff_unchanged &&
      row.migration_pending &&
      row.sessions === 0 &&
      row.identities === 0,
    "unexpected_application_cutover",
  );
}
async function fixture(email, passwordHash, active = true) {
  const result = await db.query(
    "INSERT INTO public.users(email,password_hash,role,is_active,auth_policy) VALUES ($1,$2,'viewer',$3,'legacy') RETURNING id",
    [email, passwordHash, active],
  );
  const id = String(result.rows[0].id);
  userIds.push(id);
  summary.fixtureCount++;
  return id;
}

try {
  check(
    process.argv.includes("--run-live") &&
      option("--output-dir") &&
      option("--deployment-dir") &&
      option("--expected-code-sha256"),
    "explicit_live_guards_required",
  );
  const requestedOutput = path.resolve(option("--output-dir"));
  const deployment = path.resolve(option("--deployment-dir"));
  check(
    [requestedOutput, deployment].every(
      (directory) =>
        directory.startsWith("/tmp/") ||
        directory.startsWith("/private/tmp/") ||
        directory.startsWith(path.resolve(os.tmpdir()) + path.sep),
    ),
    "private_temporary_directory_required",
  );
  output = requestedOutput;
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  check(
    env.APP_ENV === "staging" &&
      env.APP_PRODUCTION === "false" &&
      env.AUTH_MODE === "cognito",
    "preview_mode_mismatch",
  );
  check(
    env.PGHOST.replace("-pooler.", ".") === target.databaseHost &&
      env.COGNITO_REGION === target.region &&
      env.COGNITO_USER_POOL_ID === target.poolId &&
      env.COGNITO_CLIENT_ID === clientId &&
      env.COGNITO_CLIENT_SECRET,
    "preview_target_mismatch",
  );
  check(
    aws("sts", "get-caller-identity", {}, "Account") === target.account,
    "account_mismatch",
  );
  const deployed = aws(
    "lambda",
    "get-function-configuration",
    { FunctionName: target.functionName },
    "{State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256,Pool:Environment.Variables.COGNITO_USER_POOL_ID,Client:Environment.Variables.COGNITO_CLIENT_ID,Host:Environment.Variables.EXPECTED_DATABASE_HOST}",
  );
  check(
    deployed.State === "Active" &&
      deployed.LastUpdateStatus === "Successful" &&
      deployed.CodeSha256 === option("--expected-code-sha256") &&
      deployed.Pool === target.poolId &&
      deployed.Client === clientId &&
      deployed.Host === target.databaseHost,
    "deployed_function_mismatch",
  );
  const pool = aws(
    "cognito-idp",
    "describe-user-pool",
    { UserPoolId: target.poolId },
    "UserPool.{Name:Name,MfaConfiguration:MfaConfiguration,Migration:LambdaConfig.UserMigration}",
  );
  check(
    pool.Name === "dashboard360-test" &&
      pool.MfaConfiguration === "ON" &&
      pool.Migration === functionArn,
    "pool_mismatch",
  );
  const client = aws(
    "cognito-idp",
    "describe-user-pool-client",
    { UserPoolId: target.poolId, ClientId: clientId },
    "UserPoolClient.{Flows:ExplicitAuthFlows,Read:ReadAttributes,Write:WriteAttributes}",
  );
  check(
    client.Flows.includes("ALLOW_USER_PASSWORD_AUTH") &&
      client.Read.includes(marker) &&
      !client.Write.includes(marker),
    "client_mismatch",
  );
  const readerConfig = databaseConfiguration(
    fs.readFileSync(path.join(deployment, "database-secret.json"), "utf8"),
    { databaseHost: target.databaseHost },
  );
  check(
    readerConfig.user === role && readerConfig.database === env.PGDATABASE,
    "reader_target_mismatch",
  );
  db = new pg.Client({
    host: target.databaseHost,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
    ssl: { rejectUnauthorized: true, servername: target.databaseHost },
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
  });
  await db.connect();
  summary.guardsPassed = true;
  stage = "create_fixture";
  const password = `Synthetic!7-${randomBytes(20).toString("hex")}`;
  const email = `success+migration-${randomUUID()}@simulator.amazonses.com`;
  account = {
    email,
    password,
    hash: await bcrypt.hash(password, 12),
    migrationId: randomUUID(),
  };
  account.id = await fixture(email, account.hash);
  await db.query(
    `INSERT INTO public.cognito_migration_accounts(migration_id,user_id,issuer,email,password_hash_fingerprint)
    VALUES ($1,$2,$3,$4,encode(sha256(convert_to($5,'UTF8')),'hex'))`,
    [account.migrationId, account.id, issuer, email, account.hash],
  );
  check(readSyntheticProfile() === null, "synthetic_profile_already_exists");
  initialProfileAbsent = true;

  stage = "direct_lambda_cases";
  await invoke("firstValid", email, password, true);
  await invoke("wrongPasswordDenied", email, password + "wrong", false);
  await invoke(
    "unknownDenied",
    `success+missing-${randomUUID()}@simulator.amazonses.com`,
    password,
    false,
  );
  await db.query("UPDATE public.users SET is_active=false WHERE id=$1", [
    account.id,
  ]);
  try {
    await invoke("inactiveDenied", email, password, false);
  } finally {
    await db.query("UPDATE public.users SET is_active=true WHERE id=$1", [
      account.id,
    ]);
  }
  await db.query("UPDATE public.users SET password_hash=$2 WHERE id=$1", [
    account.id,
    await bcrypt.hash(randomUUID(), 12),
  ]);
  try {
    await invoke("changedHashDenied", email, password, false);
  } finally {
    await db.query("UPDATE public.users SET password_hash=$2 WHERE id=$1", [
      account.id,
      account.hash,
    ]);
  }
  for (const active of [true, false]) {
    const duplicate = await fixture(email.toUpperCase(), account.hash, active);
    try {
      await invoke(
        active ? "activeDuplicateDenied" : "inactiveDuplicateDenied",
        email,
        password,
        false,
      );
    } finally {
      await db.query("DELETE FROM public.users WHERE id=$1", [duplicate]);
    }
  }
  await unchangedAccount();
  summary.checks.directInvocationsDidNotCutOverAccount = true;

  stage = "restricted_database_login";
  const reader = new pg.Client(readerConfig);
  try {
    await reader.connect();
    const eligible = await reader.query(
      "SELECT migration_id FROM public.cognito_migration_credentials WHERE issuer=$1 AND email=$2",
      [issuer, email],
    );
    check(
      eligible.rowCount === 1 &&
        eligible.rows[0].migration_id === account.migrationId,
      "restricted_view_unreadable",
    );
    let denied = false;
    try {
      await reader.query("SELECT id FROM public.users WHERE id=$1", [
        account.id,
      ]);
    } catch (error) {
      denied = error.code === "42501";
    }
    check(denied, "base_users_access_not_denied");
    const readonly = await reader.query("SHOW default_transaction_read_only");
    check(
      readonly.rows[0].default_transaction_read_only === "on",
      "reader_not_readonly",
    );
    summary.checks.restrictedReaderViewOnly = true;
  } finally {
    await reader.end();
  }

  stage = "cognito_initial_password";
  cognitoAttempted = true; // Cleanup also runs when Cognito creates a user but returns an error.
  const first = await initiate();
  check(
    first.ok &&
      first.data.ChallengeName === "EMAIL_OTP" &&
      typeof first.data.Session === "string" &&
      !first.data.AuthenticationResult,
    "email_otp_not_required",
  );
  const created = readSyntheticProfile();
  check(
    ownedProfile(created) && created.Enabled === true,
    "created_profile_not_owned",
  );
  summary.checks.realCognitoEmailOtpRequired = true;
  await unchangedAccount();
  summary.checks.noLocalSessionBeforeMfa = true;
  stage = "cognito_wrong_code";
  const challengeUsername =
    first.data.ChallengeParameters?.USERNAME ??
    first.data.ChallengeParameters?.USER_ID_FOR_SRP ??
    account.email;
  check(
    typeof challengeUsername === "string" && challengeUsername.length > 0,
    "invalid_challenge_username",
  );
  const wrong = await nativeRequest("RespondToAuthChallenge", {
    ChallengeName: "EMAIL_OTP",
    Session: first.data.Session,
    ChallengeResponses: {
      USERNAME: challengeUsername,
      SECRET_HASH: secretHash(challengeUsername),
      EMAIL_OTP_CODE: "not-a-valid-code",
    },
  });
  check(
    !wrong.ok &&
      !wrong.data.AuthenticationResult &&
      ["CodeMismatchException", "InvalidParameterException"].includes(
        wrong.errorCode,
      ),
    "wrong_code_not_rejected",
  );
  summary.checks.wrongCodeRejected = true;
  await unchangedAccount();
  summary.checks.noLocalSessionAfterFailedMfa = true;
  stage = "cognito_repeat_password";
  const repeated = await initiate();
  check(
    repeated.ok &&
      repeated.data.ChallengeName === "EMAIL_OTP" &&
      typeof repeated.data.Session === "string" &&
      !repeated.data.AuthenticationResult,
    "repeat_otp_not_required",
  );
  const again = readSyntheticProfile();
  check(
    ownedProfile(again) && again.Username === created.Username,
    "profile_changed_on_retry",
  );
  await unchangedAccount();
  summary.checks.retryPreservedProfileAndMigrationId = true;
  summary.passed = true;
} catch (error) {
  // Only our fixed assertion codes or allowlisted AWS exception names leave memory.
  summary.failureCode = safeFailureCode(error);
  summary.checks[`${stage}Passed`] = false;
  process.exitCode = 1;
} finally {
  let clean = true;
  if (account && cognitoAttempted) {
    try {
      const remaining = readSyntheticProfile();
      if (remaining) {
        check(ownedProfile(remaining), "cleanup_profile_not_owned");
        aws("cognito-idp", "admin-delete-user", {
          UserPoolId: target.poolId,
          Username: remaining.Username,
        });
        check(readSyntheticProfile() === null, "profile_cleanup_incomplete");
        summary.cleanup.cognitoProfilesRemoved++;
      }
    } catch {
      clean = false;
    }
  }
  if (db) {
    try {
      if (userIds.length) {
        await db.query("DELETE FROM public.users WHERE id=ANY($1::bigint[])", [
          userIds,
        ]);
        const remaining = await db.query(
          "SELECT count(*)::int AS n FROM public.users WHERE id=ANY($1::bigint[])",
          [userIds],
        );
        check(remaining.rows[0].n === 0, "fixture_cleanup_incomplete");
        summary.cleanup.databaseFixturesRemoved = userIds.length;
      }
    } catch {
      clean = false;
    }
    await db.end().catch(() => {
      clean = false;
    });
  }
  summary.cleanup.complete = clean;
  summary.passed = summary.passed && clean;
  if (!summary.passed) process.exitCode = 1;
  const rendered = JSON.stringify(summary, null, 2);
  if (output) {
    try {
      fs.writeFileSync(path.join(output, "live-test-summary.json"), rendered, {
        mode: 0o600,
      });
    } catch {
      process.exitCode = 1;
    }
  }
  console.log(rendered);
}
