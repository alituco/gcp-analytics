import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import bcrypt from "bcryptjs";
import {
  AUTHENTICATION_ERROR,
  QUERY,
  TEST_TARGET,
  configuration,
  createMigrationHandler,
  databaseConfiguration,
} from "../src/migration.mjs";

const PASSWORD = "  Test-only password!  ";
const HASH = await bcrypt.hash(PASSWORD, 4);
const ID = "7f4f4b41-2fb8-4c30-b38d-56639a749dc1";
const ENV = {
  AWS_REGION: TEST_TARGET.region,
  COGNITO_USER_POOL_ID: TEST_TARGET.poolId,
  COGNITO_CLIENT_ID: "testclient123",
  EXPECTED_DATABASE_HOST: TEST_TARGET.databaseHost,
  MIGRATION_DATABASE_SECRET_ARN:
    "arn:aws:secretsmanager:us-west-2:377790490017:secret:dashboard360/test/migration-AbCd12",
};
const SECRET = JSON.stringify({
  DATABASE_URL: `postgresql://migration_reader:test-only-password@${TEST_TARGET.databaseHost}/neondb?sslmode=require`,
});
const environmentCredentials = () => {
  const env = {
    ...ENV,
    MIGRATION_DATABASE_URL: JSON.parse(SECRET).DATABASE_URL,
  };
  delete env.MIGRATION_DATABASE_SECRET_ARN;
  return env;
};
const credential = () => ({
  migration_id: ID,
  email: "member@example.test",
  password_hash: HASH,
});
const event = () => ({
  version: "1",
  triggerSource: "UserMigration_Authentication",
  region: TEST_TARGET.region,
  userPoolId: TEST_TARGET.poolId,
  callerContext: { clientId: ENV.COGNITO_CLIENT_ID },
  userName: "  Member@Example.Test  ",
  request: { password: PASSWORD, clientMetadata: { role: "admin" } },
  response: {
    userAttributes: { email_verified: "true", role: "admin" },
    forceAliasCreation: true,
  },
});
const genericFailure = (error) => {
  assert.equal(error.message, AUTHENTICATION_ERROR);
  assert.equal(error.cause, undefined);
  return true;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function harness(options = {}) {
  const calls = {
    secret: [],
    pools: [],
    queries: [],
    comparisons: [],
    releases: [],
    ends: 0,
  };
  const client = {
    async query(query) {
      calls.queries.push(query);
      if (options.query) return options.query(query);
      return { rows: options.rows ?? [credential()] };
    },
    release(destroy) {
      calls.releases.push(destroy);
      options.release?.(destroy);
    },
  };
  const pool = new EventEmitter();
  pool.connect = options.connect ?? (async () => client);
  pool.end = async () => {
    calls.ends++;
    return options.end?.();
  };
  const handler = createMigrationHandler({
    env: options.env ?? ENV,
    budgetMs: options.budgetMs ?? 4000,
    async getSecret(config, signal) {
      calls.secret.push({ config, signal });
      return options.getSecret ? options.getSecret(config, signal) : SECRET;
    },
    createPool(config) {
      calls.pools.push(config);
      return pool;
    },
    async comparePassword(password, hash) {
      calls.comparisons.push({ password, hash });
      return options.compare
        ? options.compare(password, hash)
        : bcrypt.compare(password, hash);
    },
  });
  return { handler, calls, pool, client };
}

test("authenticates the legacy bcrypt password and returns only approved attributes", async () => {
  const h = harness();
  const input = event();
  const original = structuredClone(input);
  const context = {};
  const result = await h.handler(input, context);
  assert.deepEqual(input, original);
  assert.deepEqual(result.response, {
    finalUserStatus: "CONFIRMED",
    messageAction: "SUPPRESS",
    forceAliasCreation: false,
    userAttributes: {
      email: "member@example.test",
      email_verified: "false",
      "custom:legacy_migration_id": ID,
    },
  });
  assert.deepEqual(result.request, original.request);
  assert.equal(context.callbackWaitsForEmptyEventLoop, false);
  assert.deepEqual(h.calls.queries, [
    {
      text: QUERY,
      values: [
        `https://cognito-idp.us-west-2.amazonaws.com/${TEST_TARGET.poolId}`,
        "member@example.test",
      ],
    },
  ]);
  assert.equal(h.calls.comparisons[0].password, PASSWORD);
  assert.deepEqual(h.calls.releases, [false]);
  assert.equal(h.calls.ends, 1);
});

test("wrong password is rejected and password whitespace is not trimmed", async () => {
  for (const password of ["wrong password", PASSWORD.trim()]) {
    const h = harness();
    const input = event();
    input.request.password = password;
    await assert.rejects(h.handler(input), genericFailure);
    assert.equal(h.calls.comparisons.length, 1);
    assert.equal(h.calls.ends, 1);
  }
});

test("encrypted environment credentials authenticate without any Secrets Manager call", async () => {
  const env = environmentCredentials();
  const h = harness({
    env,
    getSecret: async () => {
      throw new Error("must not call Secrets Manager");
    },
  });
  const result = await h.handler(event());
  assert.equal(result.response.finalUserStatus, "CONFIRMED");
  assert.equal(configuration(env).credentialStore, "lambda-environment");
  assert.equal(h.calls.secret.length, 0);
  assert.equal(h.calls.pools.length, 1);
  assert.equal(h.calls.pools[0].host, TEST_TARGET.databaseHost);
  assert.equal(h.calls.pools[0].ssl.rejectUnauthorized, true);
  assert.equal(
    JSON.stringify(result).includes(env.MIGRATION_DATABASE_URL),
    false,
  );
});

test("staging enrollment target keeps legacy password migration read-only", async () => {
  const env = {
    ...environmentCredentials(),
    ACCESS_ENROLLMENT_PREVIEW: "true",
    ACCESS_ENROLLMENT_DATABASE_TARGET: "staging",
    COGNITO_CLIENT_ID: "6sja61u4oh8e2oqi0qpgtm7t5k",
  };
  const h = harness({ env });
  const input = event();
  input.callerContext.clientId = env.COGNITO_CLIENT_ID;
  const result = await h.handler(input);
  assert.equal(result.response.finalUserStatus, "CONFIRMED");
  assert.equal(h.calls.secret.length, 0);
  assert.equal(h.calls.pools[0].host, TEST_TARGET.databaseHost);
  assert.match(h.calls.pools[0].options, /default_transaction_read_only=on/);
  assert.equal(h.calls.queries.length, 1);
  assert.equal(h.calls.queries[0].text, QUERY);
});

test("exactly one credential source is required, including rejection of empty unused keys", async () => {
  const neither = { ...ENV };
  delete neither.MIGRATION_DATABASE_SECRET_ARN;
  const both = {
    ...ENV,
    MIGRATION_DATABASE_URL: JSON.parse(SECRET).DATABASE_URL,
  };
  for (const env of [
    neither,
    both,
    { ...both, MIGRATION_DATABASE_URL: "" },
    { ...both, MIGRATION_DATABASE_SECRET_ARN: "" },
    { ...neither, MIGRATION_DATABASE_URL: "" },
  ]) {
    const h = harness({ env });
    await assert.rejects(h.handler(event()), genericFailure);
    assert.equal(h.calls.secret.length, 0);
    assert.equal(h.calls.pools.length, 0);
  }
});

test("environment credentials retain host and TLS guards without secret-service access", async () => {
  for (const databaseUrl of [
    JSON.parse(SECRET).DATABASE_URL.replace(
      TEST_TARGET.databaseHost,
      "production.neon.tech",
    ),
    JSON.parse(SECRET).DATABASE_URL.replace(
      "sslmode=require",
      "sslmode=disable",
    ),
    "not a URL test-only-password",
  ]) {
    const h = harness({
      env: { ...environmentCredentials(), MIGRATION_DATABASE_URL: databaseUrl },
    });
    await assert.rejects(h.handler(event()), genericFailure);
    assert.equal(h.calls.secret.length, 0);
    assert.equal(h.calls.pools.length, 0);
  }
});

test("environment credential failures do not log or expose the URL", async (t) => {
  const logs = ["log", "error", "warn"].map((method) =>
    t.mock.method(console, method, () => {}),
  );
  const env = environmentCredentials();
  const h = harness({
    env,
    query: async () => {
      throw new Error(env.MIGRATION_DATABASE_URL);
    },
  });
  await assert.rejects(h.handler(event()), genericFailure);
  assert.equal(h.calls.secret.length, 0);
  assert(logs.every((log) => log.mock.callCount() === 0));
});

test("production entry point resolves process environment without eager AWS requests", async () => {
  const { handler } = await import("../src/handler.mjs");
  // Invalid events must fail before opening a database or sending an AWS call.
  const saved = Object.fromEntries(
    [...Object.keys(ENV), "MIGRATION_DATABASE_URL"].map((key) => [
      key,
      process.env[key],
    ]),
  );
  try {
    Object.assign(process.env, environmentCredentials());
    delete process.env.MIGRATION_DATABASE_SECRET_ARN;
    await assert.rejects(
      handler({ ...event(), triggerSource: "UserMigration_ForgotPassword" }),
      genericFailure,
    );
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("rejects unsupported triggers and mismatched event identity before any secret/DB access", async () => {
  const invalid = [
    null,
    {},
    ...[
      (e) => {
        e.triggerSource = "UserMigration_ForgotPassword";
      },
      (e) => {
        e.triggerSource = "PreSignUp_SignUp";
      },
      (e) => {
        e.userPoolId = "us-west-2_other";
      },
      (e) => {
        e.region = "us-east-1";
      },
      (e) => {
        e.callerContext.clientId = "otherclient";
      },
      (e) => {
        delete e.callerContext;
      },
      (e) => {
        delete e.request.password;
      },
      (e) => {
        e.request.password = 123;
      },
      (e) => {
        e.request.password = "";
      },
      (e) => {
        e.request.password = "x".repeat(1025);
      },
      (e) => {
        e.userName = "not-an-email";
      },
      (e) => {
        e.userName = "injected\n@example.test";
      },
    ].map((mutate) => {
      const e = event();
      mutate(e);
      return e;
    }),
  ];
  for (const input of invalid) {
    const h = harness();
    await assert.rejects(h.handler(input), genericFailure);
    assert.equal(h.calls.secret.length, 0);
    assert.equal(h.calls.pools.length, 0);
  }
});

test("rejects missing or non-test configuration before I/O", async () => {
  for (const key of Object.keys(ENV)) {
    const env = { ...ENV };
    delete env[key];
    const h = harness({ env });
    await assert.rejects(h.handler(event()), genericFailure);
    assert.equal(h.calls.secret.length, 0);
  }
  for (const override of [
    { AWS_REGION: "us-west-1" },
    { COGNITO_USER_POOL_ID: "us-west-2_production" },
    { EXPECTED_DATABASE_HOST: "production.neon.tech" },
    {
      MIGRATION_DATABASE_SECRET_ARN: ENV.MIGRATION_DATABASE_SECRET_ARN.replace(
        "377790490017",
        "111111111111",
      ),
    },
    {
      MIGRATION_DATABASE_SECRET_ARN: ENV.MIGRATION_DATABASE_SECRET_ARN.replace(
        "us-west-2",
        "us-east-1",
      ),
    },
  ]) {
    const h = harness({ env: { ...ENV, ...override } });
    await assert.rejects(h.handler(event()), genericFailure);
    assert.equal(h.calls.secret.length, 0);
  }
});

test("requires exactly one well-formed credential row matching the submitted email", async () => {
  for (const rows of [
    [],
    [credential(), credential()],
    [null],
    [{ ...credential(), migration_id: "42" }],
    [{ ...credential(), migration_id: ID.replace("4c30", "fc30") }],
    [{ ...credential(), email: "different@example.test" }],
    [{ ...credential(), password_hash: "plain-text-password" }],
    [{ ...credential(), password_hash: HASH.replace("$04$", "$13$") }],
    [{ ...credential(), password_hash: HASH.replace("$2b$", "$2x$") }],
  ]) {
    const h = harness({ rows });
    await assert.rejects(h.handler(event()), genericFailure);
    assert.equal(h.calls.comparisons.length, 0);
    assert.equal(h.calls.ends, 1);
  }
});

test("binds email as a query parameter and never accepts caller-provided migration attributes", async () => {
  const email = "o'hara@example.test";
  const h = harness({ rows: [{ ...credential(), email }] });
  const input = event();
  input.userName = email;
  input.response.userAttributes["custom:legacy_migration_id"] = "attacker";
  const result = await h.handler(input);
  assert.equal(h.calls.queries[0].text, QUERY);
  assert.equal(h.calls.queries[0].values[1], email);
  assert.equal(
    result.response.userAttributes["custom:legacy_migration_id"],
    ID,
  );
});

test("forces certificate and hostname verification, bounded read-only connections and pool size one", () => {
  const config = databaseConfiguration(SECRET, configuration(ENV));
  assert.equal(config.connectionString, undefined);
  assert.deepEqual(config.ssl, {
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
    servername: TEST_TARGET.databaseHost,
  });
  assert.equal(config.max, 1);
  assert.equal(config.host, TEST_TARGET.databaseHost);
  assert.equal(
    config.options,
    "-c default_transaction_read_only=on -c lock_timeout=750",
  );
  assert.equal(config.statement_timeout, 1000);
  assert.equal(config.query_timeout, 1100);
  assert.equal(config.connectionTimeoutMillis, 1000);
});

test("rejects altered hosts/protocols/TLS settings, injected URL options and malformed secrets", async () => {
  const base = JSON.parse(SECRET).DATABASE_URL;
  const secrets = [
    undefined,
    "not JSON with test-only-password",
    "{}",
    ...[
      base.replace(TEST_TARGET.databaseHost, "production.neon.tech"),
      base.replace("postgresql:", "https:"),
      base.replace("sslmode=require", "sslmode=disable"),
      base + "&sslrootcert=/tmp/ca",
      base + "&options=-c+default_transaction_read_only=off",
      base.replace("/neondb", "/"),
      base + "#fragment",
    ].map((DATABASE_URL) => JSON.stringify({ DATABASE_URL })),
  ];
  for (const secret of secrets) {
    const h = harness({ getSecret: async () => secret });
    await assert.rejects(h.handler(event()), genericFailure);
    assert.equal(h.calls.pools.length, 0);
  }
  assert.throws(
    () =>
      databaseConfiguration(
        "bad JSON with test-only-password",
        configuration(ENV),
      ),
    genericFailure,
  );
});

test("secret, connect, query, cleanup and bcrypt failures expose only the same generic error", async (t) => {
  const logs = ["log", "error", "warn"].map((method) =>
    t.mock.method(console, method, () => {}),
  );
  const fail = async () => {
    throw new Error(
      "test-only-password member@example.test database credential detail",
    );
  };
  for (const options of [
    { getSecret: fail },
    { connect: fail },
    { query: fail },
    { end: fail },
    { compare: fail },
  ]) {
    const h = harness(options);
    await assert.rejects(h.handler(event()), genericFailure);
  }
  assert(logs.every((log) => log.mock.callCount() === 0));
});

test("handles an idle pool error without exposing driver messages", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const h = harness();
  h.pool.connect = async () => {
    h.pool.emit("error", new Error("test-only connection detail"));
    return h.client;
  };
  assert.equal(
    (await h.handler(event())).response.finalUserStatus,
    "CONFIRMED",
  );
  assert.equal(log.mock.callCount(), 0);
});

test("deadline aborts secret acquisition and never starts a late connection", async () => {
  const h = harness({
    budgetMs: 15,
    getSecret: async () => {
      await delay(45);
      return SECRET;
    },
  });
  await assert.rejects(h.handler(event()), genericFailure);
  await delay(55);
  assert.equal(h.calls.secret[0].signal.aborted, true);
  assert.equal(h.calls.pools.length, 0);
});

test("a connection acquired after the deadline is destroyed and pool shutdown settles", async () => {
  let resolveClosed;
  const closed = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const h = harness({
    budgetMs: 15,
    end: () => closed,
    release: () => resolveClosed(),
  });
  h.pool.connect = async () => {
    await delay(45);
    return h.client;
  };
  await assert.rejects(h.handler(event()), genericFailure);
  await delay(65);
  assert.deepEqual(h.calls.releases, [true]);
  assert.equal(h.calls.ends, 1);
  assert.equal(h.calls.queries.length, 0);
  assert.equal(h.calls.comparisons.length, 0);
  await closed;
});

test("deadline destroys an active query connection and prevents late bcrypt work", async () => {
  const h = harness({
    budgetMs: 15,
    query: async () => {
      await delay(45);
      return { rows: [credential()] };
    },
  });
  await assert.rejects(h.handler(event()), genericFailure);
  await delay(55);
  assert.deepEqual(h.calls.releases, [true]);
  assert.equal(h.calls.comparisons.length, 0);
  assert.equal(h.calls.ends, 1);
});

test("a late bcrypt result cannot authenticate after the deadline", async () => {
  const h = harness({
    budgetMs: 15,
    compare: async () => {
      await delay(45);
      return true;
    },
  });
  await assert.rejects(h.handler(event()), genericFailure);
  await delay(55);
  assert.equal(h.calls.ends, 1);
});

test("uses the smaller Lambda remaining-time budget and fails closed when exhausted", async () => {
  const h = harness();
  await assert.rejects(
    h.handler(event(), { getRemainingTimeInMillis: () => 200 }),
    genericFailure,
  );
  assert.equal(h.calls.secret.length, 0);
  const slow = harness({
    query: async () => {
      await delay(45);
      return { rows: [credential()] };
    },
  });
  await assert.rejects(
    slow.handler(event(), { getRemainingTimeInMillis: () => 265 }),
    genericFailure,
  );
  await delay(55);
  assert.deepEqual(slow.calls.releases, [true]);
});
