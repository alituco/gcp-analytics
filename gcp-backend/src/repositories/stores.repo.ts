import type { PoolClient } from "pg";
import { pool } from "../config/db";

export type DbStore = {
  id: number;
  store_key: string;
  brand_key: string;
  display_name: string;
  owner_franchisee_id: number;
  franchisee_name?: string | null;
  is_active: boolean;
  comp: boolean;
  tags: string[];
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
  tags: string[];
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
  tags: string[];
  profile_updated_at: string | null;
  royalty_rate: number | null;
  ad_fund_rate: number | null;
};

type Queryable = Pick<PoolClient, "query">;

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
    SELECT
      base.id,
      base.store_key,
      base.brand_key,
      base.display_name,
      base.owner_franchisee_id,
      base.franchisee_name,
      base.is_active,
      base.comp,
      COALESCE(p.tags, ARRAY[]::text[]) AS tags
    FROM (
      SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, f.name AS franchisee_name, s.is_active, s.comp
      FROM stores s
      LEFT JOIN franchisees f ON f.id = s.owner_franchisee_id
      WHERE s.owner_franchisee_id = $1
        AND s.brand_key = $2
        AND ($3::boolean OR s.is_active = true)

      UNION

      SELECT DISTINCT s.id, s.store_key, s.brand_key, s.display_name, s.owner_franchisee_id, f.name AS franchisee_name, s.is_active, s.comp
      FROM franchisee_store_access fsa
      JOIN stores s ON s.id = fsa.store_id
      LEFT JOIN franchisees f ON f.id = s.owner_franchisee_id
      WHERE fsa.franchisee_id = $1
        AND s.brand_key = $2
        AND ($3::boolean OR s.is_active = true)
        AND (fsa.expires_at IS NULL OR fsa.expires_at > NOW())
    ) base
    LEFT JOIN public.store_site_profile p ON p.store_id = base.id
    ORDER BY base.display_name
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
      COALESCE(p.tags, ARRAY[]::text[]) AS tags,
      p.updated_at AS profile_updated_at,
      (rr.royalty_rate_bps::double precision / 10000.0) AS royalty_rate,
      (ar.ad_fund_rate_bps::double precision / 10000.0) AS ad_fund_rate
    FROM stores s
    LEFT JOIN public.store_site_profile p
      ON p.store_id = s.id
    LEFT JOIN LATERAL (
      SELECT r.royalty_rate_bps
      FROM public.store_royalty_rates r
      WHERE r.brand_key = s.brand_key
        AND r.store_key = s.store_key
      ORDER BY
        CASE
          WHEN CURRENT_DATE BETWEEN r.effective_start_date AND COALESCE(r.effective_end_date, 'infinity'::date)
            THEN 0
          WHEN r.effective_start_date <= CURRENT_DATE
            THEN 1
          ELSE 2
        END,
        r.effective_start_date DESC
      LIMIT 1
    ) rr ON true
    LEFT JOIN LATERAL (
      SELECT r.ad_fund_rate_bps
      FROM public.store_ad_fund_rates r
      WHERE r.brand_key = s.brand_key
        AND r.store_key = s.store_key
      ORDER BY
        CASE
          WHEN CURRENT_DATE BETWEEN r.effective_start_date AND COALESCE(r.effective_end_date, 'infinity'::date)
            THEN 0
          WHEN r.effective_start_date <= CURRENT_DATE
            THEN 1
          ELSE 2
        END,
        r.effective_start_date DESC
      LIMIT 1
    ) ar ON true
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

export async function upsertStoreSiteProfile(
  input: {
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
    tags: string[];
  },
  db: Queryable = pool,
): Promise<DbStoreSiteProfile> {
  const { rows } = await db.query<DbStoreSiteProfile>(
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
      tags,
      updated_by_user_id,
      updated_at
    )
    VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now()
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
      tags = EXCLUDED.tags,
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
      tags,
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
      input.tags,
      input.updatedByUserId,
    ],
  );

  return rows[0];
}

