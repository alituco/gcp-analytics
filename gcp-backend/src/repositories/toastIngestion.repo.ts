import { pool } from "../config/db";

export type PosSourceSystem = "plum_pos" | "toast_pos";

export type DbPosStoreSourceRouting = {
  store_id: number;
  store_key: string;
  store_name: string;
  source_system: PosSourceSystem;
  effective_start_date: string | null;
  effective_end_date: string | null;
  source_enabled: boolean;
  toast_enabled: boolean;
  restaurant_guid: string | null;
  management_set_guid: string | null;
  restaurant_set_guid: string | null;
  report_group_id: string | null;
  report_location_token: string | null;
  timezone: string | null;
  latest_successful_fetch_at: Date | null;
  latest_business_date: string | null;
  latest_complete_for_daily_sales: boolean | null;
  latest_missing_metrics: string[] | null;
};

export type DbToastStoreRoute = {
  store_id: number;
  store_key: string;
  store_name: string;
  source_system: PosSourceSystem;
  restaurant_guid: string | null;
  management_set_guid: string | null;
  restaurant_set_guid: string | null;
  report_group_id: string | null;
  report_location_token: string | null;
  timezone: string | null;
  toast_enabled: boolean;
};

export type ToastDailyMetricsInput = {
  brandKey: string;
  storeId: number;
  businessDate: string;
  transCount: number | null;
  netSales: string | null;
  grossSales: string | null;
  tax: string | null;
  discountAmount: string | null;
  guestCount: number | null;
  itemCount: string | null;
  refundAmount: string | null;
  tipAmount: string | null;
  noData: boolean;
  completeForDailySales: boolean;
  missingMetrics: string[];
  responseId: number | null;
  scrapedAt: Date;
};

export type ToastHourlyMetricsInput = {
  brandKey: string;
  storeId: number;
  businessDate: string;
  hourIndex: number;
  transCount: number | null;
  netSales: string | null;
  grossSales: string | null;
  tax: string | null;
  guestCount: number | null;
  responseId: number | null;
  scrapedAt: Date;
};

export type ToastBreakdownMetricsInput = {
  brandKey: string;
  storeId: number;
  businessDate: string;
  sectionKey: string;
  rowIndex: number;
  dimensionKey: string;
  dimensionName: string | null;
  orderCount: number | null;
  paymentCount: number | null;
  guestCount: number | null;
  itemCount: string | null;
  grossSales: string | null;
  netSales: string | null;
  taxAmount: string | null;
  discountAmount: string | null;
  refundAmount: string | null;
  tipAmount: string | null;
  totalAmount: string | null;
  rawMetrics: Record<string, unknown>;
  responseId: number | null;
  scrapedAt: Date;
};

export type PosIngestionRunStepInput = {
  runId: number;
  businessDate: string;
  sourceSystem: "plum_pos" | "altametrics" | "toast_pos";
  metricType: "sales" | "labor";
  status: "pending" | "running" | "succeeded" | "skipped" | "failed";
  rowsAttempted?: number;
  rowsUpserted?: number;
  rowsFailed?: number;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  errorText?: string | null;
  metadata?: Record<string, unknown>;
};

export type DbPosIngestionRunStep = {
  id: number;
  run_id: number;
  business_date: string;
  source_system: "plum_pos" | "altametrics" | "toast_pos";
  metric_type: "sales" | "labor";
  status: "pending" | "running" | "succeeded" | "skipped" | "failed";
  rows_attempted: number;
  rows_upserted: number;
  rows_failed: number;
  started_at: Date | null;
  finished_at: Date | null;
  error_text: string | null;
  metadata: Record<string, unknown>;
};

