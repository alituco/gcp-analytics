import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "dotenv";
import { getCognitoConfig } from "../services/auth/cognito/config";

const databaseKeys = [
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
  "PGSSLMODE",
] as const;
const schedulerKeys = [
  "RUSTY_PLUM_SCHEDULER_ENABLED",
  "PLUM_INGESTION_SCHEDULER_ENABLED",
  "DUNN_DAILY_REPORT_SCHEDULER_ENABLED",
  "FRANCHISEE_INVOICE_SCHEDULER_ENABLED",
  "COGS_SYNC_SCHEDULER_ENABLED",
  "DUNN_HOT_COLD_SCHEDULER_ENABLED",
];

export function stagingPreviewEnvironment(input: {
  database: Record<string, string>;
  auth: Record<string, string>;
  expectedHost: string;
  expectedPool: string;
  port: number;
}): Record<string, string> {
  const { database, auth, expectedHost, expectedPool, port } = input;
  if (
    auth.APP_ENV !== "staging" ||
    auth.APP_PRODUCTION !== "false" ||
    !expectedHost ||
    database.PGHOST !== expectedHost ||
    !["require", "verify-full"].includes(database.PGSSLMODE) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  ) {
    throw new Error("Staging preview target or runtime settings are invalid");
  }
  const configuredDatabase: Record<string, string> = {};
  for (const key of databaseKeys) {
    const value = database[key] ?? (key === "PGPORT" ? "5432" : "");
    if (!value.trim())
      throw new Error(`Missing staging database setting ${key}`);
    configuredDatabase[key] = value;
  }
  if (!/^\d+$/.test(configuredDatabase.PGPORT)) {
    throw new Error("Invalid staging database port");
  }
  const databasePort = Number(configuredDatabase.PGPORT);
  if (databasePort < 1 || databasePort > 65535) {
    throw new Error("Invalid staging database port");
  }

  // The private auth file supplies only the already-reviewed runtime. Its old
  // database target cannot survive this overlay, and staging.env cannot change
  // authentication, provider, cookies, or jobs.
  const environment = Object.fromEntries(
    Object.entries(auth).filter(
      ([key]) =>
        !key.startsWith("PG") &&
        key !== "DATABASE_URL" &&
        key !== "DATABASE_URL_UNPOOLED",
    ),
  );
  Object.assign(environment, configuredDatabase, {
    // The supplied staging file may require TLS without hostname validation.
    // This local launcher always strengthens that setting to verified TLS.
    PGSSLMODE: "verify-full",
    APP_ENV: "staging",
    APP_PRODUCTION: "false",
    NODE_ENV: "development",
    COOKIE_SECURE: "false",
    // The access preview must never serve broad legacy permissions for an
    // account whose reviewed translation has not been applied yet.
    ACCESS_REQUIRE_V2: "true",
    PORT: String(port),
  });
  for (const key of schedulerKeys) environment[key] = "false";

  const cognito = getCognitoConfig(environment);
  if (
    !cognito ||
    !expectedPool ||
    cognito.poolId !== expectedPool ||
    new URL(cognito.publicOrigin).hostname !== "localhost" ||
    !environment.COOKIE_NAME
  ) {
    throw new Error(
      "Staging preview requires its explicit local Cognito configuration",
    );
  }
  return environment;
}

async function main() {
  const options = new Map<string, string>();
  const allowed = new Set([
    "--database-env",
    "--auth-config",
    "--expected-db-host",
    "--expected-pool-id",
    "--port",
  ]);
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = [args[i], args[i + 1]];
    if (
      !allowed.has(key) ||
      options.has(key) ||
      !value ||
      value.startsWith("--")
    ) {
      throw new Error("Invalid or duplicate launcher option");
    }
    options.set(key, value);
  }
  const required = (key: string): string => {
    const value = options.get(key);
    if (!value) throw new Error(`Missing launcher option ${key}`);
    return value;
  };
  const database = parse(readFileSync(resolve(required("--database-env"))));
  const auth: unknown = JSON.parse(
    readFileSync(resolve(required("--auth-config")), "utf8"),
  );
  if (
    !auth ||
    typeof auth !== "object" ||
    Array.isArray(auth) ||
    Object.values(auth).some((value) => typeof value !== "string")
  ) {
    throw new Error(
      "Auth runtime must be a private JSON object of string values",
    );
  }
  const environment = stagingPreviewEnvironment({
    database,
    auth: auth as Record<string, string>,
    expectedHost: required("--expected-db-host"),
    expectedPool: required("--expected-pool-id"),
    port: Number(options.get("--port") ?? "4041"),
  });

  // loadEnvironment() reads cwd/staging.env with override:true. An empty private
  // cwd ensures no unrelated checkout's environment can override the target.
  process.umask(0o077);
  const runtimeDirectory = mkdtempSync(join(tmpdir(), "gcp-staging-preview-"));
  chmodSync(runtimeDirectory, 0o700);
  process.once("exit", () =>
    rmSync(runtimeDirectory, { recursive: true, force: true }),
  );
  process.chdir(runtimeDirectory);
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith("PG") ||
      key === "DATABASE_URL" ||
      key === "DATABASE_URL_UNPOOLED"
    )
      delete process.env[key];
  }
  Object.assign(process.env, environment);
  await import("./serve_auth_preview");
}

if (require.main === module) {
  void main().catch(() => {
    // JSON and connection errors can contain private input. Do not echo them.
    console.error(
      "Staging preview could not start. Check --database-env, --auth-config, --expected-db-host, --expected-pool-id, optional --port, and verify-full TLS. No credentials were logged.",
    );
    process.exitCode = 1;
  });
}
