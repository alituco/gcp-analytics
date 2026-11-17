import { ACCESS_TEST_TARGET } from "./access-test-target.mjs";

// This first rollout is intentionally restricted to the isolated test targets.
export const TEST_TARGET = Object.freeze({
  account: "377790490017",
  region: "us-west-2",
  poolId: "us-west-2_7Fejm5mMU",
  databaseHost: "ep-cold-hall-ad2rhvtl.c-2.us-east-1.aws.neon.tech",
  functionName: "dashboard360-test-user-migration",
});

export const AUTHENTICATION_ERROR = "Authentication failed";
export const QUERY = `SELECT migration_id, email, password_hash
FROM public.cognito_migration_credentials
WHERE issuer = $1 AND lower(btrim(email)) = $2
LIMIT 2`;

const failure = () => new Error(AUTHENTICATION_ERROR);
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Existing application hashes use cost 12. Higher costs need a separate
// latency review before admission to Cognito's fixed five-second trigger.
const BCRYPT = /^\$2[aby]\$(0[4-9]|1[0-2])\$[./A-Za-z0-9]{53}$/;

export function configuration(env) {
  const region = env.AWS_REGION;
  const poolId = env.COGNITO_USER_POOL_ID;
  const clientId = env.COGNITO_CLIENT_ID;
  const secretArn = env.MIGRATION_DATABASE_SECRET_ARN;
  const databaseUrl = env.MIGRATION_DATABASE_URL;
  const fromSecretsManager = secretArn !== undefined;
  const fromEnvironment = databaseUrl !== undefined;
  const databaseHost = env.EXPECTED_DATABASE_HOST;
  const accessPreview = env.ACCESS_ENROLLMENT_PREVIEW === "true";
  const enrollmentTarget = env.ACCESS_ENROLLMENT_DATABASE_TARGET;
  const stagingEnrollment = accessPreview && enrollmentTarget === "staging";
  const expectedHost =
    accessPreview && !stagingEnrollment
      ? ACCESS_TEST_TARGET.databaseHost
      : TEST_TARGET.databaseHost;
  if (
    region !== TEST_TARGET.region ||
    poolId !== TEST_TARGET.poolId ||
    !expectedHost ||
    databaseHost !== expectedHost ||
    (enrollmentTarget !== undefined &&
      (!accessPreview ||
        !["isolated", "staging"].includes(enrollmentTarget))) ||
    (accessPreview &&
      (clientId !== ACCESS_TEST_TARGET.clientId ||
        (!stagingEnrollment &&
          (!ACCESS_TEST_TARGET.branchId ||
            !ACCESS_TEST_TARGET.sourceBranchId ||
            ACCESS_TEST_TARGET.branchId ===
              ACCESS_TEST_TARGET.sourceBranchId)))) ||
    typeof clientId !== "string" ||
    !/^[a-z0-9]{1,128}$/.test(clientId) ||
    fromSecretsManager === fromEnvironment ||
    (fromSecretsManager &&
      (typeof secretArn !== "string" ||
        !new RegExp(
          `^arn:aws:secretsmanager:${region}:${TEST_TARGET.account}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$`,
        ).test(secretArn))) ||
    (fromEnvironment &&
      (typeof databaseUrl !== "string" ||
        !databaseUrl ||
        databaseUrl.length > 8192))
  )
    throw failure();
  return {
    region,
    poolId,
    clientId,
    secretArn,
    databaseUrl,
    credentialStore: fromSecretsManager
      ? "secrets-manager"
      : "lambda-environment",
    databaseHost,
    issuer: `https://cognito-idp.${region}.amazonaws.com/${poolId}`,
  };
}

export function normalizedEmail(value) {
  if (typeof value !== "string" || value.length > 320) throw failure();
  const email = value.trim().toLowerCase();
  if (!/^[^@\s\x00-\x1f\x7f]+@[^@\s\x00-\x1f\x7f]+$/u.test(email))
    throw failure();
  return email;
}

export function validateEvent(event, config) {
  if (
    !event ||
    event.triggerSource !== "UserMigration_Authentication" ||
    event.userPoolId !== config.poolId ||
    event.region !== config.region ||
    event.callerContext?.clientId !== config.clientId ||
    typeof event.request?.password !== "string" ||
    event.request.password.length === 0 ||
    Buffer.byteLength(event.request.password, "utf8") > 1024
  )
    throw failure();
  return {
    email: normalizedEmail(event.userName),
    password: event.request.password,
  };
}