export async function listPosStoreSourceRouting(
  brandKey: string,
): Promise<DbPosStoreSourceRouting[]> {
  const { rows } = await pool.query<DbPosStoreSourceRouting>(
    `
      SELECT
        stores.id AS store_id,
        stores.store_key,
        stores.display_name AS store_name,
        COALESCE(period.source_system, 'plum_pos') AS source_system,
        period.effective_start_date::text AS effective_start_date,
        period.effective_end_date::text AS effective_end_date,
        COALESCE(period.enabled, true) AS source_enabled,
        COALESCE(toast_config.enabled, false) AS toast_enabled,
        toast_config.restaurant_guid::text AS restaurant_guid,
        toast_config.management_set_guid::text AS management_set_guid,
        toast_config.restaurant_set_guid::text AS restaurant_set_guid,
        toast_config.report_group_id,
        toast_config.report_location_token,
        toast_config.timezone,
        latest_toast.scraped_at AS latest_successful_fetch_at,
        latest_toast.business_date::text AS latest_business_date,
        latest_toast.complete_for_daily_sales AS latest_complete_for_daily_sales,
        latest_toast.missing_metrics AS latest_missing_metrics
      FROM public.stores stores
      LEFT JOIN LATERAL (
        SELECT source_period.*
        FROM public.pos_store_source_periods source_period
        WHERE source_period.brand_key = stores.brand_key
          AND source_period.store_id = stores.id
          AND source_period.enabled = true
        ORDER BY source_period.effective_start_date DESC
        LIMIT 1
      ) period ON true
      LEFT JOIN public.toast_store_configs toast_config
        ON toast_config.brand_key = stores.brand_key
       AND toast_config.store_id = stores.id
      LEFT JOIN LATERAL (
        SELECT
          metrics.business_date,
          metrics.scraped_at,
          metrics.complete_for_daily_sales,
          metrics.missing_metrics
        FROM public.toast_daily_store_metrics metrics
        WHERE metrics.brand_key = stores.brand_key
          AND metrics.store_id = stores.id
        ORDER BY metrics.business_date DESC, metrics.scraped_at DESC
        LIMIT 1
      ) latest_toast ON true
      WHERE stores.brand_key = $1
      ORDER BY
        CASE WHEN period.source_system = 'toast_pos' THEN 0 ELSE 1 END,
        NULLIF(regexp_replace(stores.store_key, '[^0-9]', '', 'g'), '')::bigint NULLS LAST,
        stores.store_key
    `,
    [brandKey],
  );
  return rows;
}

export async function resolvePosStoreRoutesForDate(input: {
  brandKey: string;
  storeKeyNumbers: number[];
  businessDate: string;
}): Promise<DbToastStoreRoute[]> {
  if (input.storeKeyNumbers.length === 0) return [];

  const { rows } = await pool.query<DbToastStoreRoute>(
    `
      SELECT
        stores.id AS store_id,
        stores.store_key,
        stores.display_name AS store_name,
        COALESCE(period.source_system, 'plum_pos') AS source_system,
        toast_config.restaurant_guid::text AS restaurant_guid,
        toast_config.management_set_guid::text AS management_set_guid,
        toast_config.restaurant_set_guid::text AS restaurant_set_guid,
        toast_config.report_group_id,
        toast_config.report_location_token,
        toast_config.timezone,
        COALESCE(toast_config.enabled, false) AS toast_enabled
      FROM public.stores stores
      LEFT JOIN LATERAL (
        SELECT source_period.source_system
        FROM public.pos_store_source_periods source_period
        WHERE source_period.brand_key = stores.brand_key
          AND source_period.store_id = stores.id
          AND source_period.enabled = true
          AND source_period.effective_start_date <= $3::date
          AND (
            source_period.effective_end_date IS NULL
            OR source_period.effective_end_date >= $3::date
          )
        ORDER BY source_period.effective_start_date DESC
        LIMIT 1
      ) period ON true
      LEFT JOIN public.toast_store_configs toast_config
        ON toast_config.brand_key = stores.brand_key
       AND toast_config.store_id = stores.id
      WHERE stores.brand_key = $1
        AND stores.store_key ~ '^[0-9]+$'
        AND stores.store_key::bigint = ANY($2::bigint[])
      ORDER BY stores.store_key::bigint
    `,
    [input.brandKey, input.storeKeyNumbers, input.businessDate],
  );
  return rows;
}

