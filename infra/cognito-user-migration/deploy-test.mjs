// Explicitly test-only: builds and attaches the historical migration trigger.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  TEST_TARGET as target,
  databaseConfiguration,
} from "./src/migration.mjs";

if (process.argv.includes("--admission")) {
  await (await import("./deploy-admission-test.mjs")).runAdmissionDeployment();
  process.exit(process.exitCode ?? 0);
}

const directory = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const output = path.resolve(arg("--output-dir") || "");
const profile = process.argv.includes("--profile") ? arg("--profile") : "dev";
const credentialStore = process.argv.includes("--credential-store")
  ? arg("--credential-store")
  : "secrets-manager";
const clientId = "6sja61u4oh8e2oqi0qpgtm7t5k";
const externalRoleArn = process.argv.includes("--execution-role-arn")
  ? arg("--execution-role-arn")
  : undefined;
const roleName = externalRoleArn
  ? externalRoleArn.split("/").at(-1)
  : "dashboard360-test-user-migration";
const secretName = "dashboard360/test/cognito-migration-db";
const attribute = "custom:legacy_migration_id";
const poolArn = `arn:aws:cognito-idp:${target.region}:${target.account}:userpool/${target.poolId}`;
const functionArn = `arn:aws:lambda:${target.region}:${target.account}:function:${target.functionName}`;
const aws = (service, operation, input = {}) => {
  // CLI captures all responses in memory. Never echo client secrets or IAM errors.
  const requestFile = path.join(output, `request-${service}-${operation}.json`);
  fs.writeFileSync(requestFile, JSON.stringify(input), { mode: 0o600 });
  try {
    const result = execFileSync(
      "aws",
      [
        service,
        operation,
        "--profile",
        profile,
        "--region",
        target.region,
        "--no-cli-pager",
        "--output",
        "json",
        "--cli-binary-format",
        "base64",
        "--cli-input-json",
        `file://${requestFile}`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return result.trim() ? JSON.parse(result) : {};
  } finally {
    fs.rmSync(requestFile, { force: true });
  }
};
const save = (name, value) =>
  fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2), {
    mode: 0o600,
  });
function updatePayload(service, operation, description) {
  const skeleton = JSON.parse(
    execFileSync(
      "aws",
      [service, operation, "--generate-cli-skeleton", "input"],
      { encoding: "utf8" },
    ),
  );
  return Object.fromEntries(
    Object.keys(skeleton)
      .filter((key) => key in description)
      .map((key) => [key, description[key]]),
  );
}

