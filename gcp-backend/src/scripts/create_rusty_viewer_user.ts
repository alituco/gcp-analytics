import "dotenv/config";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { hashPassword } from "../services/auth/passwords";

const RUSTY_BRAND_KEY = "rusty_taco";
const DEFAULT_FRANCHISEE_NAME = "GCP Rusty Viewers";
const DEFAULT_ROLE = "viewer";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function usage(): string {
  return [
    "Usage:",
    "  npm run user:create-rusty-viewer -- --email viewer@example.com --password secret",
    "",
    "Options:",
    "  --email <email>                       Required.",
    "  --password <password>                 Required for new users.",
    "  --role <role>                         Defaults to viewer. Do not use admin for read-only access.",
    "  --franchisee-id <id>                  Use an existing franchisee instead of name lookup/create.",
    `  --franchisee-name <name>              Defaults to "${DEFAULT_FRANCHISEE_NAME}".`,
    "  --allow-multi-brand-franchisee        Allow --franchisee-id even when it already has non-Rusty access.",
    "  --update-existing                     Attach/grant access for an existing user.",
  ].join("\n");
}

function parsePositiveInt(value: string | undefined): number | null {
  const parsed = Number.parseInt(String(value ?? "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function getExistingFranchiseeName(
  client: PoolClient,
  franchiseeId: number,
): Promise<string | null> {
  const { rows } = await client.query<{ name: string }>(
    `
    SELECT name
    FROM public.franchisees
    WHERE id = $1
      AND is_active = true
    LIMIT 1
    `,
    [franchiseeId],
  );
  return rows[0]?.name ?? null;
}

async function getAccessibleBrandsForFranchisee(
  client: PoolClient,
  franchiseeId: number,
): Promise<string[]> {
  const { rows } = await client.query<{ brand_key: string }>(
    `
    SELECT DISTINCT s.brand_key
    FROM public.stores s
    WHERE s.owner_franchisee_id = $1
      AND s.is_active = true

    UNION

    SELECT DISTINCT s.brand_key
    FROM public.franchisee_store_access fsa
    JOIN public.stores s
      ON s.id = fsa.store_id
    WHERE fsa.franchisee_id = $1
      AND s.is_active = true
      AND (fsa.expires_at IS NULL OR fsa.expires_at > now())
    ORDER BY brand_key
    `,
    [franchiseeId],
  );
  return rows.map((row) => row.brand_key);
}

async function getOrCreateFranchiseeId(
  client: PoolClient,
  name: string,
): Promise<number> {
  const existing = await client.query<{ id: string }>(
    `
    SELECT id
    FROM public.franchisees
    WHERE name = $1
    LIMIT 1
    `,
    [name],
  );
  if (existing.rows[0]) return Number(existing.rows[0].id);

  const created = await client.query<{ id: string }>(
    `
    INSERT INTO public.franchisees (name)
    VALUES ($1)
    RETURNING id
    `,
    [name],
  );
  return Number(created.rows[0].id);
}

async function getActiveRustyStoreCount(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `
    SELECT count(*)::text AS count
    FROM public.stores
    WHERE brand_key = $1
      AND is_active = true
    `,
    [RUSTY_BRAND_KEY],
  );
  return Number(rows[0]?.count ?? 0);
}

async function grantAllActiveRustyStores(
  client: PoolClient,
  franchiseeId: number,
): Promise<number> {
  const result = await client.query(
    `
    INSERT INTO public.franchisee_store_access (
      franchisee_id,
      store_id,
      access_role
    )
    SELECT $1, s.id, 'viewer'
    FROM public.stores s
    WHERE s.brand_key = $2
      AND s.is_active = true
    ON CONFLICT (franchisee_id, store_id)
    DO UPDATE
      SET access_role = EXCLUDED.access_role,
          expires_at = NULL
    `,
    [franchiseeId, RUSTY_BRAND_KEY],
  );
  return result.rowCount ?? 0;
}

async function main() {
  const email = String(arg("--email") ?? "")
    .trim()
    .toLowerCase();
  const password = String(arg("--password") ?? "");
  const role = String(arg("--role") ?? DEFAULT_ROLE)
    .trim()
    .toLowerCase();
  const franchiseeName =
    String(arg("--franchisee-name") ?? DEFAULT_FRANCHISEE_NAME).trim() ||
    DEFAULT_FRANCHISEE_NAME;
  const requestedFranchiseeId = parsePositiveInt(arg("--franchisee-id"));
  const updateExisting = hasFlag("--update-existing");
  const allowMultiBrandFranchisee = hasFlag("--allow-multi-brand-franchisee");

  if (!email || (!password && !updateExisting)) {
    console.log(usage());
    process.exit(1);
  }

  if (role === "admin") {
    console.error(
      "Refusing to create a read-only Rusty viewer with role=admin. Use role=viewer.",
    );
    process.exit(1);
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let effectiveFranchiseeName = franchiseeName;
    const franchiseeId = requestedFranchiseeId
      ? requestedFranchiseeId
      : await getOrCreateFranchiseeId(client, franchiseeName);
    if (requestedFranchiseeId) {
      const existingName = await getExistingFranchiseeName(
        client,
        requestedFranchiseeId,
      );
      if (!existingName) {
        throw new Error(
          `Active franchisee not found for --franchisee-id ${requestedFranchiseeId}`,
        );
      }
      const existingBrands = await getAccessibleBrandsForFranchisee(
        client,
        requestedFranchiseeId,
      );
      const nonRustyBrands = existingBrands.filter(
        (brandKey) => brandKey !== RUSTY_BRAND_KEY,
      );
      if (nonRustyBrands.length > 0 && !allowMultiBrandFranchisee) {
        throw new Error(
          [
            `--franchisee-id ${requestedFranchiseeId} already has non-Rusty access: ${nonRustyBrands.join(", ")}.`,
            "Use the default Rusty viewer franchisee instead, or pass --allow-multi-brand-franchisee if this is intentional.",
          ].join(" "),
        );
      }
      effectiveFranchiseeName = existingName;
    }
    const existing = await client.query<{
      id: string;
      email: string;
      role: string;
      franchisee_id: string | null;
    }>(
      `
      SELECT id, email, role, franchisee_id
      FROM public.users
      WHERE email = $1
      LIMIT 1
      `,
      [email],
    );

    let userId: number;
    if (existing.rows[0]) {
      if (!updateExisting) {
        throw new Error(
          `User already exists: ${email}. Re-run with --update-existing to attach viewer access.`,
        );
      }

      userId = Number(existing.rows[0].id);
      await client.query(
        `
        UPDATE public.users
        SET role = $2,
            franchisee_id = $3,
            is_active = true,
            updated_at = now()
        WHERE id = $1
        `,
        [userId, role, franchiseeId],
      );
    } else {
      const passwordHash = await hashPassword(password);
      const created = await client.query<{ id: string }>(
        `
        INSERT INTO public.users (
          email,
          password_hash,
          role,
          franchisee_id
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id
        `,
        [email, passwordHash, role, franchiseeId],
      );
      userId = Number(created.rows[0].id);
    }

    const activeStoreCount = await getActiveRustyStoreCount(client);
    const grantedRows = await grantAllActiveRustyStores(client, franchiseeId);

    await client.query("COMMIT");

    console.log(
      JSON.stringify(
        {
          ok: true,
          userId,
          email,
          role,
          franchiseeId,
          franchiseeName: effectiveFranchiseeName,
          activeRustyStores: activeStoreCount,
          grantedRustyStoreRows: grantedRows,
          capabilities: ["analytics.read", "store_profiles.tags.edit"],
        },
        null,
        2,
      ),
    );
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`Failed: ${detail}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(async (error) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`Failed: ${detail}`);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
