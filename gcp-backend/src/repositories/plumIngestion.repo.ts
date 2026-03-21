import { pool } from "../config/db";

export type DbPlumIngestionConfig = {
  id: number;
  brand_key: string;
  enabled: boolean;
  schedule_time_local: string;
  schedule_timezone: string;
  updated_at: Date;
};

export type DbPlumIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed";

export type DbPlumIngestionRunSource = "plum_pos" | "altametrics";

export type DbPlumIngestionRun = {
  id: number;
  trigger_type: "manual" | "scheduled";
  target_busi_date: string;
  status: DbPlumIngestionRunStatus;
  source_used: DbPlumIngestionRunSource;
  rows_attempted: number;
  rows_upserted: number;
  rows_failed: number;
  error_text: string | null;
  requested_by_email: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

export async function getPlumIngestionConfig(
  brandKey: string,
): Promise<DbPlumIngestionConfig | null> {
  const { rows } = await pool.query<DbPlumIngestionConfig>(
    `
      SELECT
        id,
        brand_key,
        enabled,
        schedule_time_local,
        schedule_timezone,
        updated_at
      FROM plum_ingestion_configs
      WHERE brand_key = $1
      LIMIT 1
    `,
    [brandKey],
  );

  return rows[0] ?? null;
}

export async function upsertPlumIngestionConfig(input: {
  brandKey: string;
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  updatedByUserId: number | null;
}): Promise<DbPlumIngestionConfig> {
  const { rows } = await pool.query<DbPlumIngestionConfig>(
    `
      INSERT INTO plum_ingestion_configs (
        brand_key,
        enabled,
        schedule_time_local,
        schedule_timezone,
        created_by_user_id,
        updated_by_user_id,
        created_at,
        updated_at
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $5,
        now(),
        now()
      )
      ON CONFLICT (brand_key)
      DO UPDATE
      SET
        enabled = EXCLUDED.enabled,
        schedule_time_local = EXCLUDED.schedule_time_local,
        schedule_timezone = EXCLUDED.schedule_timezone,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = now()
      RETURNING
        id,
        brand_key,
        enabled,
        schedule_time_local,
        schedule_timezone,
        updated_at
    `,
    [
      input.brandKey,
      input.enabled,
      input.scheduleTimeLocal,
      input.scheduleTimezone,
      input.updatedByUserId,
    ],
  );

  const config = rows[0];
  if (!config) {
    throw new Error("failed to upsert plum ingestion config");
  }
  return config;
}

export async function listPlumIngestionRuns(
  brandKey: string,
  limit: number,
): Promise<DbPlumIngestionRun[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));

  const { rows } = await pool.query<DbPlumIngestionRun>(
    `
      SELECT
        r.id,
        r.trigger_type,
        r.target_busi_date::text AS target_busi_date,
        r.status,
        r.source_used,
        r.rows_attempted,
        r.rows_upserted,
        r.rows_failed,
        r.error_text,
        u.email AS requested_by_email,
        r.created_at,
        r.started_at,
        r.finished_at
      FROM plum_ingestion_runs r
      LEFT JOIN users u
        ON u.id = r.requested_by_user_id
      WHERE r.brand_key = $1
      ORDER BY r.created_at DESC
      LIMIT $2
    `,
    [brandKey, safeLimit],
  );

  return rows;
}

export async function createPlumIngestionRun(input: {
  brandKey: string;
  triggerType: "manual" | "scheduled";
  targetBusiDate: string;
  requestedByUserId: number | null;
}): Promise<DbPlumIngestionRun> {
  const { rows } = await pool.query<DbPlumIngestionRun>(
    `
      WITH inserted AS (
        INSERT INTO plum_ingestion_runs (
          brand_key,
          trigger_type,
          target_busi_date,
          status,
          source_used,
          requested_by_user_id
        )
        VALUES ($1, $2, $3::date, 'pending', 'plum_pos', $4)
        RETURNING
          id,
          trigger_type,
          target_busi_date::text AS target_busi_date,
          status,
          source_used,
          rows_attempted,
          rows_upserted,
          rows_failed,
          error_text,
          requested_by_user_id,
          created_at,
          started_at,
          finished_at
      )
      SELECT
        i.id,
        i.trigger_type,
        i.target_busi_date,
        i.status,
        i.source_used,
        i.rows_attempted,
        i.rows_upserted,
        i.rows_failed,
        i.error_text,
        u.email AS requested_by_email,
        i.created_at,
        i.started_at,
        i.finished_at
      FROM inserted i
      LEFT JOIN users u
        ON u.id = i.requested_by_user_id
    `,
    [
      input.brandKey,
      input.triggerType,
      input.targetBusiDate,
      input.requestedByUserId,
    ],
  );

  const run = rows[0];
  if (!run) {
    throw new Error("failed to create plum ingestion run");
  }
  return run;
}

