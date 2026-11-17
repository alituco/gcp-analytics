import { pool } from "../config/db";
import type { PoolClient } from "pg";
type Queryable = Pick<PoolClient, "query">;

export type DbUser = {
  id: number;
  email: string;
  password_hash: string | null;
  auth_policy?: "legacy" | "cognito";
  authorization_version?: 1 | 2;
  legacy_auth_valid_after?: Date | string | null;
  role: string;
  franchisee_id: number | null;
  is_active: boolean;
  access_profile?: "standard" | "dbac_reporting";
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  name?: string | null;
};

export async function findUserByEmail(email: string): Promise<DbUser | null> {
  const { rows } = await pool.query(
    `SELECT *
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(
  id: number,
  db: Queryable = pool,
): Promise<DbUser | null> {
  const { rows } = await db.query(
    `SELECT *
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function createUser(
  email: string,
  passwordHash: string,
  role: string,
) {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, $3)
     RETURNING id, email, role, is_active`,
    [email, passwordHash, role],
  );
  return rows[0];
}

export async function getUserAccessibleBrands(
  userId: number,
  db: Queryable = pool,
): Promise<string[]> {
  const user = await findUserById(userId, db);
  if (!user) return [];

  // All users are scoped by their franchisee
  // Role (admin/exec/etc) only affects permissions within the franchisee, not brand access
  if (!user.franchisee_id) return [];

  const { rows } = await db.query(
    `
    SELECT DISTINCT s.brand_key
    FROM stores s
    WHERE s.owner_franchisee_id = $1 AND s.is_active = true

    UNION

    SELECT DISTINCT s.brand_key
    FROM franchisee_store_access fsa
    JOIN stores s ON s.id = fsa.store_id
    WHERE fsa.franchisee_id = $1
      AND s.is_active = true
      AND (fsa.expires_at IS NULL OR fsa.expires_at > NOW())
    ORDER BY brand_key
    `,
    [user.franchisee_id],
  );

  return rows.map((r: { brand_key: string }) => r.brand_key);
}

export async function getFranchiseeNameById(
  franchiseeId: number,
): Promise<string | null> {
  const { rows } = await pool.query(
    `
    SELECT name
    FROM franchisees
    WHERE id = $1
    LIMIT 1
    `,
    [franchiseeId],
  );

  const name = rows[0]?.name;
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : null;
}
