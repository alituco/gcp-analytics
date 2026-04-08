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

export type DbStoreSiteProfile = {
  store_id: number;
  address: string | null;
  area_sqft: number | null;
  real_estate_type: string | null;
  service_bar_model: string | null;
  parking_spots_count: number | null;
  parking_spots_raw: string | null;
  has_patio: boolean | null;
  seats_interior: number | null;
  seats_patio: number | null;
  notes: string | null;
  updated_at: string | null;
};

export type DbStoreWithSiteProfile = DbStore & {
  address: string | null;
  area_sqft: number | null;
  real_estate_type: string | null;
  service_bar_model: string | null;
  parking_spots_count: number | null;
  parking_spots_raw: string | null;
  has_patio: boolean | null;
  seats_interior: number | null;
  seats_patio: number | null;
  notes: string | null;
  profile_updated_at: string | null;
};

/**
 * Get all stores accessible to a user's franchisee for a specific brand.
 * Includes both owned stores and stores granted via franchisee_store_access.
 */
export async function getUserAccessibleStores(
  franchiseeId: number,
  brandKey: string,
  includeInactive = false,
): Promise<DbStore[]> {
  const { rows } = await pool.query(
    `
    SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, s.is_active, s.comp
    FROM stores s
    WHERE s.owner_franchisee_id = $1 
      AND s.brand_key = $2 
      AND ($3::boolean OR s.is_active = true)

    UNION

    SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, s.is_active, s.comp
    FROM franchisee_store_access fsa
    JOIN stores s ON s.id = fsa.store_id
    WHERE fsa.franchisee_id = $1
      AND s.brand_key = $2
      AND ($3::boolean OR s.is_active = true)
      AND (fsa.expires_at IS NULL OR fsa.expires_at > NOW())
    ORDER BY display_name
    `,
    [franchiseeId, brandKey, includeInactive],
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

export async function getUserAccessibleStoresWithSiteProfile(
  franchiseeId: number,
  brandKey: string,
): Promise<DbStoreWithSiteProfile[]> {
  const stores = await getUserAccessibleStores(franchiseeId, brandKey);
  if (stores.length === 0) return [];

  const storeIds = stores.map((s) => s.id);

  const { rows } = await pool.query<DbStoreWithSiteProfile>(
    `
    SELECT
      s.id,
      s.store_key,
      s.brand_key,
      s.display_name,
      s.owner_franchisee_id,
      s.is_active,
      s.comp,
      p.address,
      p.area_sqft,
      p.real_estate_type,
      p.service_bar_model,
      p.parking_spots_count,
      p.parking_spots_raw,
      p.has_patio,
      p.seats_interior,
      p.seats_patio,
      p.notes,
      p.updated_at AS profile_updated_at
    FROM stores s
    LEFT JOIN public.store_site_profile p
      ON p.store_id = s.id
    WHERE s.id = ANY($1::bigint[])
    ORDER BY
      CASE
        WHEN s.store_key ~ '^[0-9]+$'
          THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
        ELSE 2147483647
      END,
      s.display_name
    `,
    [storeIds],
  );

  return rows;
}

export async function upsertStoreSiteProfile(input: {
  storeId: number;
  updatedByUserId: number;
  address: string | null;
  areaSqft: number | null;
  realEstateType: string | null;
  serviceBarModel: string | null;
  parkingSpotsCount: number | null;
  parkingSpotsRaw: string | null;
  hasPatio: boolean | null;
  seatsInterior: number | null;
  seatsPatio: number | null;
  notes: string | null;
}): Promise<DbStoreSiteProfile> {
  const { rows } = await pool.query<DbStoreSiteProfile>(
    `
    INSERT INTO public.store_site_profile (
      store_id,
      address,
      area_sqft,
      real_estate_type,
      service_bar_model,
      parking_spots_count,
      parking_spots_raw,
      has_patio,
      seats_interior,
      seats_patio,
      notes,
      updated_by_user_id,
      updated_at
    )
    VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now()
    )
    ON CONFLICT (store_id)
    DO UPDATE SET
      address = EXCLUDED.address,
      area_sqft = EXCLUDED.area_sqft,
      real_estate_type = EXCLUDED.real_estate_type,
      service_bar_model = EXCLUDED.service_bar_model,
      parking_spots_count = EXCLUDED.parking_spots_count,
      parking_spots_raw = EXCLUDED.parking_spots_raw,
      has_patio = EXCLUDED.has_patio,
      seats_interior = EXCLUDED.seats_interior,
      seats_patio = EXCLUDED.seats_patio,
      notes = EXCLUDED.notes,
      updated_by_user_id = EXCLUDED.updated_by_user_id,
      updated_at = now()
    RETURNING
      store_id,
      address,
      area_sqft,
      real_estate_type,
      service_bar_model,
      parking_spots_count,
      parking_spots_raw,
      has_patio,
      seats_interior,
      seats_patio,
      notes,
      updated_at
    `,
    [
      input.storeId,
      input.address,
      input.areaSqft,
      input.realEstateType,
      input.serviceBarModel,
      input.parkingSpotsCount,
      input.parkingSpotsRaw,
      input.hasPatio,
      input.seatsInterior,
      input.seatsPatio,
      input.notes,
      input.updatedByUserId,
    ],
  );

  return rows[0];
}
