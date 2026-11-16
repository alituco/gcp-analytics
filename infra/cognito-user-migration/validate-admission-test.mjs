// Direct trigger proof only: never calls Cognito SignUp, creates provider
// profiles, sends mail, changes pool settings, or grants permissions.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import pg from "pg";
import {
  canonicalDigest,
  requireReviewedTarget,
} from "./deploy-admission-test.mjs";
import { TEST_TARGET } from "./src/migration.mjs";
import { ACCESS_TEST_TARGET } from "./src/access-test-target.mjs";
import { ADMISSION_ERROR } from "./src/admission.mjs";

process.umask(0o077);
const argv = process.argv.slice(2);
const argument = (name) => {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
};
let db;
let fixture;
let output;
let failureCode = "PREFLIGHT_FAILED";
let complete = false;
const cases = [];
try {
  assert(argv.includes("--apply"));
  requireReviewedTarget();
  output = path.resolve(argument("--output-dir"));
  const previewPath = path.resolve(argument("--preview-config"));
  const ownerPath = path.resolve(argument("--owner-config"));
  for (const file of [output, previewPath, ownerPath]) {
    assert(file.startsWith("/tmp/") || file.startsWith("/private/tmp/"));
    assert(!fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.statSync(file).mode & 0o077, 0);
  }
  const read = (name) => JSON.parse(fs.readFileSync(path.join(output, name)));
  const save = (name, value) =>
    fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2), {
      mode: 0o600,
      flag: "wx",
    });
  const plan = read("admission-plan.json");
  const installed = read("admission-installed.json");
  const preview = JSON.parse(fs.readFileSync(previewPath));
  const owner = new URL(JSON.parse(fs.readFileSync(ownerPath)).DATABASE_URL);
  assert.deepEqual(plan.target, ACCESS_TEST_TARGET);
  assert.equal(installed.codeSha256, plan.codeSha256);
  assert.equal(installed.environmentDigest, plan.environmentDigest);
  assert.equal(owner.hostname, ACCESS_TEST_TARGET.databaseHost);
  assert.equal(owner.pathname, "/neondb");
  assert.equal(decodeURIComponent(owner.username), "neondb_owner");
  assert.equal(preview.COGNITO_USER_POOL_ID, TEST_TARGET.poolId);
  assert.equal(preview.COGNITO_CLIENT_ID, ACCESS_TEST_TARGET.clientId);
  assert.equal(preview.COGNITO_ENROLLMENT_ENABLED, "false");
  assert(!fs.existsSync(path.join(output, "admission-denial-proof.json")));
  const profile = argument("--profile") || "dev";
  const aws = (service, operation, input = {}) => {
    const file = path.join(output, "admission-check-request.private.json");
    fs.writeFileSync(file, JSON.stringify(input), { mode: 0o600, flag: "wx" });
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
            `file://${file}`,
          ],
          {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 30_000,
          },
        ),
      );
    } finally {
      fs.rmSync(file, { force: true });
    }
  };
  const checkCloud = () => {
    assert.equal(
      aws("sts", "get-caller-identity").Account,
      TEST_TARGET.account,
    );
    const lambda = aws("lambda", "get-function-configuration", {
      FunctionName: TEST_TARGET.functionName,
    });
    assert.equal(lambda.CodeSha256, plan.codeSha256);
    assert.equal(
      canonicalDigest(lambda.Environment.Variables),
      plan.environmentDigest,
    );
    assert.equal(lambda.Role, plan.roleArn);
    const pool = aws("cognito-idp", "describe-user-pool", {
      UserPoolId: TEST_TARGET.poolId,
    }).UserPool;
    assert.equal(pool.AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
    assert.equal(pool.MfaConfiguration, "ON");
    assert.equal(pool.LambdaConfig.PreSignUp, plan.functionArn);
    assert.equal(pool.LambdaConfig.UserMigration, plan.functionArn);
  };
  checkCloud();
  db = new pg.Client({
    host: owner.hostname,
    database: "neondb",
    user: decodeURIComponent(owner.username),
    password: decodeURIComponent(owner.password),
    ssl: { rejectUnauthorized: true, servername: owner.hostname },
    connectionTimeoutMillis: 10_000,
    options: "-c statement_timeout=10000 -c lock_timeout=2000",
  });
  db.on("error", () => {});
  await db.connect();
  const actorSnapshot = async () =>
    (
      await db.query(
        "SELECT jsonb_build_object('users',(SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM public.users u WHERE id IN (1,2)),'identities',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM public.user_auth_identities i WHERE user_id IN (1,2)),'cohorts',(SELECT jsonb_agg(to_jsonb(c) ORDER BY user_id) FROM public.cognito_migration_accounts c WHERE user_id IN (1,2))) AS snapshot",
      )
    ).rows[0].snapshot;
  const beforeActors = await actorSnapshot();
  const suffix = randomUUID();
  fixture = {
    newEmail: `access-denial-new-${suffix}@example.invalid`,
    historicalEmail: `access-denial-historical-${suffix}@example.invalid`,
    newInvite: randomUUID(),
    historicalInvite: randomUUID(),
    newEnrollment: randomUUID(),
    historicalEnrollment: randomUUID(),
    historicalUserId: null,
  };
  save("admission-fixtures.private.json", fixture);
  const issuer = `https://cognito-idp.${TEST_TARGET.region}.amazonaws.com/${TEST_TARGET.poolId}`;
  failureCode = "FIXTURE_CREATION_FAILED";
  await db.query("BEGIN");
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('access-v2-management',0))",
  );
  const platform = (
    await db.query(
      "SELECT p.revision FROM public.platform_admin_assignments p JOIN public.users u ON u.id=p.user_id JOIN public.authorization_rollout_state r ON r.user_id=u.id WHERE u.id=1 AND u.is_active AND u.authorization_version=2 AND r.state='v2_enforced' AND p.is_active FOR UPDATE OF p,u,r",
    )
  ).rows;
  assert.equal(platform.length, 1);
  const require = createRequire(import.meta.url);
  const hash = await require("bcryptjs").hash(
    randomBytes(48).toString("base64url"),
    12,
  );
  fixture.historicalUserId = Number(
    (
      await db.query(
        "INSERT INTO public.users(email,password_hash,role,is_active,auth_policy) VALUES($1,$2,'viewer',true,'legacy') RETURNING id",
        [fixture.historicalEmail, hash],
      )
    ).rows[0].id,
  );
  for (const kind of ["new", "historical"]) {
    await db.query(
      "INSERT INTO public.access_invitations(id,email,token_hash,issuer_user_id,issuer_context_kind,issuer_revision,target_kind,staff_profile_kind,staff_brand_mode,staff_brand_keys,staff_module_grants,expires_at) VALUES($1,$2,$3,1,'platform',$4,'staff','corporate_viewer','selected',ARRAY['rusty_taco'],'[{\"moduleId\":\"daily-sales\",\"action\":\"read\"}]'::jsonb,clock_timestamp()+interval '15 minutes')",
      [
        fixture[`${kind}Invite`],
        fixture[`${kind}Email`],
        randomBytes(32).toString("hex"),
        platform[0].revision,
      ],
    );
    await db.query(
      "INSERT INTO public.access_onboarding_transactions(id,invitation_id,browser_binding_hash,issuer,client_id,purpose,provider,email,expires_at) VALUES($1,$2,$3,$4,$5,'native_signup','cognito',$6,clock_timestamp()+interval '15 minutes')",
      [
        fixture[`${kind}Enrollment`],
        fixture[`${kind}Invite`],
        randomBytes(32).toString("hex"),
        issuer,
        ACCESS_TEST_TARGET.clientId,
        fixture[`${kind}Email`],
      ],
    );
  }
  await db.query("COMMIT");
  fs.writeFileSync(
    path.join(output, "admission-fixtures.private.json"),
    JSON.stringify(fixture),
    { mode: 0o600 },
  );
  const eligibility = (
    await db.query(
      "SELECT enrollment_id,eligible FROM public.access_signup_admissions WHERE enrollment_id=ANY($1::uuid[])",
      [[fixture.newEnrollment, fixture.historicalEnrollment]],
    )
  ).rows;
  assert.equal(
    eligibility.find((r) => r.enrollment_id === fixture.newEnrollment)
      ?.eligible,
    true,
  );
  assert.equal(
    eligibility.find((r) => r.enrollment_id === fixture.historicalEnrollment)
      ?.eligible,
    false,
  );
  const key = createPrivateKey({
    key: Buffer.from(
      preview.COGNITO_ENROLLMENT_SIGNING_PRIVATE_KEY_B64,
      "base64",
    ),
    format: "der",
    type: "pkcs8",
  });
  const makeProof = (changes = {}, signingKey = key) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      v: 1,
      iss: "dashboard360-enrollment",
      aud: "cognito-presignup",
      pool: TEST_TARGET.poolId,
      client: ACCESS_TEST_TARGET.clientId,
      email: fixture.newEmail,
      enrollment: fixture.newEnrollment,
      purpose: "native_signup",
      iat: now,
      exp: now + 90,
      ...changes,
    };
    const text = [
      {
        alg: "EdDSA",
        typ: "access-enrollment+jwt",
        kid: preview.COGNITO_ENROLLMENT_SIGNING_KEY_ID,
      },
      claims,
    ]
      .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
      .join(".");
    return `${text}.${sign(null, Buffer.from(text), signingKey).toString("base64url")}`;
  };
  const native = (proof = makeProof(), email = fixture.newEmail) => ({
    triggerSource: "PreSignUp_SignUp",
    userPoolId: TEST_TARGET.poolId,
    region: TEST_TARGET.region,
    callerContext: { clientId: ACCESS_TEST_TARGET.clientId },
    userName: email,
    request: {
      userAttributes: { email },
      clientMetadata: proof === null ? {} : { enrollment_proof: proof },
    },
    response: {},
  });
  const invoke = (name, event, allowed = false) => {
    failureCode = `TRIGGER_CHECK_${name.toUpperCase()}_FAILED`;
    const payloadFile = path.join(output, "admission-invoke.private.json");
    const responseFile = path.join(output, "admission-response.private.json");
    fs.writeFileSync(payloadFile, JSON.stringify(event), {
      mode: 0o600,
      flag: "wx",
    });
    fs.writeFileSync(responseFile, "", { mode: 0o600, flag: "wx" });
    try {
      const started = Date.now();
      const metadata = JSON.parse(
        execFileSync(
          "aws",
          [
            "lambda",
            "invoke",
            "--function-name",
            TEST_TARGET.functionName,
            "--invocation-type",
            "RequestResponse",
            "--log-type",
            "Tail",
            "--payload",
            `fileb://${payloadFile}`,
            "--profile",
            profile,
            "--region",
            TEST_TARGET.region,
            "--output",
            "json",
            "--no-cli-pager",
            responseFile,
          ],
          {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 30_000,
          },
        ),
      );
      const result = JSON.parse(fs.readFileSync(responseFile));
      assert.equal(metadata.StatusCode, 200);
      if (allowed) {
        assert.equal(metadata.FunctionError, undefined);
        assert.deepEqual(result.response, {
          autoConfirmUser: false,
          autoVerifyEmail: false,
          autoVerifyPhone: false,
        });
      } else {
        assert(metadata.FunctionError);
        assert.equal(result.errorMessage, ADMISSION_ERROR);
      }
      const logs = Buffer.from(metadata.LogResult ?? "", "base64").toString(
        "utf8",
      );
      const duration = logs.match(/REPORT[^\n]*\bDuration: ([\d.]+) ms/);
      cases.push({
        name,
        passed: true,
        expectedAllowed: allowed,
        wallMs: Date.now() - started,
        functionDurationMs: duration ? Number(duration[1]) : null,
      });
    } finally {
      fs.rmSync(payloadFile, { force: true });
      fs.rmSync(responseFile, { force: true });
    }
  };
  invoke("valid_handler_only_control", native(), true);
  invoke("missing_proof", native(null));
  invoke(
    "forged_signature",
    native(makeProof({}, generateKeyPairSync("ed25519").privateKey)),
  );
  invoke(
    "wrong_email_binding",
    native(makeProof({ email: "different@example.invalid" })),
  );
  invoke("wrong_pool_binding", native(makeProof({ pool: "us-west-2_WRONG" })));
  invoke("wrong_client_binding", native(makeProof({ client: "wrong-client" })));
  invoke(
    "missing_enrollment_binding",
    native(makeProof({ enrollment: randomUUID() })),
  );
  invoke(
    "historical_account",
    native(
      makeProof({
        enrollment: fixture.historicalEnrollment,
        email: fixture.historicalEmail,
      }),
      fixture.historicalEmail,
    ),
  );
  await db.query(
    "UPDATE public.access_invitations SET status='revoked' WHERE id=$1 AND status='pending'",
    [fixture.newInvite],
  );
  invoke("revoked_invitation", native());
  const google = native(null, `uninvited-${suffix}@example.invalid`);
  google.triggerSource = "PreSignUp_ExternalProvider";
  google.userName = `Google_synthetic_${suffix}`;
  google.request.userAttributes.email_verified = "true";
  invoke("uninvited_google", google);
  failureCode = "POSTCHECK_FAILED";
  checkCloud();
  assert.deepEqual(await actorSnapshot(), beforeActors);
  assert.equal(
    (await db.query("SELECT count(*)::int AS n FROM public.auth_sessions"))
      .rows[0].n,
    0,
  );
  complete = true;
} catch (error) {
  const known = [
    "AccessDeniedException",
    "ExpiredTokenException",
    "TooManyRequestsException",
  ].find((code) => String(error?.stderr ?? "").includes(code));
  if (known) failureCode = known;
} finally {
  if (db && fixture) {
    try {
      await db.query("ROLLBACK");
      await db.query("BEGIN");
      await db.query(
        "UPDATE public.access_onboarding_transactions SET status='cancelled' WHERE id=ANY($1::uuid[]) AND status='pending'",
        [[fixture.newEnrollment, fixture.historicalEnrollment]],
      );
      await db.query(
        "UPDATE public.access_invitations SET status='revoked' WHERE id=ANY($1::uuid[]) AND status='pending'",
        [[fixture.newInvite, fixture.historicalInvite]],
      );
      if (fixture.historicalUserId)
        await db.query(
          "DELETE FROM public.users WHERE id=$1 AND email=$2 AND authorization_version=1",
          [fixture.historicalUserId, fixture.historicalEmail],
        );
      await db.query("COMMIT");
      const open = (
        await db.query(
          "SELECT count(*)::int AS n FROM public.access_onboarding_transactions WHERE id=ANY($1::uuid[]) AND status<>'cancelled'",
          [[fixture.newEnrollment, fixture.historicalEnrollment]],
        )
      ).rows[0].n;
      assert.equal(open, 0);
    } catch {
      complete = false;
      failureCode = "FIXTURE_CLEANUP_FAILED";
      await db.query("ROLLBACK").catch(() => {});
    }
  }
  await db?.end();
}
if (output) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(output, name)));
  const plan = read("admission-plan.json");
  const summary = {
    ok: complete,
    cases,
    fixtureInvitationsRevoked: complete,
    fixtureEnrollmentsCancelled: complete,
    historicalFixtureRemoved: complete,
    noProviderProfileOrEmailCalls: true,
    selfRegistrationStillOff: complete ? true : null,
    controlledAccountsUnchanged: complete,
    failureCode: complete ? null : failureCode,
  };
  fs.writeFileSync(
    path.join(output, "admission-live-validation.json"),
    JSON.stringify(summary, null, 2),
    { mode: 0o600 },
  );
  if (complete)
    fs.writeFileSync(
      path.join(output, "admission-denial-proof.json"),
      JSON.stringify(
        {
          codeSha256: plan.codeSha256,
          environmentDigest: plan.environmentDigest,
          directLambdaDeniedMissingProof: true,
          directLambdaDeniedHistoricalAndRevoked: true,
          backendEnrollmentDisabled: true,
          directLambdaDeniedForgedAndWrongBinding: true,
          directLambdaDeniedUninvitedGoogle: true,
          validHandlerOnlyControlPassed: true,
          checkedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      { mode: 0o600, flag: "wx" },
    );
  console.log(JSON.stringify(summary));
}
if (!complete) process.exitCode = 1;