try {
  assert(
    process.argv.includes("--apply") && process.argv.includes("--output-dir"),
  );
  assert(output.startsWith("/tmp/") || output.startsWith("/private/tmp/"));
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  assert(["secrets-manager", "lambda-environment"].includes(credentialStore));
  const secretText = fs.readFileSync(
    path.join(output, "database-secret.json"),
    "utf8",
  );
  const database = databaseConfiguration(secretText, {
    databaseHost: target.databaseHost,
  });
  assert.equal(database.user, "dashboard360_cognito_migration_test");
  const databaseUrl = JSON.parse(secretText).DATABASE_URL;
  assert.equal(aws("sts", "get-caller-identity").Account, target.account);
  const pool = aws("cognito-idp", "describe-user-pool", {
    UserPoolId: target.poolId,
  }).UserPool;
  const client = aws("cognito-idp", "describe-user-pool-client", {
    UserPoolId: target.poolId,
    ClientId: clientId,
  }).UserPoolClient;
  const mfa = aws("cognito-idp", "get-user-pool-mfa-config", {
    UserPoolId: target.poolId,
  });
  assert.equal(pool.Name, "dashboard360-test");
  assert.equal(pool.MfaConfiguration, "ON");
  assert.equal(mfa.MfaConfiguration, "ON");
  assert(
    mfa.EmailMfaConfiguration && !mfa.SoftwareTokenMfaConfiguration?.Enabled,
  );
  assert(client.ExplicitAuthFlows.includes("ALLOW_USER_PASSWORD_AUTH"));
  assert(!client.WriteAttributes.includes(attribute));
  assert(
    !pool.LambdaConfig?.UserMigration ||
      pool.LambdaConfig.UserMigration === functionArn,
  );
  const clientSnapshot = { ...client };
  delete clientSnapshot.ClientSecret;
  // Preserve the original before first mutation. Re-runs don't overwrite rollback evidence.
  if (!fs.existsSync(path.join(output, "pool-before.json"))) {
    save("pool-before.json", pool);
    save("client-before.json", clientSnapshot);
    save("mfa-before.json", mfa);
  }
  execFileSync("npm", ["test"], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const archive = path.join(output, "migration.zip");
  fs.rmSync(archive, { force: true });
  execFileSync(
    "zip",
    [
      "-qr",
      archive,
      "src",
      "node_modules",
      "package.json",
      "package-lock.json",
    ],
    { cwd: directory },
  );

  let secret;
  const receipt = path.join(output, "secret-receipt.json");
  if (credentialStore === "lambda-environment") {
    secret = null;
  } else if (fs.existsSync(receipt)) {
    secret = JSON.parse(fs.readFileSync(receipt));
    assert(
      secret.ARN.startsWith(
        `arn:aws:secretsmanager:${target.region}:${target.account}:secret:${secretName}-`,
      ),
    );
  } else {
    // Pass secret content by file to avoid credentials in process arguments.
    const result = execFileSync(
      "aws",
      [
        "secretsmanager",
        "create-secret",
        "--profile",
        profile,
        "--region",
        target.region,
        "--name",
        secretName,
        "--description",
        "Restricted read-only historical credential view on the isolated cognito_setup branch",
        "--secret-string",
        `file://${path.join(output, "database-secret.json")}`,
        "--tags",
        "Key=Environment,Value=test",
        "--output",
        "json",
        "--no-cli-pager",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    secret = JSON.parse(result);
    save("secret-receipt.json", secret);
  }
  const roleArn =
    externalRoleArn ?? `arn:aws:iam::${target.account}:role/${roleName}`;
  assert(roleArn.startsWith(`arn:aws:iam::${target.account}:role/`));
  // Existing role names are reserved for this package. Validate trust before reuse.
  let role;
  try {
    role = aws("iam", "get-role", { RoleName: roleName }).Role;
  } catch (error) {
    if (externalRoleArn) throw error;
    if (!String(error.stderr).includes("NoSuchEntity")) throw error;
    role = aws("iam", "create-role", {
      RoleName: roleName,
      AssumeRolePolicyDocument: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "lambda.amazonaws.com" },
            Action: "sts:AssumeRole",
          },
        ],
      }),
      Tags: [{ Key: "Environment", Value: "test" }],
    }).Role;
  }
  assert.equal(role.Arn, roleArn);
  assert.deepEqual(
    role.AssumeRolePolicyDocument.Statement.map((s) => s.Principal),
    [{ Service: "lambda.amazonaws.com" }],
  );
  assert(
    role.AssumeRolePolicyDocument.Statement.every(
      (s) => s.Effect === "Allow" && s.Action === "sts:AssumeRole",
    ),
  );
  if (externalRoleArn) {
    assert.equal(
      credentialStore,
      "lambda-environment",
      "An external logs-only role cannot retrieve secrets",
    );
    const documents = [];
    for (const name of aws("iam", "list-role-policies", { RoleName: roleName })
      .PolicyNames) {
      documents.push(
        aws("iam", "get-role-policy", { RoleName: roleName, PolicyName: name })
          .PolicyDocument,
      );
    }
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
    const allowed = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ];
    assert(
      documents.every((document) =>
        document.Statement.every(
          (statement) =>
            statement.Effect === "Allow" &&
            !statement.NotAction &&
            !statement.NotResource &&
            [statement.Action]
              .flat()
              .every((action) => allowed.includes(action)),
        ),
      ),
      "External execution role must grant only log-writing actions",
    );
    save("external-execution-role.json", {
      arn: roleArn,
      policies: documents,
      modified: false,
      note: "Existing log resources may exclude this test function. Production requires a dedicated correctly scoped role.",
    });
  } else {
    assert.equal(
      aws("iam", "list-attached-role-policies", { RoleName: roleName })
        .AttachedPolicies.length,
      0,
      "Unexpected attached execution policy",
    );
    assert(
      aws("iam", "list-role-policies", {
        RoleName: roleName,
      }).PolicyNames.every((name) => name === "migration-runtime"),
      "Unexpected inline execution policy",
    );
    const logGroup = `/aws/lambda/${target.functionName}`;
    try {
      aws("logs", "create-log-group", { logGroupName: logGroup });
    } catch (error) {
      if (!String(error.stderr).includes("ResourceAlreadyExistsException"))
        throw error;
    }
    aws("logs", "put-retention-policy", {
      logGroupName: logGroup,
      retentionInDays: 7,
    });
    const policy = {
      Version: "2012-10-17",
      Statement: [
        ...(secret
          ? [
              {
                Effect: "Allow",
                Action: "secretsmanager:GetSecretValue",
                Resource: secret.ARN,
              },
            ]
          : []),
        {
          Effect: "Allow",
          Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
          Resource: `arn:aws:logs:${target.region}:${target.account}:log-group:${logGroup}:*`,
        },
      ],
    };
    // Private backups make updates reviewable without ever printing credentials.
    try {
      const beforePolicy = aws("iam", "get-role-policy", {
        RoleName: roleName,
        PolicyName: "migration-runtime",
      });
      save("role-policy-before-update.json", beforePolicy);
    } catch (error) {
      if (!String(error.stderr).includes("NoSuchEntity")) throw error;
    }
    save("execution-policy.json", policy);
    aws("iam", "put-role-policy", {
      RoleName: roleName,
      PolicyName: "migration-runtime",
      PolicyDocument: JSON.stringify(policy),
    });
  }
  const configuration = {
    FunctionName: target.functionName,
    Role: roleArn,
    Runtime: "nodejs22.x",
    Handler: "src/handler.handler",
    Timeout: 5,
    MemorySize: 1024,
    Architectures: ["arm64"],
    Environment: {
      Variables: {
        COGNITO_USER_POOL_ID: target.poolId,
        COGNITO_CLIENT_ID: clientId,
        ...(secret
          ? { MIGRATION_DATABASE_SECRET_ARN: secret.ARN }
          : { MIGRATION_DATABASE_URL: databaseUrl }),
        EXPECTED_DATABASE_HOST: target.databaseHost,
      },
    },
  };
  let existing;
  try {
    existing = aws("lambda", "get-function-configuration", {
      FunctionName: target.functionName,
    });
  } catch (error) {
    if (!String(error.stderr).includes("ResourceNotFoundException"))
      throw error;
  }
  if (!existing) {
    // New role trust can take several seconds to propagate. Retry only that known error.
    for (let attempt = 0; ; attempt++) {
      try {
        aws("lambda", "create-function", {
          ...configuration,
          Code: { ZipFile: fs.readFileSync(archive).toString("base64") },
          Tags: { Environment: "test" },
        });
        break;
      } catch (error) {
        if (attempt >= 4 || !String(error.stderr).includes("cannot be assumed"))
          throw error;
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  } else {
    assert.equal(existing.Role, roleArn);
    save("lambda-before-update.json", existing);
    const deployed = aws("lambda", "get-function", {
      FunctionName: target.functionName,
    });
    const priorZip = await fetch(deployed.Code.Location);
    assert(priorZip.ok, "Unable to back up deployed Lambda ZIP");
    fs.writeFileSync(
      path.join(output, "lambda-before-update.zip"),
      Buffer.from(await priorZip.arrayBuffer()),
      { mode: 0o600 },
    );
    aws("lambda", "update-function-code", {
      FunctionName: target.functionName,
      ZipFile: fs.readFileSync(archive).toString("base64"),
    });
    execFileSync(
      "aws",
      [
        "lambda",
        "wait",
        "function-updated-v2",
        "--function-name",
        target.functionName,
        "--profile",
        profile,
        "--region",
        target.region,
      ],
      { stdio: "pipe" },
    );
    const { Architectures, ...mutableConfiguration } = configuration;
    assert.deepEqual(existing.Architectures, Architectures);
    aws("lambda", "update-function-configuration", mutableConfiguration);
    execFileSync(
      "aws",
      [
        "lambda",
        "wait",
        "function-updated-v2",
        "--function-name",
        target.functionName,
        "--profile",
        profile,
        "--region",
        target.region,
      ],
      { stdio: "pipe" },
    );
  }
  execFileSync(
    "aws",
    [
      "lambda",
      "wait",
      "function-active-v2",
      "--function-name",
      target.functionName,
      "--profile",
      profile,
      "--region",
      target.region,
    ],
    { stdio: "pipe" },
  );
  const permission = {
    FunctionName: target.functionName,
    StatementId: "test-cognito-migration",
    Action: "lambda:InvokeFunction",
    Principal: "cognito-idp.amazonaws.com",
    SourceArn: poolArn,
    SourceAccount: target.account,
  };
  if (
    !fs.existsSync(path.join(output, "lambda-permissions-before-update.json"))
  ) {
    let priorPermission = null;
    try {
      priorPermission = JSON.parse(
        aws("lambda", "get-policy", { FunctionName: target.functionName })
          .Policy,
      );
    } catch (error) {
      if (!String(error.stderr).includes("ResourceNotFoundException"))
        throw error;
    }
    save("lambda-permissions-before-update.json", priorPermission);
  }
  try {
    aws("lambda", "add-permission", permission);
  } catch (error) {
    if (!String(error.stderr).includes("ResourceConflictException"))
      throw error;
    const policy = JSON.parse(
      aws("lambda", "get-policy", { FunctionName: target.functionName }).Policy,
    );
    const statement = policy.Statement.find(
      (s) => s.Sid === permission.StatementId,
    );
    assert.equal(statement?.Principal?.Service, permission.Principal);
    assert.equal(statement?.Condition?.ArnLike?.["AWS:SourceArn"], poolArn);
    assert.equal(
      statement?.Condition?.StringEquals?.["AWS:SourceAccount"],
      target.account,
    );
  }
  const schema = pool.SchemaAttributes.find((a) => a.Name === attribute);
  if (schema) assert.equal(schema.Mutable, false);
  else
    aws("cognito-idp", "add-custom-attributes", {
      UserPoolId: target.poolId,
      CustomAttributes: [
        {
          Name: "legacy_migration_id",
          AttributeDataType: "String",
          Mutable: false,
          Required: false,
          StringAttributeConstraints: { MinLength: "36", MaxLength: "36" },
        },
      ],
    });
  const clientUpdate = updatePayload(
    "cognito-idp",
    "update-user-pool-client",
    client,
  );
  clientUpdate.UserPoolId = target.poolId;
  clientUpdate.ReadAttributes = [
    ...new Set([...client.ReadAttributes, attribute]),
  ].sort();
  aws("cognito-idp", "update-user-pool-client", clientUpdate);
  const poolUpdate = updatePayload("cognito-idp", "update-user-pool", pool);
  poolUpdate.UserPoolId = target.poolId;
  poolUpdate.PoolName = pool.Name;
  poolUpdate.LambdaConfig = {
    ...pool.LambdaConfig,
    UserMigration: functionArn,
  };
  aws("cognito-idp", "update-user-pool", poolUpdate);
  const afterMfa = aws("cognito-idp", "get-user-pool-mfa-config", {
    UserPoolId: target.poolId,
  });
  assert.deepEqual(afterMfa, mfa);
  const afterClient = aws("cognito-idp", "describe-user-pool-client", {
    UserPoolId: target.poolId,
    ClientId: clientId,
  }).UserPoolClient;
  const afterPool = aws("cognito-idp", "describe-user-pool", {
    UserPoolId: target.poolId,
  }).UserPool;
  for (const [key, value] of Object.entries(clientUpdate))
    assert.deepEqual(afterClient[key], value, `Client setting changed: ${key}`);
  for (const [key, value] of Object.entries(poolUpdate)) {
    if (key === "UserPoolId" || key === "PoolName") continue;
    assert.deepEqual(afterPool[key], value, `Pool setting changed: ${key}`);
  }
  assert(!afterClient.WriteAttributes.includes(attribute));
  save("deployment.json", {
    functionArn,
    roleArn,
    credentialStore,
    ...(secret ? { secretArn: secret.ARN } : {}),
    poolId: target.poolId,
    clientId,
    deployedAt: new Date().toISOString(),
  });
  console.log(
    JSON.stringify({
      status: "test-trigger-attached",
      functionArn,
      poolId: target.poolId,
      mfaPreserved: true,
      attributeReadOnly: true,
    }),
  );
} catch (error) {
  // Action names and AWS error codes are safe; raw stderr may contain request data.
  const awsError = /\(([^)]+)\) when calling the ([A-Za-z]+) operation/.exec(
    String(error.stderr ?? ""),
  );
  console.error(
    JSON.stringify({
      status: "test-deployment-stopped",
      error: awsError ? `${awsError[2]}: ${awsError[1]}` : error.name,
      reason: error.code === "ERR_ASSERTION" ? error.message : undefined,
      output,
    }),
  );
  process.exitCode = 1;
}
