// Invoked only through deploy-test.mjs --admission. No IAM/secret/SQL mutations.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createPublicKey } from "node:crypto";
import { execFileSync } from "node:child_process";
import { TEST_TARGET, databaseConfiguration } from "./src/migration.mjs";
import { ACCESS_TEST_TARGET } from "./src/access-test-target.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const callback = "http://localhost:3040/api/auth/cognito/callback";
const logout = "http://localhost:3040/";
function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalValue(value[key])]),
    );
  return value;
}
export const canonicalDigest = (value) =>
  createHash("sha256")
    .update(
      typeof value === "string" || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(canonicalValue(value)),
    )
    .digest("base64");
const digest = canonicalDigest;
const invariant = (condition, code) => {
  if (!condition) throw Object.assign(new Error(code), { safeCode: code });
};

export function requireReviewedTarget(target = ACCESS_TEST_TARGET) {
  invariant(
    typeof target.databaseHost === "string" &&
      /^ep-[a-z0-9-]+\.c-[0-9]+\.[a-z0-9-]+\.aws\.neon\.tech$/.test(
        target.databaseHost,
      ) &&
      target.databaseHost !== TEST_TARGET.databaseHost &&
      /^br-[a-z0-9-]+$/.test(target.branchId) &&
      /^br-[a-z0-9-]+$/.test(target.sourceBranchId) &&
      target.branchId !== target.sourceBranchId &&
      target.database === "neondb" &&
      target.databaseUser === "dashboard360_cognito_migration_test" &&
      target.clientId === "6sja61u4oh8e2oqi0qpgtm7t5k",
    "UNREVIEWED_TEST_TARGET",
  );
}

export function requireLogsOnlyRole(role, documents) {
  const statements = [role.AssumeRolePolicyDocument?.Statement].flat();
  invariant(
    statements.length > 0 &&
      statements.every(
        (s) =>
          s?.Effect === "Allow" &&
          s.Action === "sts:AssumeRole" &&
          Object.keys(s.Principal ?? {}).length === 1 &&
          s.Principal.Service === "lambda.amazonaws.com",
      ),
    "UNEXPECTED_ROLE_TRUST",
  );
  invariant(
    documents.length > 0 &&
      documents.every((document) =>
        [document.Statement]
          .flat()
          .every(
            (s) =>
              s?.Effect === "Allow" &&
              !s.NotAction &&
              !s.NotResource &&
              [s.Action]
                .flat()
                .every((action) =>
                  [
                    "logs:CreateLogGroup",
                    "logs:CreateLogStream",
                    "logs:PutLogEvents",
                  ].includes(action),
                ),
          ),
      ),
    "ROLE_IS_NOT_LOGS_ONLY",
  );
}

export function requireAdmissionDatabasePrivileges(
  privileges,
  rolePrivileges,
  target = ACCESS_TEST_TARGET,
) {
  invariant(
    privileges?.database === target.database &&
      privileges.role === target.databaseUser &&
      privileges.read_only === "on" &&
      [
        privileges.migration_read,
        privileges.native_read,
        privileges.google_read,
        privileges.registered_google_read,
      ].every((value) => value === true) &&
      privileges.other_reads === 0 &&
      privileges.writes === 0,
    "DATABASE_PRIVILEGES_NOT_RESTRICTED",
  );
  invariant(
    rolePrivileges &&
      [
        rolePrivileges.rolsuper,
        rolePrivileges.rolcreatedb,
        rolePrivileges.rolcreaterole,
        rolePrivileges.rolreplication,
        rolePrivileges.rolbypassrls,
      ].every((value) => value === false) &&
      rolePrivileges.memberships === 0,
    "DATABASE_ROLE_NOT_RESTRICTED",
  );
}

