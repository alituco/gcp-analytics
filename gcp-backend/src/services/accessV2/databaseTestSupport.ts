import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

// These helpers never read the application's DATABASE_URL or load an env file.
export const accessDatabaseConfigured = Boolean(
  process.env.ACCESS_TEST_DATABASE_URL,
);

export function requireAccessDatabaseWhenConfigured(): void {
  if (
    process.env.ACCESS_TEST_REQUIRE_DATABASE === "true" ||
    process.env.CI === "true"
  ) {
    assert.ok(
      accessDatabaseConfigured,
      "Access database integration cannot skip",
    );
  }
}

export function createAccessTestPool(
  databaseUrl = process.env.ACCESS_TEST_DATABASE_URL,
): Pool {
  const input = databaseUrl;
  assert.ok(input, "ACCESS_TEST_DATABASE_URL is required");
  const url = new URL(input);
  assert.equal(process.env.ACCESS_TEST_ALLOW_WRITES, "access-test");
  assert.equal(url.hostname, process.env.ACCESS_TEST_DATABASE_HOST);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
  assert.match(url.pathname, /^\/access_(?:v2_|test)[a-z0-9_]*$/);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.equal(
    url.search,
    "",
    "Test connection options must not override guards",
  );
  return new Pool({
    connectionString: input,
    ssl: false,
    max: 12,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 1_000,
    statement_timeout: 10_000,
  });
}

/** Synthetic minimum of the checked-in legacy schema; never copy production. */
export async function bootstrapAccessTestDatabase(
  databaseUrl?: string,
): Promise<void> {
  const db = createAccessTestPool(databaseUrl);
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.brands (
        brand_key text PRIMARY KEY, display_name text NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.franchisees (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL UNIQUE,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.users (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, email text NOT NULL UNIQUE,
        password_hash text NOT NULL, role text NOT NULL DEFAULT 'admin',
        is_active boolean NOT NULL DEFAULT true,
        franchisee_id bigint REFERENCES public.franchisees(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.stores (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        store_key text NOT NULL, brand_key text NOT NULL REFERENCES public.brands(brand_key),
        display_name text NOT NULL, owner_franchisee_id bigint NOT NULL REFERENCES public.franchisees(id),
        is_active boolean NOT NULL DEFAULT true, comp boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(brand_key, store_key)
      );
      CREATE TABLE IF NOT EXISTS public.franchisee_store_access (
        franchisee_id bigint NOT NULL REFERENCES public.franchisees(id),
        store_id bigint NOT NULL REFERENCES public.stores(id),
        access_role text NOT NULL DEFAULT 'viewer', expires_at timestamptz,
        PRIMARY KEY(franchisee_id,store_id)
      );
      CREATE TABLE IF NOT EXISTS public.store_site_profile (
        store_id bigint PRIMARY KEY REFERENCES public.stores(id), tags text[] NOT NULL DEFAULT '{}'
      );
      INSERT INTO public.brands(brand_key,display_name)
        VALUES('rusty_taco','Synthetic Rusty'),('dunn_brothers','Synthetic Dunn')
        ON CONFLICT DO NOTHING;
    `);
    for (const name of [
      "0065_dbac_access.sql",
      "0070_cognito_authentication.sql",
      "0071_cognito_remembered_sessions.sql",
      "0072_cognito_native_challenges.sql",
      "0073_cognito_historical_accounts.sql",
      "0074_access_authorization.sql",
      "0075_access_enrollment.sql",
      "0076_registered_google_admission.sql",
      "0077_franchisee_invitation_admission.sql",
      "0078_brand_module_availability.sql",
    ]) {
      await db.query(
        await readFile(
          path.resolve(__dirname, "../../migrations", name),
          "utf8",
        ),
      );
    }
  } finally {
    await db.end();
  }
}

/** Each suite gets its own disposable DB so monotonic fences/audit need no bypass. */
export async function createIsolatedAccessTestDatabase(label: string): Promise<{
  databaseUrl: string;
  cleanup: () => Promise<void>;
}> {
  assert.match(label, /^[a-z][a-z0-9_]{0,20}$/);
  const admin = createAccessTestPool();
  const name = `access_v2_${label}_${process.pid}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  assert.match(name, /^access_v2_[a-z0-9_]+$/);
  const url = new URL(process.env.ACCESS_TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  const databaseUrl = url.toString();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    await bootstrapAccessTestDatabase(databaseUrl);
  } catch (error) {
    if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    throw error;
  } finally {
    await admin.end();
  }
  let cleaned = false;
  return {
    databaseUrl,
    cleanup: async () => {
      if (cleaned) return;
      const connection = createAccessTestPool();
      try {
        // The name is generated above and this closure is returned only after
        // successful CREATE; never accept a caller-supplied cleanup database.
        // Pool.end() can resolve while idle sockets are still closing. Let
        // PostgreSQL wait for those clients and report any persistent leak.
        await connection.query(`DROP DATABASE "${name}"`);
        cleaned = true;
      } finally {
        await connection.end();
      }
    },
  };
}