type DbStoreRateRow = {
  effective_start_date: string;
  effective_end_date: string | null;
  rate_bps: number;
};

type DbStoreRateFutureRow = {
  effective_start_date: string;
};

type StoreRateKind = "royalty" | "adFund";

function resolveRateTable(kind: StoreRateKind): {
  tableName: string;
  columnName: string;
} {
  if (kind === "royalty") {
    return {
      tableName: "public.store_royalty_rates",
      columnName: "royalty_rate_bps",
    };
  }
  return {
    tableName: "public.store_ad_fund_rates",
    columnName: "ad_fund_rate_bps",
  };
}

export async function upsertStoreRateWithEffectiveDate(
  input: {
    brandKey: string;
    storeKey: string;
    kind: StoreRateKind;
    rateBps: number;
    effectiveStartDate: string;
  },
  db: Queryable = pool,
): Promise<void> {
  const { tableName, columnName } = resolveRateTable(input.kind);

  const currentSql = `
    SELECT
      effective_start_date::text AS effective_start_date,
      effective_end_date::text AS effective_end_date,
      ${columnName} AS rate_bps
    FROM ${tableName}
    WHERE brand_key = $1
      AND store_key = $2
      AND effective_start_date <= $3::date
      AND (effective_end_date IS NULL OR effective_end_date >= $3::date)
    ORDER BY effective_start_date DESC
    LIMIT 1
  `;
  const currentResult = await db.query<DbStoreRateRow>(currentSql, [
    input.brandKey,
    input.storeKey,
    input.effectiveStartDate,
  ]);
  const current = currentResult.rows[0];

  if (current && current.rate_bps === input.rateBps) {
    return;
  }

  if (current && current.effective_start_date === input.effectiveStartDate) {
    const updateAtStartSql = `
      UPDATE ${tableName}
      SET ${columnName} = $4
      WHERE brand_key = $1
        AND store_key = $2
        AND effective_start_date = $3::date
    `;
    await db.query(updateAtStartSql, [
      input.brandKey,
      input.storeKey,
      input.effectiveStartDate,
      input.rateBps,
    ]);
    return;
  }

  let newEndDate: string | null = current?.effective_end_date ?? null;

  if (current) {
    const truncateCurrentSql = `
      UPDATE ${tableName}
      SET effective_end_date = ($3::date - INTERVAL '1 day')::date
      WHERE brand_key = $1
        AND store_key = $2
        AND effective_start_date = $4::date
    `;
    await db.query(truncateCurrentSql, [
      input.brandKey,
      input.storeKey,
      input.effectiveStartDate,
      current.effective_start_date,
    ]);
  } else {
    const futureSql = `
      SELECT effective_start_date::text AS effective_start_date
      FROM ${tableName}
      WHERE brand_key = $1
        AND store_key = $2
        AND effective_start_date > $3::date
      ORDER BY effective_start_date ASC
      LIMIT 1
    `;
    const futureResult = await db.query<DbStoreRateFutureRow>(futureSql, [
      input.brandKey,
      input.storeKey,
      input.effectiveStartDate,
    ]);
    const future = futureResult.rows[0];
    if (future) {
      const boundedEndSql = `
        SELECT ($1::date - INTERVAL '1 day')::date::text AS effective_start_date
      `;
      const bounded = await db.query<DbStoreRateFutureRow>(boundedEndSql, [
        future.effective_start_date,
      ]);
      newEndDate = bounded.rows[0]?.effective_start_date ?? null;
    }
  }

  const insertSql = `
    INSERT INTO ${tableName} (
      brand_key,
      store_key,
      effective_start_date,
      effective_end_date,
      ${columnName}
    )
    VALUES ($1, $2, $3::date, $4::date, $5)
  `;
  await db.query(insertSql, [
    input.brandKey,
    input.storeKey,
    input.effectiveStartDate,
    newEndDate,
    input.rateBps,
  ]);
}
