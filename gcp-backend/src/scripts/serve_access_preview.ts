import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:http";

// No application module is imported until the process is isolated from inherited
// credentials and its working directory contains no application env files.
export async function serveAccessPreview(filename: string): Promise<void> {
  assert.equal(
    process.env.ACCESS_PREVIEW_ALLOW_SERVE,
    "synthetic-local-preview",
  );
  assert.match(
    filename,
    /^\/tmp\/gcp-access-preview-[a-zA-Z0-9]+\/runtime\.json$/,
  );
  const permissions = await stat(filename);
  assert.equal(
    permissions.mode & 0o077,
    0,
    "Preview runtime config must be private",
  );
  const config = JSON.parse(await readFile(filename, "utf8"));
  assert.equal(config.kind, "synthetic-access-preview");
  const database = new URL(config.databaseUrl);
  assert.equal(database.hostname, "127.0.0.1");
  assert.match(database.pathname, /^\/access_v2_preview_[a-z0-9_]+$/);
  assert.equal(database.port, "55439");
  assert.equal(database.username, "access_test");
  assert.equal(database.search, "");
  assert(
    (config.frontendOrigin === "http://localhost:3040" &&
      config.port === 4041) ||
      (config.frontendOrigin === "http://localhost:3046" &&
        config.port === 4046),
    "Unsupported synthetic preview ports",
  );
  assert.equal(config.cookieName, "gcp_access_preview");
  assert.equal(typeof config.jwtSecret, "string");
  assert.ok(config.jwtSecret.length >= 32);
  const directory = path.dirname(filename);
  for (const candidate of [".env", ".env.local", "staging.env"]) {
    await assert.rejects(stat(path.join(directory, candidate)), {
      code: "ENOENT",
    });
  }
  for (const key of Object.keys(process.env)) {
    if (!["PATH", "HOME", "TMPDIR", "LANG", "TERM"].includes(key))
      delete process.env[key];
  }
  await writeFile(path.join(directory, "empty-aws-config"), "", {
    mode: 0o600,
  });
  process.chdir(directory);
  database.searchParams.set("sslmode", "disable");
  Object.assign(process.env, {
    NODE_ENV: "development",
    APP_ENV: "development",
    APP_PRODUCTION: "false",
    AUTH_MODE: "legacy",
    DATABASE_URL: database.toString(),
    PORT: String(config.port),
    COOKIE_NAME: config.cookieName,
    COOKIE_SECURE: "false",
    JWT_SECRET: config.jwtSecret,
    CORS_ORIGIN: config.frontendOrigin,
    AUTH_PUBLIC_ORIGIN: config.frontendOrigin,
    AWS_EC2_METADATA_DISABLED: "true",
    AWS_SDK_LOAD_CONFIG: "0",
    AWS_SHARED_CREDENTIALS_FILE: path.join(directory, "empty-aws-config"),
    AWS_CONFIG_FILE: path.join(directory, "empty-aws-config"),
    EZCATER_PORTAL_ENABLED: "false",
    RUSTY_PLUM_SCHEDULER_ENABLED: "false",
    PLUM_INGESTION_SCHEDULER_ENABLED: "false",
    DUNN_DAILY_REPORT_SCHEDULER_ENABLED: "false",
    FRANCHISEE_INVOICE_SCHEDULER_ENABLED: "false",
    COGS_SYNC_SCHEDULER_ENABLED: "false",
    DUNN_HOT_COLD_SCHEDULER_ENABLED: "false",
    SHOPIFY_SYNC_SCHEDULER_ENABLED: "false",
  });
  const { createApp } = await import("../app");
  const { pool } = await import("../config/db");
  const check = (
    await pool.query(
      "SELECT current_database() AS name,inet_server_addr()::text AS host",
    )
  ).rows[0];
  assert.equal(check.name, database.pathname.slice(1));
  assert.equal(check.host, "127.0.0.1/32");
  const app = createApp();
  const server = createServer((req, res) => {
    res.setHeader("X-Access-Preview", "synthetic-local-preview");
    app(req, res);
  }).listen(config.port, "127.0.0.1", () => {
    process.stdout.write(
      `Synthetic access preview listening at http://127.0.0.1:${config.port}; no schedulers or email delivery started.\n`,
    );
  });
  const stop = () => {
    server.close(() => {
      void pool.end().then(() => process.exit(0));
    });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (require.main === module) {
  serveAccessPreview(process.argv[2] ?? "").catch(() => {
    process.stderr.write("Synthetic preview startup failed safely.\n");
    process.exitCode = 1;
  });
}