export async function insertToastIngestionResponse(input: {
  runId: number | null;
  brandKey: string;
  storeId: number;
  businessDate: string;
  operationName: string;
  requestVariables: Record<string, unknown>;
  httpStatus: number | null;
  responseBody: unknown;
  responseSha256: string | null;
  parseStatus: "parsed" | "incomplete" | "failed";
  errorText: string | null;
  fetchedAt: Date;
}): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `
      INSERT INTO public.toast_ingestion_responses (
        run_id,
        brand_key,
        store_id,
        business_date,
        operation_name,
        request_variables,
        http_status,
        response_body,
        response_sha256,
        parse_status,
        error_text,
        fetched_at
      )
      VALUES (
        $1, $2, $3, $4::date, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12
      )
      RETURNING id
    `,
    [
      input.runId,
      input.brandKey,
      input.storeId,
      input.businessDate,
      input.operationName,
      JSON.stringify(input.requestVariables),
      input.httpStatus,
      input.responseBody == null ? null : JSON.stringify(input.responseBody),
      input.responseSha256,
      input.parseStatus,
      input.errorText,
      input.fetchedAt,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("failed to insert Toast ingestion response");
  return row.id;
}

export async function upsertToastDailyStoreMetrics(
  input: ToastDailyMetricsInput,
): Promise<void> {
  await pool.query(
    `
      INSERT INTO public.toast_daily_store_metrics (
        brand_key,
        store_id,
        business_date,
        trans_count,
        net_sales,
        gross_sales,
        tax,
        discount_amount,
        guest_count,
        item_count,
        refund_amount,
        tip_amount,
        no_data,
        complete_for_daily_sales,
        missing_metrics,
        response_id,
        scraped_at
      )
      VALUES (
        $1, $2, $3::date, $4, $5::numeric, $6::numeric, $7::numeric,
        $8::numeric, $9, $10::numeric, $11::numeric, $12::numeric,
        $13, $14, $15::text[], $16, $17
      )
      ON CONFLICT (brand_key, store_id, business_date)
      DO UPDATE SET
        trans_count = EXCLUDED.trans_count,
        net_sales = EXCLUDED.net_sales,
        gross_sales = EXCLUDED.gross_sales,
        tax = EXCLUDED.tax,
        discount_amount = EXCLUDED.discount_amount,
        guest_count = EXCLUDED.guest_count,
        item_count = EXCLUDED.item_count,
        refund_amount = EXCLUDED.refund_amount,
        tip_amount = EXCLUDED.tip_amount,
        no_data = EXCLUDED.no_data,
        complete_for_daily_sales = EXCLUDED.complete_for_daily_sales,
        missing_metrics = EXCLUDED.missing_metrics,
        response_id = EXCLUDED.response_id,
        scraped_at = EXCLUDED.scraped_at,
        updated_at = now()
    `,
    [
      input.brandKey,
      input.storeId,
      input.businessDate,
      input.transCount,
      input.netSales,
      input.grossSales,
      input.tax,
      input.discountAmount,
      input.guestCount,
      input.itemCount,
      input.refundAmount,
      input.tipAmount,
      input.noData,
      input.completeForDailySales,
      input.missingMetrics,
      input.responseId,
      input.scrapedAt,
    ],
  );
}

