import { pool } from "../config/db";
import type { PoolClient } from "pg";

export type DbacAccessLevel = "read" | "manage";

export async function getDbacAccessLevel(
  userId: number,
  db: Pick<PoolClient, "query"> = pool,
): Promise<DbacAccessLevel | null> {
  try {
    const { rows } = await db.query<{ access_level: string }>(
      `SELECT access_level FROM public.dbac_access_grants WHERE user_id = $1`,
      [userId],
    );
    const level = rows[0]?.access_level;
    return level === "read" || level === "manage" ? level : null;
  } catch (error) {
    // During a rolling deployment the grant migration may not exist yet.
    // Missing grants leave non-admin accounts without Shopify access.
    if ((error as { code?: string }).code === "42P01") return null;
    throw error;
  }
}