export function databaseConfiguration(secretString, config) {
  try {
    if (typeof secretString !== "string" || secretString.length > 16384)
      throw failure();
    const secret = JSON.parse(secretString);
    if (
      !secret ||
      typeof secret.DATABASE_URL !== "string" ||
      secret.DATABASE_URL.length > 8192
    )
      throw failure();
    const url = new URL(secret.DATABASE_URL);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== config.databaseHost ||
      !url.username ||
      !url.password ||
      (url.port && url.port !== "5432") ||
      url.hash ||
      !url.pathname ||
      url.pathname === "/"
    )
      throw failure();
    // Never pass a connectionString to pg: its sslmode parameters can replace
    // the explicit TLS object. Unknown URL options are rejected, not executed.
    for (const [key, value] of url.searchParams) {
      if (key !== "sslmode" || !["require", "verify-full"].includes(value))
        throw failure();
    }
    const database = decodeURIComponent(url.pathname.slice(1));
    if (!database || database.includes("/") || /[\x00-\x1f\x7f]/.test(database))
      throw failure();
    const user = decodeURIComponent(url.username);
    if (
      (config.databaseUser !== undefined && user !== config.databaseUser) ||
      (config.databaseName !== undefined && database !== config.databaseName)
    )
      throw failure();
    return {
      host: config.databaseHost,
      port: 5432,
      database,
      user,
      password: decodeURIComponent(url.password),
      ssl: {
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        servername: config.databaseHost,
      },
      max: 1,
      connectionTimeoutMillis: 1000,
      idleTimeoutMillis: 1000,
      query_timeout: 1100,
      statement_timeout: 1000,
      options: "-c default_transaction_read_only=on -c lock_timeout=750",
      application_name: config.functionName ?? TEST_TARGET.functionName,
      allowExitOnIdle: true,
    };
  } catch {
    throw failure();
  }
}

function credentialRow(result, email) {
  if (!Array.isArray(result?.rows) || result.rows.length !== 1) throw failure();
  const row = result.rows[0];
  if (
    !row ||
    typeof row.migration_id !== "string" ||
    !UUID.test(row.migration_id) ||
    normalizedEmail(row.email) !== email ||
    typeof row.password_hash !== "string" ||
    !BCRYPT.test(row.password_hash)
  )
    throw failure();
  return row;
}

/** Dependencies are injected so all failure paths can be exercised offline. */
export function createMigrationHandler({
  env,
  getSecret,
  createPool,
  comparePassword,
  configure = configuration,
  budgetMs = 4000,
}) {
  return async function handler(event, context = {}) {
    context.callbackWaitsForEmptyEventLoop = false;
    const abort = new AbortController();
    let pool;
    let client;
    let closing;
    let timer;
    const release = (destroy) => {
      const acquired = client;
      client = undefined;
      if (acquired) {
        try {
          acquired.release(destroy);
        } catch {
          /* Never expose driver errors. */
        }
      }
    };
    const close = () => {
      if (pool && !closing) closing = Promise.resolve().then(() => pool.end());
      return closing ?? Promise.resolve();
    };
    const assertActive = () => {
      if (abort.signal.aborted) throw failure();
    };
    try {
      const config = configure(env, context);
      const { email, password } = validateEvent(event, config);
      const lambdaRemaining =
        typeof context.getRemainingTimeInMillis === "function"
          ? context.getRemainingTimeInMillis() - 250
          : budgetMs;
      const remaining = Math.min(4000, budgetMs, lambdaRemaining);
      if (!Number.isFinite(remaining) || remaining <= 0) throw failure();

      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          release(true);
          reject(failure());
        }, remaining);
      });
      const migrate = async () => {
        const secret =
          config.credentialStore === "lambda-environment"
            ? JSON.stringify({ DATABASE_URL: config.databaseUrl })
            : await getSecret(config, abort.signal);
        assertActive();
        pool = createPool(databaseConfiguration(secret, config));
        // pg emits idle connection errors separately from query promises.
        // Install a listener so those details never become uncaught logs.
        pool.on("error", () => {});
        client = await pool.connect();
        let row;
        try {
          // Acquisition can resolve after the deadline and outer cleanup.
          // Its client still must be destroyed, without issuing a query.
          assertActive();
          row = credentialRow(
            await client.query({ text: QUERY, values: [config.issuer, email] }),
            email,
          );
        } finally {
          release(abort.signal.aborted);
        }
        await close();
        assertActive();
        if (!(await comparePassword(password, row.password_hash)))
          throw failure();
        assertActive();
        return {
          ...event,
          response: {
            finalUserStatus: "CONFIRMED",
            messageAction: "SUPPRESS",
            forceAliasCreation: false,
            userAttributes: {
              email,
              email_verified: "false",
              "custom:legacy_migration_id": row.migration_id,
            },
          },
        };
      };
      return await Promise.race([migrate(), deadline]);
    } catch {
      // Do not attach a cause, original message, event, identifier, or secret.
      throw failure();
    } finally {
      clearTimeout(timer);
      abort.abort();
      release(true);
      // Deadline failures must not wait indefinitely for transport cleanup.
      void close().catch(() => {});
    }
  };
}
