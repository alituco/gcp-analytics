// Isolated browser acceptance: submit a synthetic .invalid native signup to
// managed login and require visible trigger rejection plus no provider profile.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  canonicalDigest,
  requireReviewedTarget,
} from "./deploy-admission-test.mjs";
import { TEST_TARGET } from "./src/migration.mjs";
import { ACCESS_TEST_TARGET } from "./src/access-test-target.mjs";
process.umask(0o077);
const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i < 0 ? undefined : argv[i + 1];
};
let browser;
let page;
let stage = "PREFLIGHT";
let output;
let summary = { ok: false, failureCode: "MANAGED_SIGNUP_CHECK_FAILED" };
try {
  assert(argv.includes("--apply"));
  requireReviewedTarget();
  output = path.resolve(arg("--output-dir"));
  const configFile = path.resolve(arg("--preview-config"));
  const recipient = arg("--recipient-email");
  assert(/^[a-z0-9._+%-]+@[a-z0-9.-]+$/.test(recipient));
  for (const f of [output, configFile]) {
    assert(f.startsWith("/tmp/") || f.startsWith("/private/tmp/"));
    assert(!fs.lstatSync(f).isSymbolicLink());
    assert.equal(fs.statSync(f).mode & 0o077, 0);
  }
  const read = (n) => JSON.parse(fs.readFileSync(path.join(output, n)));
  const config = JSON.parse(fs.readFileSync(configFile));
  const plan = read("admission-plan.json");
  const publicProof = read("public-signup-denial-proof.json");
  const before = read("configuration-before.json");
  assert.deepEqual(plan.target, ACCESS_TEST_TARGET);
  assert(publicProof.ok);
  assert.equal(publicProof.codeSha256, plan.codeSha256);
  assert.equal(publicProof.environmentDigest, plan.environmentDigest);
  assert.equal(config.COGNITO_USER_POOL_ID, TEST_TARGET.poolId);
  assert.equal(config.COGNITO_CLIENT_ID, ACCESS_TEST_TARGET.clientId);
  assert.equal(
    new URL(config.COGNITO_DOMAIN).hostname,
    `${before.pool.Domain}.auth.${TEST_TARGET.region}.amazoncognito.com`,
  );
  const profile = arg("--profile") || "dev";
  const aws = (service, operation, input = {}) => {
    const f = path.join(output, "managed-signup-aws.private.json");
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
  const count = (email) => {
    const r = aws("cognito-idp", "list-users", {
      UserPoolId: TEST_TARGET.poolId,
      Filter: `email = "${email}"`,
      Limit: 60,
    });
    assert(!r.PaginationToken);
    return r.Users.length;
  };
  const check = () => {
    assert.equal(
      aws("sts", "get-caller-identity").Account,
      TEST_TARGET.account,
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
    const p = aws("cognito-idp", "describe-user-pool", {
      UserPoolId: TEST_TARGET.poolId,
    }).UserPool;
    assert.equal(p.LambdaConfig.PreSignUp, plan.functionArn);
    assert.equal(p.AdminCreateUserConfig.AllowAdminCreateUserOnly, false);
    assert.equal(p.MfaConfiguration, "ON");
  };
  check();
  assert.equal(count(recipient), 0);
  const email = `access-managed-${randomUUID()}@example.invalid`;
  const password = `Aa1!${randomBytes(40).toString("base64url")}`;
  assert.equal(count(email), 0);
  fs.writeFileSync(
    path.join(output, `managed-signup-fixture-${randomUUID()}.private.json`),
    JSON.stringify({ email }),
    { mode: 0o600, flag: "wx" },
  );
  const u = new URL("/oauth2/authorize", config.COGNITO_DOMAIN);
  u.search = new URLSearchParams({
    client_id: ACCESS_TEST_TARGET.clientId,
    response_type: "code",
    redirect_uri: config.COGNITO_CALLBACK_URL,
    scope: "openid email profile",
    state: randomBytes(32).toString("base64url"),
    code_challenge: createHash("sha256")
      .update(randomBytes(32))
      .digest("base64url"),
    code_challenge_method: "S256",
    prompt: "login",
  }).toString();
  stage = "LOAD_BROWSER";
  const require = createRequire(
    new URL("../../gcp-frontend/package.json", import.meta.url),
  );
  const { chromium } = require("playwright");
  stage = "LAUNCH_BROWSER";
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext(); // Never opens or imports a user browser profile.
  page = await context.newPage();
  stage = "NAVIGATE";
  await page.goto(u.toString(), {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  stage = "OPEN_SIGNUP";
  await page
    .getByRole("link", { name: "Create an account", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Sign up", exact: true })
    .first()
    .waitFor();
  stage = "FILL_FORM";
  await page.locator('input[name="username"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('input[name="confirmPassword"]').fill(password);
  stage = "SUBMIT_FORM";
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  stage = "VERIFY_REJECTION";
  await page
    .getByText(/Registration not approved/)
    .first()
    .waitFor({ timeout: 20000 });
  stage = "VERIFY_PAGE";
  assert.equal(new URL(page.url()).pathname, "/signup");
  await page.screenshot({
    path: path.join(output, "managed-signup-denied.png"),
    fullPage: true,
  });
  assert.equal(count(email), 0);
  assert.equal(count(recipient), 0);
  check();
  summary = {
    ok: true,
    isolatedBrowser: true,
    managedSignupSubmitted: true,
    visibleTriggerRejection: true,
    syntheticProfileCount: 0,
    controlledRecipientProfileCount: 0,
    googleLoginAttempted: false,
    emailDeliveryNotTriggered: true,
    guardCodeAndEnvironmentUnchanged: true,
    mfaOn: true,
    codeSha256: plan.codeSha256,
    environmentDigest: plan.environmentDigest,
  };
} catch (error) {
  summary.failureCode = `${stage}_FAILED`;
  if (page) {
    await page
      .screenshot({
        path: path.join(output, "managed-signup-diagnostic.png"),
        fullPage: true,
      })
      .catch(() => {});
    fs.writeFileSync(
      path.join(output, "managed-signup-diagnostic.private.txt"),
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
      { mode: 0o600 },
    );
  }
  const known = [
    "AccessDeniedException",
    "ExpiredTokenException",
    "TooManyRequestsException",
  ].find((c) => String(error?.stderr ?? "").includes(c));
  if (known) summary.failureCode = known;
} finally {
  await browser?.close();
}
if (output)
  fs.writeFileSync(
    path.join(output, "managed-signup-denial-proof.json"),
    JSON.stringify(summary, null, 2),
    { mode: 0o600 },
  );
console.log(JSON.stringify(summary));
if (!summary.ok) process.exitCode = 1;