/** Mark a run as "running" with started_at = now(). */
export async function markPlumIngestionRunRunning(
  runId: number,
): Promise<void> {
  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET status = 'running',
          started_at = now()
      WHERE id = $1
    `,
    [runId],
  );
}

/** Update row counts on a running ingestion run (for progress tracking). */
export async function updatePlumIngestionRunProgress(
  runId: number,
  counts: {
    rowsAttempted: number;
    rowsUpserted: number;
    rowsFailed: number;
  },
): Promise<void> {
  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET rows_attempted = $2,
          rows_upserted  = $3,
          rows_failed    = $4
      WHERE id = $1
    `,
    [runId, counts.rowsAttempted, counts.rowsUpserted, counts.rowsFailed],
  );
}

/** Mark a run as succeeded with final row counts. */
export async function markPlumIngestionRunSucceeded(
  runId: number,
  counts: {
    rowsAttempted: number;
    rowsUpserted: number;
    rowsFailed: number;
  },
  sourceUsed?: DbPlumIngestionRunSource,
): Promise<void> {
  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET status         = 'succeeded',
          source_used    = COALESCE($5, source_used),
          rows_attempted = $2,
          rows_upserted  = $3,
          rows_failed    = $4,
          finished_at    = now()
      WHERE id = $1
    `,
    [
      runId,
      counts.rowsAttempted,
      counts.rowsUpserted,
      counts.rowsFailed,
      sourceUsed ?? null,
    ],
  );
}

/** Mark a run as failed with error text. */
export async function markPlumIngestionRunFailed(
  runId: number,
  errorText: string,
  counts?: {
    rowsAttempted: number;
    rowsUpserted: number;
    rowsFailed: number;
  },
): Promise<void> {
  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET status         = 'failed',
          error_text     = $2,
          rows_attempted = COALESCE($3, rows_attempted),
          rows_upserted  = COALESCE($4, rows_upserted),
          rows_failed    = COALESCE($5, rows_failed),
          finished_at    = now()
      WHERE id = $1
    `,
    [
      runId,
      errorText.slice(0, 2000),
      counts?.rowsAttempted ?? null,
      counts?.rowsUpserted ?? null,
      counts?.rowsFailed ?? null,
    ],
  );
}

/**
 * Look up stores.id by store_key (stripped of leading zeros) for a brand.
 * Returns a map: normalized_store_key → stores.id
 */
export async function lookupStoreIdsByKey(
  brandKey: string,
  storeKeys: string[],
): Promise<Map<string, number>> {
  if (storeKeys.length === 0) return new Map();

  // Build both raw and stripped variants for matching
  const allVariants = new Set<string>();
  const strippedToRaw = new Map<string, string>();
  for (const raw of storeKeys) {
    const stripped = raw.replace(/^0+/, "") || "0";
    allVariants.add(raw);
    allVariants.add(stripped);
    strippedToRaw.set(stripped, raw);
  }

  const { rows } = await pool.query<{ store_key: string; id: number }>(
    `
      SELECT store_key, id
      FROM stores
      WHERE brand_key = $1
        AND store_key = ANY($2)
    `,
    [brandKey, [...allVariants]],
  );

  const result = new Map<string, number>();
  const rawSet = new Set(storeKeys);
  for (const row of rows) {
    // Direct match
    if (rawSet.has(row.store_key)) {
      result.set(row.store_key, row.id);
    }
    // Stripped match → map back to raw key
    const rawKey = strippedToRaw.get(row.store_key);
    if (rawKey) {
      result.set(rawKey, row.id);
    }
  }
  return result;
}