export function requireInvokePolicy(policy, functionArn, poolArn) {
  const statements = [policy.Statement].flat();
  invariant(
    statements.length > 0 &&
      statements.every(
        (s) =>
          s?.Effect === "Allow" &&
          s.Action === "lambda:InvokeFunction" &&
          s.Resource === functionArn &&
          Object.keys(s.Principal ?? {}).length === 1 &&
          s.Principal.Service === "cognito-idp.amazonaws.com" &&
          (s.Condition?.ArnLike?.["AWS:SourceArn"] ??
            s.Condition?.ArnEquals?.["AWS:SourceArn"]) === poolArn &&
          s.Condition?.StringEquals?.["AWS:SourceAccount"] ===
            TEST_TARGET.account,
      ),
    "UNEXPECTED_INVOKE_POLICY",
  );
}

export function desiredSettings(pool, client, functionArn) {
  invariant(
    pool.Id === TEST_TARGET.poolId &&
      pool.Name === "dashboard360-test" &&
      pool.MfaConfiguration === "ON",
    "UNEXPECTED_POOL",
  );
  invariant(
    pool.LambdaConfig?.UserMigration === functionArn &&
      (!pool.LambdaConfig.PreSignUp ||
        pool.LambdaConfig.PreSignUp === functionArn),
    "UNEXPECTED_TRIGGER",
  );
  invariant(
    client.UserPoolId === TEST_TARGET.poolId &&
      client.ClientId === ACCESS_TEST_TARGET.clientId &&
      client.ExplicitAuthFlows?.includes("ALLOW_USER_PASSWORD_AUTH") &&
      client.SupportedIdentityProviders?.includes("Google") &&
      client.SupportedIdentityProviders?.includes("COGNITO") &&
      client.ReadAttributes?.includes("custom:legacy_migration_id") &&
      !client.WriteAttributes?.includes("custom:legacy_migration_id"),
    "UNEXPECTED_CLIENT",
  );
  return {
    pool: {
      ...pool,
      LambdaConfig: { ...pool.LambdaConfig, PreSignUp: functionArn },
    },
    client: {
      ...client,
      CallbackURLs: [...new Set([...(client.CallbackURLs ?? []), callback])],
      LogoutURLs: [...new Set([...(client.LogoutURLs ?? []), logout])],
    },
  };
}

