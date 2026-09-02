import type { PoolClient } from "pg";

import { pool } from "../config/db";
import type {
  InvoiceHeaderEvidence,
  LaborDailyEvidence,
  MetricAvailability,
  MetricAvailabilityState,
  MetricIngestionOutcome,
  MetricQualityPolicy,
  MetricType,
} from "../services/dataQuality/metricReliability.types";

export type MetricCoverageStoreRecord = {
  storeId: number;
  storeKey: string;
  storeIdNum: number | null;
  storeName: string;
  metricType: MetricType;
  availability: MetricAvailability;
};

export type MetricObservationRecord = {
  storeId: number;
  metricType: MetricType;
  outcome: MetricIngestionOutcome;
  attemptedAt: string;
  completedAt: string | null;
};

type DbMetricCoverageStoreRow = {
  store_id: string | number;
  store_key: string;
  store_id_num: number | null;
  store_name: string;
  metric_type: MetricType;
  availability_state: MetricAvailabilityState;
  source_system: string | null;
  effective_start_date: string;
  effective_end_date: string | null;
  reason_code: string | null;
  reason: string | null;
};

type DbMetricQualityPolicyRow = {
  brand_key: string;
  metric_type: MetricType;
  policy_version: string;
  effective_start_date: string;
  effective_end_date: string | null;
  complete_coverage_ratio: string;
  partial_coverage_ratio: string;
  freshness_lag_days: number;
  max_contiguous_gap_days: number;
  minimum_peer_stores: number;
  minimum_quartile_stores: number;
  invoice_activity_window_days: number | null;
  finalization_lag_days: number;
};

type DbLaborDailyEvidenceRow = {
  store_id: string | number;
  business_date: string;
  labor_hours: string | null;
  labor_cost: string | null;
  no_data: boolean | null;
  source_system: string | null;
  has_labor_row: boolean;
  verified_zero: boolean;
};

type DbInvoiceHeaderEvidenceRow = {
  store_id: string | number;
  invoice_pk: string;
  business_date: string;
  source_system: string;
};

type DbMetricObservationRow = {
  store_id: string | number;
  metric_type: MetricType;
  outcome: MetricIngestionOutcome;
  attempted_at: Date | string;
  completed_at: Date | string | null;
};

function numericStoreFilter(storeIdNums: number[] | undefined): number[] {
  return (storeIdNums ?? [])
    .filter((value) => Number.isInteger(value) && value >= 0)
    .map((value) => Math.trunc(value));
}

function dateString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function listMetricCoverageStores(input: {
  brandKey: string;
  effectiveDate: string;
  storeIdNums?: number[];
}): Promise<MetricCoverageStoreRecord[]> {
  const storeIds = numericStoreFilter(input.storeIdNums);
  const { rows } = await pool.query<DbMetricCoverageStoreRow>(
    `
      WITH metric_types(metric_type) AS (
        VALUES ('labor'::text), ('invoice_purchases'::text)
      ),
      store_population AS (
        SELECT store.*
        FROM public.stores store
        WHERE store.brand_key = $1
          AND (
            (
              cardinality($3::integer[]) = 0
              AND store.is_active = true
            )
            OR (
              cardinality($3::integer[]) > 0
              AND store.store_key ~ '^[0-9]+$'
              AND COALESCE(NULLIF(ltrim(store.store_key, '0'), ''), '0')::integer =
                  ANY($3::integer[])
            )
          )
      )
      SELECT
        store.id AS store_id,
        store.store_key,
        CASE
          WHEN store.store_key ~ '^[0-9]+$'
            THEN COALESCE(NULLIF(ltrim(store.store_key, '0'), ''), '0')::integer
          ELSE NULL
        END AS store_id_num,
        COALESCE(NULLIF(store.display_name, ''), store.store_key) AS store_name,
        metric.metric_type,
        COALESCE(period.availability_state, 'unverified') AS availability_state,
        period.source_system,
        COALESCE(period.effective_start_date, $2::date)::text AS effective_start_date,
        period.effective_end_date::text AS effective_end_date,
        COALESCE(period.reason_code, 'metric_source_configuration_missing') AS reason_code,
        COALESCE(
          period.reason,
          'No effective metric source configuration exists for this store and date.'
        ) AS reason
      FROM store_population store
      CROSS JOIN metric_types metric
      LEFT JOIN public.store_metric_source_periods period
        ON period.brand_key = store.brand_key
       AND period.store_id = store.id
       AND period.metric_type = metric.metric_type
       AND period.enabled = true
       AND period.effective_start_date <= $2::date
       AND (
         period.effective_end_date IS NULL
         OR period.effective_end_date >= $2::date
       )
      ORDER BY
        CASE WHEN store.store_key ~ '^[0-9]+$'
          THEN COALESCE(NULLIF(ltrim(store.store_key, '0'), ''), '0')::bigint
          ELSE NULL
        END,
        store.store_key,
        metric.metric_type
    `,
    [input.brandKey, input.effectiveDate, storeIds],
  );

  return rows.map((row) => ({
    storeId: Number(row.store_id),
    storeKey: row.store_key,
    storeIdNum: row.store_id_num,
    storeName: row.store_name,
    metricType: row.metric_type,
    availability: {
      state: row.availability_state,
      sourceSystem: row.source_system,
      effectiveStartDate: row.effective_start_date,
      effectiveEndDate: row.effective_end_date,
      reasonCode: row.reason_code,
      reason: row.reason,
    },
  }));
}

