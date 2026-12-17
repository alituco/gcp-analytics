import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { getAccessScope } from "../services/accessV2/runtime";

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
  has_drive_through: boolean | null;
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
  has_drive_through: boolean | null;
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

export type DbStoreRatePeriod = {
  store_id: number;
  rate_kind: "royalty" | "adFund";
  rate_bps: number;
  effective_start_date: string;
  effective_end_date: string | null;
  is_current: boolean;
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
  db: Queryable = pool,
): Promise<DbStore[]> {
  const v2 = getAccessScope(brandKey);
  if (v2) {
    const ids = [...new Set(v2.windows.map((window) => window.storeId))];
    if (!ids.length) return [];
    const { rows } = await db.query<DbStore>(
      `SELECT s.id,s.store_key,s.brand_key,s.display_name,s.owner_franchisee_id,
              f.name AS franchisee_name,s.is_active,s.comp,COALESCE(p.tags,ARRAY[]::text[]) AS tags
       FROM public.stores s LEFT JOIN public.franchisees f ON f.id=s.owner_franchisee_id
       LEFT JOIN public.store_site_profile p ON p.store_id=s.id
       WHERE s.brand_key=$1 AND s.id=ANY($2::bigint[]) AND ($3::boolean OR s.is_active)
       ORDER BY s.display_name`,
      [brandKey, ids, includeInactive],
    );
    return rows;
  }
  const { rows } = await db.query(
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

export async function listMooyahPlumReportStores(
  db: Pick<typeof pool, "query"> = pool,
) {
  const { rows } = await db.query<{
    storeKey: string;
    displayName: string;
    comp: boolean;
    included: boolean;
  }>(`SELECT s.store_key AS "storeKey",
      s.display_name AS "displayName", s.comp, p.dsr_included AS included
    FROM public.stores s
    JOIN public.mooyah_plum_franchisees p ON p.store_key = s.store_key
    WHERE s.brand_key = 'mooyah'
    ORDER BY s.store_key::numeric`);
  return rows.map((store) => ({
    ...store,
    storeIdNum: Number(store.storeKey),
  }));
}

export type MooyahReportStoreUpdate = {
  storeKey: string;
  comp?: boolean;
  included?: boolean;
};

export async function updateMooyahPlumReportStores(
  updates: MooyahReportStoreUpdate[],
) {
  await pool.query(
    `WITH changes AS MATERIALIZED (
      SELECT roster.store_key, input.comp, input.included
      FROM jsonb_to_recordset($1::jsonb) AS input("storeKey" text, comp boolean, included boolean)
      JOIN public.mooyah_plum_franchisees roster ON roster.store_key = input."storeKey"
      ORDER BY roster.store_key
      FOR UPDATE OF roster
    ), saved_comp AS (
      UPDATE public.stores s
      SET comp = c.comp, updated_at = now()
      FROM changes c
      WHERE s.brand_key = 'mooyah' AND s.store_key = c.store_key AND c.comp IS NOT NULL
    )
    UPDATE public.mooyah_plum_franchisees roster
    SET dsr_included = c.included
    FROM changes c
    WHERE roster.store_key = c.store_key AND c.included IS NOT NULL`,
    [JSON.stringify(updates)],
  );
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
  const scope = getAccessScope(brandKey);
  if (scope)
    return (await getUserAccessibleStores(0, brandKey, true)).map((s) => ({
      store_key: s.store_key,
      display_name: s.display_name,
    }));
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
  const scope = getAccessScope(brandKey);
  if (scope)
    return (await getUserAccessibleStores(0, brandKey, true)).map((s) => ({
      store_key: s.store_key,
      display_name: s.display_name,
      owner_franchisee_id: s.owner_franchisee_id,
      franchisee_name: s.franchisee_name ?? null,
      comp: s.comp,
    }));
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
      p.has_drive_through,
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

export async function getCurrentAndFutureStoreRatePeriods(
  storeIds: number[],
  brandKey: string,
): Promise<DbStoreRatePeriod[]> {
  if (storeIds.length === 0) return [];

  const { rows } = await pool.query<DbStoreRatePeriod>(
    `
      WITH rate_periods AS (
        SELECT
          s.id AS store_id,
          'royalty'::text AS rate_kind,
          r.royalty_rate_bps AS rate_bps,
          r.effective_start_date,
          r.effective_end_date,
          CURRENT_DATE BETWEEN r.effective_start_date
            AND COALESCE(r.effective_end_date, 'infinity'::date) AS is_current
        FROM public.stores s
        JOIN public.store_royalty_rates r
          ON r.brand_key = s.brand_key
         AND r.store_key = s.store_key
        WHERE s.id = ANY($1::bigint[])
          AND s.brand_key = $2
          AND (
            CURRENT_DATE BETWEEN r.effective_start_date
              AND COALESCE(r.effective_end_date, 'infinity'::date)
            OR r.effective_start_date > CURRENT_DATE
          )

        UNION ALL

        SELECT
          s.id AS store_id,
          'adFund'::text AS rate_kind,
          r.ad_fund_rate_bps AS rate_bps,
          r.effective_start_date,
          r.effective_end_date,
          CURRENT_DATE BETWEEN r.effective_start_date
            AND COALESCE(r.effective_end_date, 'infinity'::date) AS is_current
        FROM public.stores s
        JOIN public.store_ad_fund_rates r
          ON r.brand_key = s.brand_key
         AND r.store_key = s.store_key
        WHERE s.id = ANY($1::bigint[])
          AND s.brand_key = $2
          AND (
            CURRENT_DATE BETWEEN r.effective_start_date
              AND COALESCE(r.effective_end_date, 'infinity'::date)
            OR r.effective_start_date > CURRENT_DATE
          )
      )
      SELECT
        store_id,
        rate_kind,
        rate_bps,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        is_current
      FROM rate_periods
      ORDER BY
        store_id,
        CASE WHEN is_current THEN 0 ELSE 1 END,
        effective_start_date,
        rate_kind
    `,
    [storeIds, brandKey],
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
    hasDriveThrough: boolean | null;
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
      has_drive_through,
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
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now()
    )
    ON CONFLICT (store_id)
    DO UPDATE SET
      address = EXCLUDED.address,
      area_sqft = EXCLUDED.area_sqft,
      real_estate_type = EXCLUDED.real_estate_type,
      service_bar_model = EXCLUDED.service_bar_model,
      has_drive_through = EXCLUDED.has_drive_through,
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
      has_drive_through,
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
      input.hasDriveThrough,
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

/**
 * Replace only the user-defined tags for a store profile.
 *
 * This intentionally has its own narrow query so callers that are allowed to
 * manage tags cannot overwrite site details or financial-rate configuration.
 * It also creates the profile row when a store has not been profiled yet.
 */
export async function upsertStoreSiteProfileTags(
  input: {
    storeId: number;
    updatedByUserId: number;
    tags: string[];
  },
  db: Queryable = pool,
): Promise<DbStoreSiteProfile> {
  const { rows } = await db.query<DbStoreSiteProfile>(
    `
    INSERT INTO public.store_site_profile (
      store_id,
      tags,
      updated_by_user_id,
      updated_at
    )
    VALUES ($1, $2, $3, now())
    ON CONFLICT (store_id)
    DO UPDATE SET
      tags = EXCLUDED.tags,
      updated_by_user_id = EXCLUDED.updated_by_user_id,
      updated_at = now()
    RETURNING
      store_id,
      address,
      area_sqft,
      real_estate_type,
      service_bar_model,
      has_drive_through,
      parking_spots_count,
      parking_spots_raw,
      has_patio,
      seats_interior,
      seats_patio,
      notes,
      tags,
      updated_at
    `,
    [input.storeId, input.tags, input.updatedByUserId],
  );

  return rows[0];
}

type DbStoreRateRow = {
  id: string | number;
  effective_start_date: string;
  effective_end_date: string | null;
  rate_bps: number;
};

type DbStoreRateFutureRow = {
  effective_start_date: string;
};

type StoreRateKind = "royalty" | "adFund";
const OPEN_ENDED_RATE_DATE = "9999-12-31";

function resolveRateTable(kind: StoreRateKind): {
  tableName: string;
  columnName: string;
  dbKind: "royalty" | "ad_fund";
} {
  if (kind === "royalty") {
    return {
      tableName: "public.store_royalty_rates",
      columnName: "royalty_rate_bps",
      dbKind: "royalty",
    };
  }
  return {
    tableName: "public.store_ad_fund_rates",
    columnName: "ad_fund_rate_bps",
    dbKind: "ad_fund",
  };
}

async function insertStoreRateAudit(
  db: Queryable,
  input: {
    brandKey: string;
    storeKey: string;
    kind: StoreRateKind;
    rateRowId: number;
    action: "insert" | "update" | "truncate";
    oldRow: DbStoreRateRow | null;
    newRow: DbStoreRateRow | null;
    changedByUserId: number;
  },
): Promise<void> {
  const { dbKind } = resolveRateTable(input.kind);
  await db.query(
    `
      INSERT INTO public.store_rate_change_audit (
        brand_key,
        store_key,
        rate_kind,
        rate_row_id,
        action,
        old_effective_start_date,
        old_effective_end_date,
        old_rate_bps,
        new_effective_start_date,
        new_effective_end_date,
        new_rate_bps,
        changed_by_user_id
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6::date,
        $7::date,
        $8,
        $9::date,
        $10::date,
        $11,
        $12
      )
    `,
    [
      input.brandKey,
      input.storeKey,
      dbKind,
      input.rateRowId,
      input.action,
      input.oldRow?.effective_start_date ?? null,
      input.oldRow?.effective_end_date ?? null,
      input.oldRow?.rate_bps ?? null,
      input.newRow?.effective_start_date ?? null,
      input.newRow?.effective_end_date ?? null,
      input.newRow?.rate_bps ?? null,
      input.changedByUserId,
    ],
  );
}

export async function upsertStoreRateWithEffectiveDate(
  input: {
    brandKey: string;
    storeKey: string;
    kind: StoreRateKind;
    rateBps: number;
    effectiveStartDate: string;
    changedByUserId?: number;
  },
  db: Queryable = pool,
): Promise<void> {
  const { tableName, columnName } = resolveRateTable(input.kind);

  const currentSql = `
    SELECT
      id,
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
    const updateAtStartSql = input.changedByUserId
      ? `
        UPDATE ${tableName}
        SET
          ${columnName} = $4,
          updated_by_user_id = $5,
          updated_at = now()
        WHERE brand_key = $1
          AND store_key = $2
          AND effective_start_date = $3::date
        RETURNING
          id,
          effective_start_date::text AS effective_start_date,
          effective_end_date::text AS effective_end_date,
          ${columnName} AS rate_bps
      `
      : `
        UPDATE ${tableName}
        SET ${columnName} = $4
        WHERE brand_key = $1
          AND store_key = $2
          AND effective_start_date = $3::date
        RETURNING
          id,
          effective_start_date::text AS effective_start_date,
          effective_end_date::text AS effective_end_date,
          ${columnName} AS rate_bps
      `;
    const updateResult = await db.query<DbStoreRateRow>(
      updateAtStartSql,
      input.changedByUserId
        ? [
            input.brandKey,
            input.storeKey,
            input.effectiveStartDate,
            input.rateBps,
            input.changedByUserId,
          ]
        : [
            input.brandKey,
            input.storeKey,
            input.effectiveStartDate,
            input.rateBps,
          ],
    );
    const updated = updateResult.rows[0];
    if (updated && input.changedByUserId) {
      await insertStoreRateAudit(db, {
        brandKey: input.brandKey,
        storeKey: input.storeKey,
        kind: input.kind,
        rateRowId: Number(updated.id),
        action: "update",
        oldRow: current,
        newRow: updated,
        changedByUserId: input.changedByUserId,
      });
    }
    return;
  }

  let newEndDate: string = current?.effective_end_date ?? OPEN_ENDED_RATE_DATE;

  if (current) {
    const truncateCurrentSql = input.changedByUserId
      ? `
        UPDATE ${tableName}
        SET
          effective_end_date = ($3::date - INTERVAL '1 day')::date,
          updated_by_user_id = $5,
          updated_at = now()
        WHERE brand_key = $1
          AND store_key = $2
          AND effective_start_date = $4::date
        RETURNING
          id,
          effective_start_date::text AS effective_start_date,
          effective_end_date::text AS effective_end_date,
          ${columnName} AS rate_bps
      `
      : `
        UPDATE ${tableName}
        SET effective_end_date = ($3::date - INTERVAL '1 day')::date
        WHERE brand_key = $1
          AND store_key = $2
          AND effective_start_date = $4::date
        RETURNING
          id,
          effective_start_date::text AS effective_start_date,
          effective_end_date::text AS effective_end_date,
          ${columnName} AS rate_bps
      `;
    const truncateResult = await db.query<DbStoreRateRow>(
      truncateCurrentSql,
      input.changedByUserId
        ? [
            input.brandKey,
            input.storeKey,
            input.effectiveStartDate,
            current.effective_start_date,
            input.changedByUserId,
          ]
        : [
            input.brandKey,
            input.storeKey,
            input.effectiveStartDate,
            current.effective_start_date,
          ],
    );
    const truncated = truncateResult.rows[0];
    if (truncated && input.changedByUserId) {
      await insertStoreRateAudit(db, {
        brandKey: input.brandKey,
        storeKey: input.storeKey,
        kind: input.kind,
        rateRowId: Number(truncated.id),
        action: "truncate",
        oldRow: current,
        newRow: truncated,
        changedByUserId: input.changedByUserId,
      });
    }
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
      newEndDate =
        bounded.rows[0]?.effective_start_date ?? OPEN_ENDED_RATE_DATE;
    }
  }

  const insertSql = input.changedByUserId
    ? `
      INSERT INTO ${tableName} (
        brand_key,
        store_key,
        effective_start_date,
        effective_end_date,
        ${columnName},
        created_by_user_id,
        updated_by_user_id,
        updated_at
      )
      VALUES ($1, $2, $3::date, $4::date, $5, $6, $6, now())
      RETURNING
        id,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        ${columnName} AS rate_bps
    `
    : `
      INSERT INTO ${tableName} (
        brand_key,
        store_key,
        effective_start_date,
        effective_end_date,
        ${columnName}
      )
      VALUES ($1, $2, $3::date, $4::date, $5)
      RETURNING
        id,
        effective_start_date::text AS effective_start_date,
        effective_end_date::text AS effective_end_date,
        ${columnName} AS rate_bps
    `;
  const insertResult = await db.query<DbStoreRateRow>(
    insertSql,
    input.changedByUserId
      ? [
          input.brandKey,
          input.storeKey,
          input.effectiveStartDate,
          newEndDate,
          input.rateBps,
          input.changedByUserId,
        ]
      : [
          input.brandKey,
          input.storeKey,
          input.effectiveStartDate,
          newEndDate,
          input.rateBps,
        ],
  );
  const inserted = insertResult.rows[0];
  if (inserted && input.changedByUserId) {
    await insertStoreRateAudit(db, {
      brandKey: input.brandKey,
      storeKey: input.storeKey,
      kind: input.kind,
      rateRowId: Number(inserted.id),
      action: "insert",
      oldRow: null,
      newRow: inserted,
      changedByUserId: input.changedByUserId,
    });
  }
}
