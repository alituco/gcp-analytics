import { pool } from "../config/db";

export type DbUser = {
  id: number;
  email: string;
  password_hash: string;
  role: string;
  franchisee_id: number | null;
  is_active: boolean;
};

export async function findUserByEmail(email: string): Promise<DbUser | null> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, role, franchisee_id, is_active
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(id: number): Promise<DbUser | null> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, role, franchisee_id, is_active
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
  role = "admin",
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
): Promise<string[]> {
  const user = await findUserById(userId);
  if (!user) return [];

  // All users are scoped by their franchisee
  // Role (admin/exec/etc) only affects permissions within the franchisee, not brand access
  if (!user.franchisee_id) return [];

  const { rows } = await pool.query(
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