export async function listMetricQualityPolicies(input: {
  brandKey: string;
  effectiveDate: string;
}): Promise<MetricQualityPolicy[]> {
  const { rows } = await pool.query<DbMetricQualityPolicyRow>(
    `
      SELECT
        policy.brand_key,
        policy.metric_type,
        policy.policy_version,
        policy.effective_start_date::text AS effective_start_date,
        policy.effective_end_date::text AS effective_end_date,
        policy.complete_coverage_ratio::text AS complete_coverage_ratio,
        policy.partial_coverage_ratio::text AS partial_coverage_ratio,
        policy.freshness_lag_days,
        policy.max_contiguous_gap_days,
        policy.minimum_peer_stores,
        policy.minimum_quartile_stores,
        policy.invoice_activity_window_days,
        policy.finalization_lag_days
      FROM public.metric_quality_policies policy
      WHERE policy.brand_key = $1
        AND policy.enabled = true
        AND policy.effective_start_date <= $2::date
        AND (
          policy.effective_end_date IS NULL
          OR policy.effective_end_date >= $2::date
        )
      ORDER BY policy.metric_type
    `,
    [input.brandKey, input.effectiveDate],
  );

  return rows.map((row) => ({
    brandKey: row.brand_key,
    metricType: row.metric_type,
    policyVersion: row.policy_version,
    effectiveStartDate: row.effective_start_date,
    effectiveEndDate: row.effective_end_date,
    completeCoverageRatio: Number(row.complete_coverage_ratio),
    partialCoverageRatio: Number(row.partial_coverage_ratio),
    freshnessLagDays: row.freshness_lag_days,
    maxContiguousGapDays: row.max_contiguous_gap_days,
    minimumPeerStores: row.minimum_peer_stores,
    minimumQuartileStores: row.minimum_quartile_stores,
    invoiceActivityWindowDays: row.invoice_activity_window_days,
    finalizationLagDays: row.finalization_lag_days,
  }));
}

/**
 * Returns one row for each operating day inside an expected labor source period.
 * Until an authoritative operating calendar exists, an operating day is a day
 * with POS activity or positive labor. A present zero labor row on a sales day
 * remains in the result so the evaluator can classify it as suspect_zero.
 */
