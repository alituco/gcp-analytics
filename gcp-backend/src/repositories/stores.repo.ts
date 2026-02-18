import { pool } from "../config/db";

export type DbStore = {
  id: number;
  store_key: string;
  brand_key: string;
  display_name: string;
  owner_franchisee_id: number;
  is_active: boolean;
};

/**
 * Get all stores accessible to a user's franchisee for a specific brand.
 * Includes both owned stores and stores granted via franchisee_store_access.
 */
export async function getUserAccessibleStores(
  franchiseeId: number,
  brandKey: string,
): Promise<DbStore[]> {
  const { rows } = await pool.query(
    `
    SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, s.is_active
    FROM stores s
    WHERE s.owner_franchisee_id = $1 
      AND s.brand_key = $2 
      AND s.is_active = true

    UNION

    SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, s.is_active
    FROM franchisee_store_access fsa
    JOIN stores s ON s.id = fsa.store_id
    WHERE fsa.franchisee_id = $1
      AND s.brand_key = $2
      AND s.is_active = true
      AND (fsa.expires_at IS NULL OR fsa.expires_at > NOW())
    ORDER BY display_name
    `,
    [franchiseeId, brandKey],
  );

  return rows;
}