export async function replaceToastHourlyStoreMetrics(input: {
  brandKey: string;
  storeId: number;
  businessDate: string;
  rows: ToastHourlyMetricsInput[];
}): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `
        DELETE FROM public.toast_hourly_store_metrics
        WHERE brand_key = $1
          AND store_id = $2
          AND business_date = $3::date
      `,
      [input.brandKey, input.storeId, input.businessDate],
    );

    for (const row of input.rows) {
      await client.query(
        `
          INSERT INTO public.toast_hourly_store_metrics (
            brand_key,
            store_id,
            business_date,
            hour_index,
            trans_count,
            net_sales,
            gross_sales,
            tax,
            guest_count,
            response_id,
            scraped_at
          )
          VALUES (
            $1, $2, $3::date, $4, $5, $6::numeric, $7::numeric,
            $8::numeric, $9, $10, $11
          )
        `,
        [
          row.brandKey,
          row.storeId,
          row.businessDate,
          row.hourIndex,
          row.transCount,
          row.netSales,
          row.grossSales,
          row.tax,
          row.guestCount,
          row.responseId,
          row.scrapedAt,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function replaceToastDailyStoreBreakdownMetrics(input: {
  brandKey: string;
  storeId: number;
  businessDate: string;
  rows: ToastBreakdownMetricsInput[];
}): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `
        DELETE FROM public.toast_daily_store_breakdown_metrics
        WHERE brand_key = $1
          AND store_id = $2
          AND business_date = $3::date
      `,
      [input.brandKey, input.storeId, input.businessDate],
    );

    for (const row of input.rows) {
      await client.query(
        `
          INSERT INTO public.toast_daily_store_breakdown_metrics (
            brand_key,
            store_id,
            business_date,
            section_key,
            row_index,
            dimension_key,
            dimension_name,
            order_count,
            payment_count,
            guest_count,
            item_count,
            gross_sales,
            net_sales,
            tax_amount,
            discount_amount,
            refund_amount,
            tip_amount,
            total_amount,
            raw_metrics,
            response_id,
            scraped_at
          )
          VALUES (
            $1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10,
            $11::numeric, $12::numeric, $13::numeric, $14::numeric,
            $15::numeric, $16::numeric, $17::numeric, $18::numeric,
            $19::jsonb, $20, $21
          )
        `,
        [
          row.brandKey,
          row.storeId,
          row.businessDate,
          row.sectionKey,
          row.rowIndex,
          row.dimensionKey,
          row.dimensionName,
          row.orderCount,
          row.paymentCount,
          row.guestCount,
          row.itemCount,
          row.grossSales,
          row.netSales,
          row.taxAmount,
          row.discountAmount,
          row.refundAmount,
          row.tipAmount,
          row.totalAmount,
          JSON.stringify(row.rawMetrics),
          row.responseId,
          row.scrapedAt,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function upsertPosIngestionRunStep(
  input: PosIngestionRunStepInput,
): Promise<void> {
  await pool.query(
    `
      INSERT INTO public.pos_ingestion_run_steps (
        run_id,
        business_date,
        source_system,
        metric_type,
        status,
        rows_attempted,
        rows_upserted,
        rows_failed,
        started_at,
        finished_at,
        error_text,
        metadata,
        updated_at
      )
      VALUES (
        $1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11,
        $12::jsonb, now()
      )
      ON CONFLICT (run_id, business_date, source_system, metric_type)
      DO UPDATE SET
        status = EXCLUDED.status,
        rows_attempted = EXCLUDED.rows_attempted,
        rows_upserted = EXCLUDED.rows_upserted,
        rows_failed = EXCLUDED.rows_failed,
        started_at = COALESCE(EXCLUDED.started_at, public.pos_ingestion_run_steps.started_at),
        finished_at = EXCLUDED.finished_at,
        error_text = EXCLUDED.error_text,
        metadata = EXCLUDED.metadata,
        updated_at = now()
    `,
    [
      input.runId,
      input.businessDate,
      input.sourceSystem,
      input.metricType,
      input.status,
      input.rowsAttempted ?? 0,
      input.rowsUpserted ?? 0,
      input.rowsFailed ?? 0,
      input.startedAt ?? null,
      input.finishedAt ?? null,
      input.errorText ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
}

export async function listPosIngestionRunSteps(
  runIds: number[],
): Promise<DbPosIngestionRunStep[]> {
  const ids = [...new Set(runIds)]
    .filter((id) => Number.isFinite(id) && id > 0)
    .map((id) => Math.trunc(id));
  if (ids.length === 0) return [];
  const { rows } = await pool.query<DbPosIngestionRunStep>(
    `
      SELECT
        id,
        run_id,
        business_date::text AS business_date,
        source_system,
        metric_type,
        status,
        rows_attempted,
        rows_upserted,
        rows_failed,
        started_at,
        finished_at,
        error_text,
        metadata
      FROM public.pos_ingestion_run_steps
      WHERE run_id = ANY($1::bigint[])
      ORDER BY run_id DESC, business_date DESC, source_system, metric_type
    `,
    [ids],
  );
  return rows;
}

export async function failRunningPosIngestionRunSteps(input: {
  runId: number;
  errorText: string;
}): Promise<void> {
  await pool.query(
    `
      UPDATE public.pos_ingestion_run_steps
      SET status = 'failed',
          rows_failed = GREATEST(rows_failed, 1),
          finished_at = now(),
          error_text = COALESCE(error_text, $2),
          updated_at = now()
      WHERE run_id = $1
        AND status = 'running'
    `,
    [input.runId, input.errorText.slice(0, 2_000)],
  );
}