export async function listLaborDailyEvidence(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
}): Promise<Map<number, LaborDailyEvidence[]>> {
  const { rows } = await pool.query<DbLaborDailyEvidenceRow>(
    `
      WITH expected_dates AS (
        SELECT
          period.store_id,
          period.source_system,
          day::date AS business_date
        FROM public.store_metric_source_periods period
        CROSS JOIN LATERAL generate_series(
          GREATEST(period.effective_start_date, $2::date),
          LEAST(
            COALESCE(period.effective_end_date, $3::date),
            $3::date
          ),
          interval '1 day'
        ) day
        WHERE period.brand_key = $1
          AND period.metric_type = 'labor'
          AND period.availability_state = 'expected'
          AND period.enabled = true
          AND period.store_id = ANY($4::bigint[])
          AND period.effective_start_date <= $3::date
          AND (
            period.effective_end_date IS NULL
            OR period.effective_end_date >= $2::date
          )
      ),
      operating_sales AS (
        -- Rusty retains its canonical cross-POS operating evidence. Dunn uses
        -- the same curated serving fact as its finalized reports so audited
        -- overrides and check fallbacks define operating days consistently.
        SELECT
          sales.store_id,
          sales.business_date,
          sales.trans_count,
          sales.net_sales,
          sales.gross_sales
        FROM public.pos_daily_store_sales_canonical sales
        WHERE $1 <> 'dunn_brothers'
          AND sales.brand_key = $1
          AND sales.business_date BETWEEN $2::date AND $3::date
          AND sales.store_id = ANY($4::bigint[])
          AND sales.no_data = false

        UNION ALL

        SELECT
          sales.store_id,
          sales.business_date,
          sales.trans_count,
          sales.net_sales,
          sales.gross_sales
        FROM public.dunn_daily_store_sales sales
        WHERE $1 = 'dunn_brothers'
          AND sales.brand_key = 'dunn_brothers'
          AND sales.business_date BETWEEN $2::date AND $3::date
          AND sales.store_id = ANY($4::bigint[])
      )
      SELECT
        expected.store_id,
        expected.business_date::text AS business_date,
        labor.labor_hours::text AS labor_hours,
        labor.labor_cost::text AS labor_cost,
        labor.no_data,
        labor.source AS source_system,
        (labor.store_id IS NOT NULL) AS has_labor_row,
        EXISTS (
          SELECT 1
          FROM public.metric_quality_attestations attestation
          WHERE attestation.brand_key = $1
            AND attestation.store_id = expected.store_id
            AND attestation.metric_type = 'labor'
            AND attestation.attestation_type = 'verified_zero'
            AND attestation.status = 'active'
            AND attestation.expires_at > now()
            AND expected.business_date BETWEEN
                attestation.start_date AND attestation.end_date
        ) AS verified_zero
      FROM expected_dates expected
      LEFT JOIN operating_sales sales
        ON sales.store_id = expected.store_id
       AND sales.business_date = expected.business_date
      LEFT JOIN public.plum_daily_store_labor labor
        ON labor.brand_key = $1
       AND labor.store_id = expected.store_id
       AND labor.business_date = expected.business_date
      WHERE
        COALESCE(sales.trans_count, 0) > 0
        OR COALESCE(sales.net_sales, 0) <> 0
        OR COALESCE(sales.gross_sales, 0) <> 0
        OR (
          labor.no_data = false
          AND (
            COALESCE(labor.labor_hours, 0) > 0
            OR COALESCE(labor.labor_cost, 0) > 0
          )
        )
      ORDER BY expected.store_id, expected.business_date
    `,
    [input.brandKey, input.startDate, input.endDate, input.storeIds],
  );

  const grouped = new Map<number, LaborDailyEvidence[]>();
  for (const row of rows) {
    const storeId = Number(row.store_id);
    const entries = grouped.get(storeId) ?? [];
    entries.push({
      businessDate: row.business_date,
      laborHours: row.labor_hours === null ? null : Number(row.labor_hours),
      laborCost: row.labor_cost === null ? null : Number(row.labor_cost),
      noData: row.no_data ?? false,
      sourceSystem: row.source_system,
      hasLaborRow: row.has_labor_row,
      verifiedZero: row.verified_zero,
    });
    grouped.set(storeId, entries);
  }
  return grouped;
}

/**
 * Fetches distinct active, non-no_data invoice headers. startDate must already
 * include the lookback required by the policy (13 days for a 14-day window).
 */
