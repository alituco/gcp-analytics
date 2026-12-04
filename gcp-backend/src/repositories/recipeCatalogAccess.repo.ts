import { pool } from "../config/db";

/** Explicit catalog grants never extend a user's store or sales permissions. */
export async function getUserRecipeCatalogBrands(
  userId: number,
): Promise<string[]> {
  try {
    const { rows } = await pool.query<{ brand_key: string }>(
      `SELECT grant_row.brand_key
       FROM recipe_catalog.access_grants grant_row
       JOIN public.users account ON account.id = grant_row.user_id
       WHERE grant_row.user_id = $1
         AND account.is_active = true
         AND lower(account.role) IN ('admin', 'viewer')
       ORDER BY grant_row.brand_key`,
      [userId],
    );
    return rows.map((row) => row.brand_key);
  } catch (error) {
    // A rolling deployment can briefly run before its optional catalog migration.
    if ((error as { code?: string }).code === "42P01") return [];
    throw error;
  }
}

export { isPlatformAdmin as isRecipePlatformAdmin } from "./platformAdmin.repo";
