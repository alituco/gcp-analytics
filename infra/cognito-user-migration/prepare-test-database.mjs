// Creates only the isolated trigger's restricted database credential. Never enrolls users.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { TEST_TARGET } from "./src/migration.mjs";

const backend = fileURLToPath(new URL("../../gcp-backend/", import.meta.url));
const requireBackend = createRequire(path.join(backend, "package.json"));
const env = requireBackend("dotenv").parse(
  fs.readFileSync(path.join(backend, "staging.env")),
);
const output = path.resolve(
  process.argv[process.argv.indexOf("--output-dir") + 1] || "",
);
const role = "dashboard360_cognito_migration_test";
const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
let db;
try {
  assert(process.argv.includes("--apply"), "Explicit --apply required");
  assert(
    process.argv.includes("--output-dir") &&
      [path.resolve(os.tmpdir()) + "/", "/tmp/", "/private/tmp/"].some(
        (prefix) => output.startsWith(prefix),
      ),
    "Private temporary output directory required",
  );
  assert.equal(env.PGHOST.replace("-pooler.", "."), TEST_TARGET.databaseHost);
  assert.equal(env.APP_PRODUCTION, "false");
  assert.equal(env.COGNITO_USER_POOL_ID, TEST_TARGET.poolId);
  assert.equal(env.AUTH_MODE, "cognito");
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  const secretFile = path.join(output, "database-secret.json");
  assert(
    !fs.existsSync(secretFile),
    "Credential output already exists; do not rotate implicitly",
  );
  const password = randomBytes(48).toString("hex");
  db = new pg.Client({
    host: TEST_TARGET.databaseHost,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
  });
  await db.connect();
  await db.query("BEGIN");
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM pg_roles WHERE rolname=$1",
        [role],
      )
    ).rows[0].n,
    0,
    "Role already exists; use its existing secret",
  );
  assert(
    (
      await db.query(
        "SELECT to_regclass('public.cognito_migration_credentials') IS NOT NULL AS ready",
      )
    ).rows[0].ready,
  );
  // Password is generated hex, never user input; PostgreSQL role DDL cannot bind it.
  await db.query(
    `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4`,
  );
  await db.query(
    `GRANT CONNECT ON DATABASE ${quote(env.PGDATABASE)} TO ${quote(role)}`,
  );
  await db.query(`GRANT USAGE ON SCHEMA public TO ${quote(role)}`);
  await db.query(
    `GRANT SELECT ON public.cognito_migration_credentials TO ${quote(role)}`,
  );
  await db.query(
    `ALTER ROLE ${quote(role)} SET default_transaction_read_only=on`,
  );
  await db.query(`ALTER ROLE ${quote(role)} SET statement_timeout='1500ms'`);
  await db.query(`ALTER ROLE ${quote(role)} SET lock_timeout='750ms'`);
  const privileges = (
    await db.query(
      `SELECT
    has_table_privilege($1,'public.cognito_migration_credentials','SELECT') AS view_read,
    has_table_privilege($1,'public.cognito_migration_credentials','INSERT,UPDATE,DELETE') AS view_write,
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
     AND c.oid <> 'public.cognito_migration_credentials'::regclass
     AND has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE')) AS other_tables
  `,
      [role],
    )
  ).rows[0];
  assert.equal(privileges.view_read, true);
  assert.equal(privileges.view_write, false);
  assert.equal(
    privileges.other_tables,
    0,
    "Unexpected inherited/PUBLIC data access",
  );
  const url = new URL(
    `postgresql://${TEST_TARGET.databaseHost}/${encodeURIComponent(env.PGDATABASE)}`,
  );
  url.username = role;
  url.password = password;
  url.searchParams.set("sslmode", "verify-full");
  // Write before commit so a filesystem failure rolls back the new role.
  fs.writeFileSync(
    secretFile,
    JSON.stringify({ DATABASE_URL: url.toString() }),
    { mode: 0o600, flag: "wx" },
  );
  await db.query("COMMIT");
  console.log(
    JSON.stringify({
      role,
      databaseHost: TEST_TARGET.databaseHost,
      privileges,
      secretFile,
    }),
  );
} catch (error) {
  if (db) await db.query("ROLLBACK").catch(() => {});
  console.error(
    JSON.stringify({
      status: "test-database-setup-stopped",
      error: error.code ?? error.name,
      reason: error.code === "ERR_ASSERTION" ? error.message : undefined,
    }),
  );
  process.exitCode = 1;
} finally {
  if (db) await db.end();
}