export async function listInvoiceHeaderEvidence(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
}): Promise<Map<number, InvoiceHeaderEvidence[]>> {
  const { rows } = await pool.query<DbInvoiceHeaderEvidenceRow>(
    `
      SELECT DISTINCT
        invoice.store_id,
        invoice.invoice_pk::text AS invoice_pk,
        invoice.business_date::text AS business_date,
        invoice.source AS source_system
      FROM public.plum_daily_store_invoices invoice
      WHERE invoice.brand_key = $1
        AND invoice.business_date BETWEEN $2::date AND $3::date
        AND invoice.store_id = ANY($4::bigint[])
        AND invoice.no_data = false
        AND invoice.source_active = true
      ORDER BY
        invoice.store_id,
        invoice.business_date::text,
        invoice.invoice_pk::text
    `,
    [input.brandKey, input.startDate, input.endDate, input.storeIds],
  );

  const grouped = new Map<number, InvoiceHeaderEvidence[]>();
  for (const row of rows) {
    const storeId = Number(row.store_id);
    const entries = grouped.get(storeId) ?? [];
    entries.push({
      invoicePk: row.invoice_pk,
      businessDate: row.business_date,
      sourceSystem: row.source_system,
    });
    grouped.set(storeId, entries);
  }
  return grouped;
}

export async function listMetricIngestionObservations(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
}): Promise<Map<number, MetricObservationRecord[]>> {
  const { rows } = await pool.query<DbMetricObservationRow>(
    `
      SELECT
        observation.store_id,
        observation.metric_type,
        observation.outcome,
        observation.attempted_at,
        observation.completed_at
      FROM public.metric_ingestion_store_observations observation
      WHERE observation.brand_key = $1
        AND observation.store_id = ANY($4::bigint[])
        AND observation.requested_start_date <= $3::date
        AND observation.requested_end_date >= $2::date
      ORDER BY observation.store_id, observation.attempted_at DESC
    `,
    [input.brandKey, input.startDate, input.endDate, input.storeIds],
  );

  const grouped = new Map<number, MetricObservationRecord[]>();
  for (const row of rows) {
    const storeId = Number(row.store_id);
    const entries = grouped.get(storeId) ?? [];
    entries.push({
      storeId,
      metricType: row.metric_type,
      outcome: row.outcome,
      attemptedAt: dateString(row.attempted_at),
      completedAt:
        row.completed_at === null ? null : dateString(row.completed_at),
    });
    grouped.set(storeId, entries);
  }
  return grouped;
}

export async function upsertMetricIngestionObservation(input: {
  observationKey: string;
  brandKey: string;
  storeId: number;
  metricType: MetricType;
  sourceSystem: string;
  requestedStartDate: string;
  requestedEndDate: string;
  outcome: MetricIngestionOutcome;
  recordsReceived: number;
  recordsUpserted: number;
  httpStatus?: number | null;
  sourceRunType?: string | null;
  sourceRunId?: number | null;
  errorCode?: string | null;
  errorDetail?: string | null;
  attemptedAt: Date;
  completedAt?: Date | null;
  metadata?: Record<string, unknown>;
  /** Use the caller's transaction when the observation accompanies fact writes. */
  client?: PoolClient;
}): Promise<void> {
  const queryable = input.client ?? pool;
  await queryable.query(
    `
      INSERT INTO public.metric_ingestion_store_observations (
        observation_key,
        brand_key,
        store_id,
        metric_type,
        source_system,
        requested_start_date,
        requested_end_date,
        outcome,
        records_received,
        records_upserted,
        http_status,
        source_run_type,
        source_run_id,
        error_code,
        error_detail,
        attempted_at,
        completed_at,
        metadata
      )
      VALUES (
        $1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18::jsonb
      )
      ON CONFLICT (observation_key)
      DO UPDATE SET
        outcome = EXCLUDED.outcome,
        records_received = EXCLUDED.records_received,
        records_upserted = EXCLUDED.records_upserted,
        http_status = EXCLUDED.http_status,
        source_run_type = EXCLUDED.source_run_type,
        source_run_id = EXCLUDED.source_run_id,
        error_code = EXCLUDED.error_code,
        error_detail = EXCLUDED.error_detail,
        attempted_at = EXCLUDED.attempted_at,
        completed_at = EXCLUDED.completed_at,
        metadata = EXCLUDED.metadata,
        updated_at = now()
    `,
    [
      input.observationKey,
      input.brandKey,
      input.storeId,
      input.metricType,
      input.sourceSystem,
      input.requestedStartDate,
      input.requestedEndDate,
      input.outcome,
      input.recordsReceived,
      input.recordsUpserted,
      input.httpStatus ?? null,
      input.sourceRunType ?? null,
      input.sourceRunId ?? null,
      input.errorCode ?? null,
      input.errorDetail ?? null,
      input.attemptedAt,
      input.completedAt ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
}
