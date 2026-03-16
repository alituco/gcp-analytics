import { pool } from "../config/db";

export type DbStore = {
  id: number;
  store_key: string;
  brand_key: string;
  display_name: string;
  owner_franchisee_id: number;
  is_active: boolean;
  comp: boolean;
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
    SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, s.is_active, s.comp
    FROM stores s
    WHERE s.owner_franchisee_id = $1 
      AND s.brand_key = $2 
      AND s.is_active = true

    UNION

    SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, s.is_active, s.comp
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

export async function updateStoreCompFlags(input: {
  brandKey: string;
  updates: Array<{ storeId: number; comp: boolean }>;
}): Promise<number> {
  if (input.updates.length === 0) return 0;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let updatedCount = 0;
    for (const update of input.updates) {
      const result = await client.query(
        `
          UPDATE stores
          SET comp = $3,
              updated_at = now()
          WHERE id = $1
            AND brand_key = $2
        `,
        [update.storeId, input.brandKey, update.comp],
      );
      updatedCount += result.rowCount ?? 0;
    }
    await client.query("COMMIT");
    return updatedCount;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export type DbBrandStoreDisplayName = {
  store_key: string;
  display_name: string;
};

export type DbBrandStoreMetadata = {
  store_key: string;
  display_name: string;
  owner_franchisee_id: number;
  franchisee_name: string | null;
  comp: boolean;
};

export async function getBrandStoreDisplayNames(
  brandKey: string,
): Promise<DbBrandStoreDisplayName[]> {
  const { rows } = await pool.query<DbBrandStoreDisplayName>(
    `
    SELECT store_key, display_name
    FROM stores
    WHERE brand_key = $1
      AND is_active = true
    `,
    [brandKey],
  );
  return rows;
}

export async function getBrandStoreMetadata(
  brandKey: string,
): Promise<DbBrandStoreMetadata[]> {
  const { rows } = await pool.query<DbBrandStoreMetadata>(
    `
    SELECT
      s.store_key,
      s.display_name,
      s.owner_franchisee_id,
      f.name AS franchisee_name,
      s.comp
    FROM stores s
    LEFT JOIN franchisees f
      ON f.id = s.owner_franchisee_id
    WHERE s.brand_key = $1
      AND s.is_active = true
    `,
    [brandKey],
  );
  return rows;
}
