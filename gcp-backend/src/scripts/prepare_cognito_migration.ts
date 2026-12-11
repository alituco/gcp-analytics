/** Operator-only historical snapshot. Dry run is the default; never run at login. */
import "../config/env";
import { pool } from "../config/db";
import { getCognitoConfig } from "../services/auth/cognito/config";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? "") : "";
}

async function main() {
  const config = getCognitoConfig();
  const expectedHost = arg("--expected-db-host");
  const actualHost =
    process.env.APP_ENV === "staging"
      ? process.env.PGHOST
      : new URL(process.env.DATABASE_URL ?? "").hostname;
  const allActive = process.argv.includes("--all-active");
  const ids = arg("--user-ids").split(",").filter(Boolean).map(Number);
  if (
    !config ||
    !expectedHost ||
    expectedHost !== actualHost ||
    arg("--expected-pool-id") !== config.poolId ||
    allActive === ids.length > 0 ||
    ids.some((id) => !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw new Error(
      "Usage: auth:prepare-migration -- --user-ids 1,2 OR --all-active --expected-db-host HOST --expected-pool-id POOL [--apply]. Explicit account scope and exact host/pool are required.",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    // Serialize the snapshot against account creation/edits and concurrent
    // enrollment. This CLI is deliberately separate from application traffic.
    await client.query("LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE");
    await client.query(
      "LOCK TABLE public.cognito_migration_accounts IN SHARE ROW EXCLUSIVE MODE",
    );
    const { rows } = await client.query(
      `SELECT u.id, u.is_active, u.auth_policy,
        (u.email IS NOT NULL AND lower(btrim(u.email)) ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$') AS valid_email,
        (SELECT count(*) FROM public.users duplicate WHERE lower(btrim(duplicate.email)) = lower(btrim(u.email))) AS email_count,
        EXISTS (SELECT 1 FROM public.user_auth_identities i WHERE i.user_id=u.id AND i.issuer=$1 AND i.provider='cognito') AS native_exists,
        EXISTS (SELECT 1 FROM public.cognito_migration_accounts c WHERE c.user_id=u.id AND c.issuer=$1) AS enrolled,
        EXISTS (SELECT 1 FROM public.cognito_migration_accounts c WHERE c.user_id=u.id AND c.issuer=$1
          AND c.email=lower(btrim(u.email))
          AND c.password_hash_fingerprint IS NOT DISTINCT FROM encode(sha256(convert_to(u.password_hash,'UTF8')),'hex')) AS enrollment_current
       FROM public.users u WHERE ($2::boolean AND u.is_active=true) OR u.id=ANY($3::bigint[]) ORDER BY u.id`,
      [config.issuer, allActive, ids],
    );
    if (!allActive && rows.length !== new Set(ids).size)
      throw new Error(
        "Some requested account IDs do not exist; no enrollment changes were made.",
      );
    const eligible = rows.filter(
      (u) =>
        u.is_active &&
        u.valid_email &&
        Number(u.email_count) === 1 &&
        !u.native_exists &&
        (!u.enrolled || u.enrollment_current) &&
        (u.auth_policy === "legacy" || u.enrolled),
    );
    const report = {
      selected: rows.length,
      eligible: eligible.length,
      alreadyEnrolled: eligible.filter((u) => u.enrolled).length,
      excluded: rows.length - eligible.length,
      // IDs make the dry-run reviewable without disclosing emails or hashes.
      newUserIds: eligible.filter((u) => !u.enrolled).map((u) => String(u.id)),
      excludedUserIds: rows
        .filter((u) => !eligible.includes(u))
        .map((u) => String(u.id)),
    };
    if (process.argv.includes("--apply")) {
      await client.query(
        `INSERT INTO public.cognito_migration_accounts (user_id,issuer,email,password_hash_fingerprint)
         SELECT u.id,$1,lower(btrim(u.email)),
           CASE WHEN u.password_hash IS NULL THEN NULL ELSE encode(sha256(convert_to(u.password_hash,'UTF8')),'hex') END
         FROM public.users u WHERE u.id=ANY($2::bigint[])
         ON CONFLICT (user_id,issuer) DO NOTHING`,
        [config.issuer, eligible.map((u) => u.id)],
      );
      await client.query("COMMIT");
      console.log(JSON.stringify({ action: "enrolled", ...report }));
    } else {
      await client.query("ROLLBACK");
      console.log(JSON.stringify({ action: "dry-run", ...report }));
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

main()
  .catch(() => {
    console.error(
      "Historical enrollment failed. Check explicit account scope, host/pool and migration 0073. No credentials were logged.",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
