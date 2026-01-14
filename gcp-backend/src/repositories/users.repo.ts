import { pool } from "../config/db";

export type DbUser = {
  id: number;
  email: string;
  password_hash: string;
  role: string;
  is_active: boolean;
};

export async function findUserByEmail(email: string): Promise<DbUser | null> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, role, is_active
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(id: number): Promise<DbUser | null> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, role, is_active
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
