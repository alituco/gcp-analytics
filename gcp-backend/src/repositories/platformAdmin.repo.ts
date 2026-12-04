import { pool } from "../config/db";

/** Explicit, active platform assignments are independent of a franchisee or legacy role. */
export async function isPlatformAdmin(userId: number): Promise<boolean> {
  try {
    const { rows } = await pool.query(
      `SELECT 1 FROM public.platform_admin_assignments a
       JOIN public.users u ON u.id = a.user_id
       WHERE a.user_id = $1 AND a.is_active AND u.is_active`,
      [userId],
    );
    return rows.length > 0;
  } catch (error) {
    if ((error as { code?: string }).code === "42P01") return false;
    throw error;
  }
}