/**
 * Upsert a batch of rows into plum_daily_store_sales.
 * Returns the number of rows actually inserted/updated.
 */
export async function upsertPlumDailyStoreSales(
  rows: Array<{
    brandKey: string;
    storeId: number;
    businessDate: string;
    transCount: number;
    netSales: string;
    grossSales: string;
    tax: string;
    scrapedAt: Date;
    noData: boolean;
    source: "plum_pos" | "altametrics";
  }>,
): Promise<number> {
  if (rows.length === 0) return 0;

  // Build a VALUES clause for batch upsert
  const values: unknown[] = [];
  const placeholders: string[] = [];
  let idx = 1;

  for (const r of rows) {
    placeholders.push(
      `($${idx}, $${idx + 1}, $${idx + 2}::date, $${idx + 3}, $${idx + 4}::numeric, $${idx + 5}::numeric, $${idx + 6}::numeric, $${idx + 7}::timestamptz, $${idx + 8}, $${idx + 9})`,
    );
    values.push(
      r.brandKey,
      r.storeId,
      r.businessDate,
      r.transCount,
      r.netSales,
      r.grossSales,
      r.tax,
      r.scrapedAt,
      r.noData,
      r.source,
    );
    idx += 10;
  }

  const sql = `
    INSERT INTO plum_daily_store_sales
      (brand_key, store_id, business_date, trans_count,
       net_sales, gross_sales, tax, scraped_at, no_data, source)
    VALUES ${placeholders.join(",\n           ")}
    ON CONFLICT (brand_key, store_id, business_date)
    DO UPDATE SET
      trans_count = EXCLUDED.trans_count,
      net_sales   = EXCLUDED.net_sales,
      gross_sales = EXCLUDED.gross_sales,
      tax         = EXCLUDED.tax,
      scraped_at  = EXCLUDED.scraped_at,
      no_data     = EXCLUDED.no_data,
      source      = EXCLUDED.source,
      updated_at  = now()
    WHERE plum_daily_store_sales.no_data = true
       OR EXCLUDED.no_data = false
  `;

  const result = await pool.query(sql, values);
  return result.rowCount ?? 0;
}

/**
 * Row shape returned by getPlumDailySalesForDates.
 */
export type DbPlumDailySalesRow = {
  store_id: number;
  store_key: string;
  business_date: string;
  net_sales: string;
  gross_sales: string;
  tax: string;
  trans_count: number;
  no_data: boolean;
  source: "plum_pos" | "altametrics";
  scraped_at: Date;
};

/**
 * Fetch plum_daily_store_sales rows for a brand, date range, and optional
 * set of store_key numeric IDs (e.g. [536, 3959, …]).
 *
 * Returns joined store_key so callers can map by numeric store id.
 */
export async function getPlumDailySalesForDates(
  brandKey: string,
  startDate: string,
  endDate: string,
  storeIdNums?: number[],
): Promise<DbPlumDailySalesRow[]> {
  const params: unknown[] = [brandKey, startDate, endDate];
  let storeFilter = "";

  if (storeIdNums && storeIdNums.length > 0) {
    // storeIdNums are the numeric store_key values (e.g. 536).
    // We need to match against stores.store_key (text) with leading-zero stripping.
    params.push(storeIdNums.map(String));
    storeFilter = `
      AND (
        s.store_key = ANY($4)
        OR COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') = ANY($4)
      )
    `;
  }

  const sql = `
    SELECT
      p.store_id,
      s.store_key,
      p.business_date::text AS business_date,
      p.net_sales::text     AS net_sales,
      p.gross_sales::text   AS gross_sales,
      p.tax::text           AS tax,
      p.trans_count,
      p.no_data,
      p.source,
      p.scraped_at
    FROM plum_daily_store_sales p
    JOIN stores s ON s.id = p.store_id
    WHERE p.brand_key = $1
      AND p.business_date >= $2::date
      AND p.business_date <= $3::date
      ${storeFilter}
    ORDER BY p.business_date, s.store_key
  `;

  const { rows } = await pool.query<DbPlumDailySalesRow>(sql, params);
  return rows;
}
