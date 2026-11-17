// Exercises the public Cognito SignUp API with a valid confidential-client
// secret hash but no server enrollment assertion. It must create no profile.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  canonicalDigest,
  requireReviewedTarget,
} from "./deploy-admission-test.mjs";
import { ACCESS_TEST_TARGET } from "./src/access-test-target.mjs";
import { TEST_TARGET } from "./src/migration.mjs";
import { ADMISSION_ERROR } from "./src/admission.mjs";
process.umask(0o077);
const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i < 0 ? undefined : argv[i + 1];
};
let summary = { ok: false, failureCode: "PUBLIC_SIGNUP_PREFLIGHT_FAILED" };
let output;
try {
  assert(argv.includes("--apply"));
  requireReviewedTarget();
  output = path.resolve(arg("--output-dir"));
  const configFile = path.resolve(arg("--preview-config"));
  const recipient = arg("--recipient-email");
  assert(/^[a-z0-9._+%-]+@[a-z0-9.-]+$/.test(recipient));
  for (const file of [output, configFile]) {
    assert(file.startsWith("/tmp/") || file.startsWith("/private/tmp/"));
    assert(!fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.statSync(file).mode & 0o077, 0);
  }
  const read = (name) => JSON.parse(fs.readFileSync(path.join(output, name)));
  const config = JSON.parse(fs.readFileSync(configFile));
  const plan = read("admission-plan.json");
  const before = read("configuration-before.json");
  assert.deepEqual(plan.target, ACCESS_TEST_TARGET);
  assert.equal(
    read("admission-enable-receipt.json").selfRegistrationEnabled,
    true,
  );
  assert.equal(config.COGNITO_USER_POOL_ID, TEST_TARGET.poolId);
  assert.equal(config.COGNITO_CLIENT_ID, ACCESS_TEST_TARGET.clientId);
  assert.equal(config.COGNITO_ENROLLMENT_ENABLED, "false");
  const profile = arg("--profile") || "dev";
  const aws = (service, operation, input = {}) => {
    const f = path.join(output, "public-signup-aws.private.json");
    fs.writeFileSync(f, JSON.stringify(input), { mode: 0o600, flag: "wx" });
    try {
      return JSON.parse(
        execFileSync(
          "aws",
          [
            service,
            operation,
            "--profile",
            profile,
            "--region",
            TEST_TARGET.region,
            "--output",
            "json",
            "--no-cli-pager",
            "--cli-input-json",
            `file://${f}`,
          ],
          {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 30000,
          },
        ),
      );
    } finally {
      fs.rmSync(f, { force: true });
    }
  };
  const project = (operation, description) => {
    const keys = Object.keys(
      JSON.parse(
        execFileSync(
          "aws",
          ["cognito-idp", operation, "--generate-cli-skeleton", "input"],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        ),
      ),
    );
    return Object.fromEntries(
      keys.filter((k) => k in description).map((k) => [k, description[k]]),
    );
  };
  const check = () => {
    assert.equal(
      aws("sts", "get-caller-identity").Account,
      TEST_TARGET.account,
    );
    const p = aws("cognito-idp", "describe-user-pool", {
      UserPoolId: TEST_TARGET.poolId,
    }).UserPool;
    assert.deepEqual(
      { ...project("update-user-pool", p), UserPoolId: TEST_TARGET.poolId },
      read("pool-enable-reviewed.json"),
    );
    const c = aws("cognito-idp", "describe-user-pool-client", {
      UserPoolId: TEST_TARGET.poolId,
      ClientId: ACCESS_TEST_TARGET.clientId,
    }).UserPoolClient;
    assert.deepEqual(
      {
        ...project("update-user-pool-client", c),
        UserPoolId: TEST_TARGET.poolId,
        ClientId: ACCESS_TEST_TARGET.clientId,
      },
      read("client-install.json"),
    );
    assert.deepEqual(
      aws("cognito-idp", "get-user-pool-mfa-config", {
        UserPoolId: TEST_TARGET.poolId,
      }),
      before.mfa,
    );
    const l = aws("lambda", "get-function-configuration", {
      FunctionName: TEST_TARGET.functionName,
    });
    assert.equal(l.CodeSha256, plan.codeSha256);
    assert.equal(
      canonicalDigest(l.Environment.Variables),
      plan.environmentDigest,
    );
    assert.equal(l.Role, plan.roleArn);
  };
  const count = (email) => {
    const result = aws("cognito-idp", "list-users", {
      UserPoolId: TEST_TARGET.poolId,
      Filter: `email = "${email}"`,
      Limit: 60,
    });
    assert(!result.PaginationToken);
    return result.Users.length;
  };
  check();
  assert.equal(count(recipient), 0);
  const email = `access-unsigned-${randomUUID()}@example.invalid`;
  assert.equal(count(email), 0);
  fs.writeFileSync(
    path.join(output, "public-signup-fixture.private.json"),
    JSON.stringify({ email }),
    { mode: 0o600, flag: "wx" },
  );
  const password = `Aa1!${randomBytes(40).toString("base64url")}`;
  const secretHash = createHmac("sha256", config.COGNITO_CLIENT_SECRET)
    .update(email + ACCESS_TEST_TARGET.clientId)
    .digest("base64");
  summary.failureCode = "PUBLIC_SIGNUP_NEGATIVE_FAILED";
  const started = Date.now();
  const response = await fetch(
    `https://cognito-idp.${TEST_TARGET.region}.amazonaws.com/`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.SignUp",
      },
      body: JSON.stringify({
        ClientId: ACCESS_TEST_TARGET.clientId,
        SecretHash: secretHash,
        Username: email,
        Password: password,
        UserAttributes: [{ Name: "email", Value: email }],
      }),
      signal: AbortSignal.timeout(30000),
    },
  );
  const result = await response.json();
  const kind = String(result.__type ?? "")
    .split("#")
    .at(-1);
  const denied =
    response.status === 400 &&
    kind === "UserLambdaValidationException" &&
    String(result.message ?? result.Message ?? "").includes(ADMISSION_ERROR);
  const fixtureCount = count(email);
  const recipientCount = count(recipient);
  assert(denied);
  assert.equal(fixtureCount, 0);
  assert.equal(recipientCount, 0);
  check();
  summary = {
    ok: true,
    publicApiReachedPreSignUp: true,
    unsignedEnrollmentDenied: true,
    errorType: kind,
    httpStatus: response.status,
    syntheticProfileCount: fixtureCount,
    controlledRecipientProfileCount: recipientCount,
    poolClientMfaRoleUnchanged: true,
    backendEnrollmentDisabled: true,
    emailDeliveryNotTriggered: true,
    wallMs: Date.now() - started,
    codeSha256: plan.codeSha256,
    environmentDigest: plan.environmentDigest,
  };
} catch (error) {
  const known = [
    "AccessDeniedException",
    "ExpiredTokenException",
    "TooManyRequestsException",
  ].find((code) => String(error?.stderr ?? "").includes(code));
  if (known) summary.failureCode = known;
}
if (output)
  fs.writeFileSync(
    path.join(output, "public-signup-denial-proof.json"),
    JSON.stringify(summary, null, 2),
    { mode: 0o600 },
  );
console.log(JSON.stringify(summary));
if (!summary.ok) process.exitCode = 1;