export async function runAdmissionDeployment(argv = process.argv.slice(2)) {
  process.umask(0o077);
  let phase = "unknown";
  let output;
  try {
    const value = (key, fallback) => {
      const i = argv.indexOf(key);
      return i < 0 ? fallback : argv[i + 1];
    };
    phase = value("--phase", "prepare");
    invariant(
      ["prepare", "install", "enable", "disable"].includes(phase),
      "INVALID_PHASE",
    );
    invariant(
      phase === "prepare" || argv.includes("--apply"),
      "APPLY_REQUIRED",
    );
    requireReviewedTarget(); // The exact reviewed copy is required before cloud/file access.
    const profile = value("--profile", "dev");
    output = value("--output-dir");
    invariant(
      typeof output === "string" &&
        (output.startsWith("/tmp/") || output.startsWith("/private/tmp/")),
      "PRIVATE_OUTPUT_REQUIRED",
    );
    output = path.resolve(output);
    fs.mkdirSync(output, { recursive: true, mode: 0o700 });
    fs.chmodSync(output, 0o700);
    invariant(
      !fs.lstatSync(output).isSymbolicLink(),
      "PRIVATE_OUTPUT_REQUIRED",
    );
    const file = (name) => path.join(output, name);
    const read = (name) => JSON.parse(fs.readFileSync(file(name), "utf8"));
    const save = (name, data) =>
      fs.writeFileSync(file(name), JSON.stringify(data, null, 2), {
        mode: 0o600,
        flag: "wx",
      });
    const aws = (service, operation, input = {}) => {
      const request = file("aws-private-request.json");
      fs.writeFileSync(request, JSON.stringify(input), {
        mode: 0o600,
        flag: "wx",
      });
      try {
        const result = execFileSync(
          "aws",
          [
            service,
            operation,
            "--profile",
            profile,
            "--region",
            TEST_TARGET.region,
            "--no-cli-pager",
            "--output",
            "json",
            "--cli-binary-format",
            "base64",
            "--cli-input-json",
            `file://${request}`,
          ],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        );
        return result.trim() ? JSON.parse(result) : {};
      } finally {
        fs.rmSync(request, { force: true });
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
        keys
          .filter((key) => key in description)
          .map((key) => [key, description[key]]),
      );
    };
    const current = () => ({
      pool: aws("cognito-idp", "describe-user-pool", {
        UserPoolId: TEST_TARGET.poolId,
      }).UserPool,
      client: aws("cognito-idp", "describe-user-pool-client", {
        UserPoolId: TEST_TARGET.poolId,
        ClientId: ACCESS_TEST_TARGET.clientId,
      }).UserPoolClient,
      mfa: aws("cognito-idp", "get-user-pool-mfa-config", {
        UserPoolId: TEST_TARGET.poolId,
      }),
      lambda: aws("lambda", "get-function-configuration", {
        FunctionName: TEST_TARGET.functionName,
      }),
    });
    const functionArn = `arn:aws:lambda:${TEST_TARGET.region}:${TEST_TARGET.account}:function:${TEST_TARGET.functionName}`;
    const poolArn = `arn:aws:cognito-idp:${TEST_TARGET.region}:${TEST_TARGET.account}:userpool/${TEST_TARGET.poolId}`;
    invariant(
      aws("sts", "get-caller-identity").Account === TEST_TARGET.account,
      "WRONG_AWS_ACCOUNT",
    );
    const before = current();
    desiredSettings(before.pool, before.client, functionArn);
    invariant(
      before.lambda.FunctionArn === functionArn &&
        before.lambda.State === "Active" &&
        before.lambda.Handler === "src/handler.handler" &&
        before.lambda.Runtime === "nodejs22.x" &&
        before.lambda.Timeout === 5,
      "UNEXPECTED_FUNCTION",
    );
    invariant(
      before.mfa.MfaConfiguration === "ON" &&
        before.mfa.EmailMfaConfiguration &&
        !before.mfa.SoftwareTokenMfaConfiguration?.Enabled,
      "EMAIL_MFA_REQUIRED",
    );
    requireInvokePolicy(
      JSON.parse(
        aws("lambda", "get-policy", { FunctionName: TEST_TARGET.functionName })
          .Policy,
      ),
      functionArn,
      poolArn,
    );
    const roleName = before.lambda.Role.split("/").at(-1);
    const role = aws("iam", "get-role", { RoleName: roleName }).Role;
    invariant(
      role.Arn === before.lambda.Role &&
        role.Arn.startsWith(`arn:aws:iam::${TEST_TARGET.account}:role/`),
      "UNEXPECTED_ROLE",
    );
    const documents = aws("iam", "list-role-policies", {
      RoleName: roleName,
    }).PolicyNames.map(
      (name) =>
        aws("iam", "get-role-policy", { RoleName: roleName, PolicyName: name })
          .PolicyDocument,
    );
    for (const attached of aws("iam", "list-attached-role-policies", {
      RoleName: roleName,
    }).AttachedPolicies) {
      const policy = aws("iam", "get-policy", {
        PolicyArn: attached.PolicyArn,
      }).Policy;
      documents.push(
        aws("iam", "get-policy-version", {
          PolicyArn: attached.PolicyArn,
          VersionId: policy.DefaultVersionId,
        }).PolicyVersion.Document,
      );
    }
    requireLogsOnlyRole(role, documents);
    const poolPayload = (p) => ({
      ...project("update-user-pool", p),
      UserPoolId: TEST_TARGET.poolId,
    });
    const clientPayload = (c) => ({
      ...project("update-user-pool-client", c),
      UserPoolId: TEST_TARGET.poolId,
      ClientId: ACCESS_TEST_TARGET.clientId,
    });
    const same = (actual, expected) => assert.deepEqual(actual, expected);
    const waitUpdated = () =>
      execFileSync(
        "aws",
        [
          "lambda",
          "wait",
          "function-updated-v2",
          "--function-name",
          TEST_TARGET.functionName,
          "--profile",
          profile,
          "--region",
          TEST_TARGET.region,
        ],
        { stdio: "pipe" },
      );
    if (phase === "prepare") {
      invariant(
        before.pool.AdminCreateUserConfig?.AllowAdminCreateUserOnly === true,
        "SELF_REGISTRATION_MUST_BE_OFF",
      );
      invariant(
        !fs.existsSync(file("admission-plan.json")),
        "EXISTING_PLAN_REQUIRES_NEW_DIRECTORY",
      );
      const databaseSecret = read("database-secret.json");
      const database = databaseConfiguration(
        JSON.stringify(databaseSecret),
        ACCESS_TEST_TARGET,
      );
      invariant(
        database.user === ACCESS_TEST_TARGET.databaseUser &&
          database.database === ACCESS_TEST_TARGET.database,
        "UNEXPECTED_DATABASE_CREDENTIAL",
      );
      const { Pool } = await import("pg");
      const db = new Pool(database);
      db.on("error", () => {});
      try {
        const privileges = (
          await db.query(`SELECT current_database() AS database,current_user AS role,current_setting('transaction_read_only') AS read_only,
          has_table_privilege(current_user,'public.cognito_migration_credentials','SELECT') AS migration_read,
          has_table_privilege(current_user,'public.access_signup_admissions','SELECT') AS native_read,
          has_table_privilege(current_user,'public.access_google_admissions','SELECT') AS google_read,
          has_table_privilege(current_user,'public.access_registered_google_admissions','SELECT') AS registered_google_read,
          (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
            AND c.oid NOT IN ('public.cognito_migration_credentials'::regclass,'public.access_signup_admissions'::regclass,'public.access_google_admissions'::regclass,'public.access_registered_google_admissions'::regclass)
            AND has_table_privilege(current_user,c.oid,'SELECT')) AS other_reads,
          (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
            AND has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS writes`)
        ).rows[0];
        const rolePrivileges = (
          await db.query(`SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
            (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=r.oid) AS memberships
            FROM pg_roles r WHERE r.rolname=current_user`)
        ).rows[0];
        requireAdmissionDatabasePrivileges(privileges, rolePrivileges);
        save("database-permissions-verified.json", privileges);
      } finally {
        await db.end();
      }
      const proofKeys = read("enrollment-public-keys.json");
      invariant(
        proofKeys &&
          !Array.isArray(proofKeys) &&
          Object.keys(proofKeys).length > 0,
        "PUBLIC_KEYS_REQUIRED",
      );
      for (const [id, encoded] of Object.entries(proofKeys)) {
        invariant(
          /^[A-Za-z0-9_-]{1,32}$/.test(id) &&
            typeof encoded === "string" &&
            Buffer.from(encoded, "base64").toString("base64") === encoded,
          "INVALID_PUBLIC_KEY",
        );
        invariant(
          createPublicKey({
            key: Buffer.from(encoded, "base64"),
            format: "der",
            type: "spki",
          }).asymmetricKeyType === "ed25519",
          "INVALID_PUBLIC_KEY",
        );
      }
      invariant(
        before.lambda.Environment?.Variables?.MIGRATION_DATABASE_URL &&
          !before.lambda.Environment.Variables.MIGRATION_DATABASE_SECRET_ARN,
        "ENCRYPTED_ENVIRONMENT_MODE_REQUIRED",
      );
      const settings = desiredSettings(before.pool, before.client, functionArn);
      const variables = {
        ...before.lambda.Environment.Variables,
        ACCESS_ENROLLMENT_PREVIEW: "true",
        EXPECTED_DATABASE_HOST: ACCESS_TEST_TARGET.databaseHost,
        MIGRATION_DATABASE_URL: databaseSecret.DATABASE_URL,
        COGNITO_USER_POOL_ID: TEST_TARGET.poolId,
        COGNITO_CLIENT_ID: ACCESS_TEST_TARGET.clientId,
        ENROLLMENT_PROOF_PUBLIC_KEYS_JSON: JSON.stringify(proofKeys),
      };
      execFileSync("npm", ["test"], {
        cwd: directory,
        stdio: ["ignore", "pipe", "pipe"],
      });
      invariant(
        !fs.existsSync(file("admission.zip")),
        "EXISTING_ARCHIVE_REQUIRES_NEW_DIRECTORY",
      );
      execFileSync(
        "zip",
        [
          "-qr",
          file("admission.zip"),
          "src",
          "node_modules",
          "package.json",
          "package-lock.json",
        ],
        { cwd: directory, stdio: "pipe" },
      );
      const prior = aws("lambda", "get-function", {
        FunctionName: TEST_TARGET.functionName,
      });
      const download = await fetch(prior.Code.Location);
      invariant(download.ok, "CODE_BACKUP_FAILED");
      const oldZip = Buffer.from(await download.arrayBuffer());
      invariant(
        digest(oldZip) === before.lambda.CodeSha256,
        "CODE_BACKUP_HASH_MISMATCH",
      );
      fs.writeFileSync(file("lambda-before.zip"), oldZip, {
        mode: 0o600,
        flag: "wx",
      });
      save("configuration-before.json", before); // Private; includes encrypted-environment credentials/client secret.
      save("pool-install.json", poolPayload(settings.pool));
      save(
        "pool-enable-reviewed.json",
        poolPayload({
          ...settings.pool,
          AdminCreateUserConfig: {
            ...settings.pool.AdminCreateUserConfig,
            AllowAdminCreateUserOnly: false,
          },
        }),
      );
      save("client-install.json", clientPayload(settings.client));
      save("lambda-environment-install.json", {
        FunctionName: TEST_TARGET.functionName,
        Environment: { Variables: variables },
      });
      save("admission-plan.json", {
        digestFormat: "canonical-json-v1",
        target: ACCESS_TEST_TARGET,
        account: TEST_TARGET.account,
        poolId: TEST_TARGET.poolId,
        functionArn,
        roleArn: role.Arn,
        codeSha256: digest(fs.readFileSync(file("admission.zip"))),
        beforeCodeSha256: before.lambda.CodeSha256,
        beforeConfigDigest: digest(before.lambda),
        environmentDigest: digest(variables),
        poolDigest: digest(poolPayload(before.pool)),
        clientDigest: digest(clientPayload(before.client)),
        noIamChanges: true,
        selfRegistrationRemainsOff: true,
      });
    } else {
      const plan = read("admission-plan.json");
      invariant(
        plan.digestFormat === "canonical-json-v1",
        "UNSUPPORTED_PLAN_DIGEST",
      );
      same(plan.target, ACCESS_TEST_TARGET);
      invariant(
        plan.account === TEST_TARGET.account &&
          plan.functionArn === functionArn &&
          plan.roleArn === role.Arn,
        "PLAN_TARGET_MISMATCH",
      );
      const original = read("configuration-before.json");
      same(before.mfa, original.mfa);
      if (phase === "install") {
        invariant(
          before.pool.AdminCreateUserConfig?.AllowAdminCreateUserOnly === true,
          "SELF_REGISTRATION_MUST_BE_OFF",
        );
        invariant(
          digest(before.lambda) === plan.beforeConfigDigest &&
            digest(poolPayload(before.pool)) === plan.poolDigest &&
            digest(clientPayload(before.client)) === plan.clientDigest,
          "BASELINE_CHANGED",
        );
        invariant(
          digest(fs.readFileSync(file("admission.zip"))) === plan.codeSha256,
          "PACKAGE_CHANGED",
        );
        invariant(
          digest(
            read("lambda-environment-install.json").Environment.Variables,
          ) === plan.environmentDigest,
          "ENVIRONMENT_CHANGED",
        );
        const approved = desiredSettings(
          before.pool,
          before.client,
          functionArn,
        );
        same(read("pool-install.json"), poolPayload(approved.pool));
        same(read("client-install.json"), clientPayload(approved.client));
        // The old migration-only handler also denies PreSignUp: attaching first
        // keeps admission closed even if a later code/config update fails.
        aws("cognito-idp", "update-user-pool", read("pool-install.json"));
        aws("lambda", "update-function-code", {
          FunctionName: TEST_TARGET.functionName,
          RevisionId: before.lambda.RevisionId,
          ZipFile: fs.readFileSync(file("admission.zip")).toString("base64"),
        });
        waitUpdated();
        const updated = aws("lambda", "get-function-configuration", {
          FunctionName: TEST_TARGET.functionName,
        });
        aws("lambda", "update-function-configuration", {
          ...read("lambda-environment-install.json"),
          RevisionId: updated.RevisionId,
        });
        waitUpdated();
        aws(
          "cognito-idp",
          "update-user-pool-client",
          read("client-install.json"),
        );
        const after = current();
        same(poolPayload(after.pool), read("pool-install.json"));
        same(clientPayload(after.client), read("client-install.json"));
        same(after.mfa, original.mfa);
        invariant(
          after.lambda.CodeSha256 === plan.codeSha256 &&
            digest(after.lambda.Environment.Variables) ===
              plan.environmentDigest &&
            after.lambda.Role === role.Arn,
          "INSTALL_VERIFICATION_FAILED",
        );
        save("admission-installed.json", {
          codeSha256: plan.codeSha256,
          environmentDigest: plan.environmentDigest,
          installedAt: new Date().toISOString(),
          selfRegistrationOff: true,
          mfaPreserved: true,
        });
      } else {
        invariant(
          before.pool.LambdaConfig.PreSignUp === functionArn,
          "INSTALLED_GUARD_CHANGED",
        );
        if (phase === "enable") {
          invariant(
            before.lambda.CodeSha256 === plan.codeSha256 &&
              digest(before.lambda.Environment.Variables) ===
                plan.environmentDigest,
            "INSTALLED_GUARD_CHANGED",
          );
          const receipt = read("admission-denial-proof.json");
          invariant(
            receipt.codeSha256 === plan.codeSha256 &&
              receipt.environmentDigest === plan.environmentDigest &&
              receipt.directLambdaDeniedMissingProof === true &&
              receipt.directLambdaDeniedHistoricalAndRevoked === true &&
              receipt.backendEnrollmentDisabled === true,
            "DENIAL_PROOF_REQUIRED",
          );
        }
        const desired = poolPayload({
          ...before.pool,
          AdminCreateUserConfig: {
            ...before.pool.AdminCreateUserConfig,
            AllowAdminCreateUserOnly: phase !== "enable",
          },
        });
        if (phase === "enable")
          same(desired, read("pool-enable-reviewed.json"));
        aws("cognito-idp", "update-user-pool", desired);
        const after = current();
        same(poolPayload(after.pool), desired);
        same(after.mfa, original.mfa);
        same(clientPayload(after.client), clientPayload(before.client));
        save(`admission-${phase}-receipt.json`, {
          codeSha256: plan.codeSha256,
          at: new Date().toISOString(),
          selfRegistrationEnabled: phase === "enable",
          mfaPreserved: true,
          backendEnrollmentChanged: false,
        });
      }
    }
    console.log(
      JSON.stringify({
        ok: true,
        phase,
        productionChanged: false,
        iamChanged: false,
        backendEnrollmentChanged: false,
      }),
    );
  } catch (error) {
    const known = [
      "AccessDeniedException",
      "AccessDenied",
      "ExpiredTokenException",
      "ResourceConflictException",
      "ResourceNotFoundException",
      "TooManyRequestsException",
    ].find((code) => String(error?.stderr ?? "").includes(code));
    console.error(
      JSON.stringify({
        ok: false,
        phase,
        failureCode: error?.safeCode ?? known ?? "ADMISSION_DEPLOYMENT_STOPPED",
        productionChanged: false,
      }),
    );
    process.exitCode = 1;
  }
}
