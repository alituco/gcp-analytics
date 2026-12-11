import {
  postgresAccessPredicate,
  queryWithAccessScope,
} from "../services/accessV2/sqlScope";
import { createHash } from "node:crypto";
import { pool } from "../config/db";

export type DbPlumIngestionConfig = {
  id: number;
  brand_key: string;
  enabled: boolean;
  schedule_time_local: string;
  schedule_timezone: string;
  dry_run_enabled: boolean;
  dry_run_times_local: string[];
  primary_ingestion_time_local: string;
  refresh_ingestion_time_local: string;
  alert_recipients: string[];
  updated_at: Date;
};

export type DbPlumIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "partial"
  | "failed";

export type DbPosDailySalesSource = "plum_pos" | "altametrics" | "toast_pos";

export type DbPlumIngestionRunSource = DbPosDailySalesSource | "mixed";

export type DbPlumIngestionRunFailedRow = {
  storeKey: string;
  reason: string;
};

export type DbPlumIngestionRunUpsertedRow = {
  storeId: number;
  storeKey: string;
  businessDate: string;
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  noData: boolean;
  source: DbPosDailySalesSource;
};

export type DbPlumIngestionSalesAnomaly = {
  id: number;
  brand_key: string;
  run_id: number | null;
  store_id: number;
  store_key: string;
  store_name: string;
  business_date: string;
  anomaly_type: "closed_store_sales";
  source: DbPosDailySalesSource;
  trans_count: number;
  net_sales: string;
  gross_sales: string;
  tax: string;
  no_data: boolean;
  message: string;
  status: "open" | "reviewed" | "resolved" | "ignored";
  detected_at: Date;
  updated_at: Date;
  resolved_at: Date | null;
};

export type DbPlumIngestionRun = {
  id: number;
  trigger_type: "manual" | "scheduled" | "dry_run";
  target_busi_date: string;
  status: DbPlumIngestionRunStatus;
  source_used: DbPlumIngestionRunSource;
  rows_attempted: number;
  rows_upserted: number;
  rows_failed: number;
  failed_rows: DbPlumIngestionRunFailedRow[];
  upserted_rows: DbPlumIngestionRunUpsertedRow[];
  error_text: string | null;
  requested_by_email: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

export type DbPlumLaborIngestionSummary = {
  business_date: string;
  daily_rows: number;
  stores_with_data: number;
  stores_no_data: number;
  hourly_rows: number;
  hourly_stores: number;
  labor_hours: string;
  labor_cost: string;
  no_data_stores: string[];
  last_scraped_at: Date | null;
};

export type DbPlumIngestionStoreConfig = {
  store_id: number;
  store_key: string;
  store_name: string;
};

export type DbPlumInvoiceIngestionRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed";

export type DbPlumInvoiceIngestionRunTrigger =
  | "manual"
  | "scheduled"
  | "backfill";

export type DbPlumInvoiceIngestionRunFailedRow = {
  ssPK: number | null;
  storeKey: string;
  reason: string;
  statusCode: number | null;
  hostUsed: string | null;
  detail: string | null;
};

export type DbPlumInvoiceIngestionRunUpsertedRow = {
  ssPK: number;
  storeKey: string;
  invoices: number;
  items: number;
  suppliers: number;
  hostUsed: string | null;
};

export type DbPlumInvoiceIngestionRun = {
  id: number;
  trigger_type: DbPlumInvoiceIngestionRunTrigger;
  target_start_date: string;
  target_end_date: string;
  status: DbPlumInvoiceIngestionRunStatus;
  source_used: "plum_pos" | "altametrics";
  rows_attempted: number;
  rows_upserted: number;
  rows_failed: number;
  failed_rows: DbPlumInvoiceIngestionRunFailedRow[];
  upserted_rows: DbPlumInvoiceIngestionRunUpsertedRow[];
  error_text: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

type DbPlumIngestionRunQueryRow = Omit<
  DbPlumIngestionRun,
  "source_used" | "failed_rows" | "upserted_rows"
> & {
  source_used: string | null;
  failed_rows: unknown;
  upserted_rows: unknown;
};

type DbPlumInvoiceIngestionRunQueryRow = Omit<
  DbPlumInvoiceIngestionRun,
  "trigger_type" | "status" | "source_used" | "failed_rows" | "upserted_rows"
> & {
  trigger_type: string | null;
  status: string | null;
  source_used: string | null;
  failed_rows: unknown;
  upserted_rows: unknown;
};

type PlumIngestionRunsColumnPresence = {
  sourceUsed: boolean;
  failedRows: boolean;
  upsertedRows: boolean;
};

let plumIngestionRunsColumnPresence: PlumIngestionRunsColumnPresence | null =
  null;
let plumIngestionRunsColumnPresenceLoadedAt = 0;
let plumInvoiceIngestionRunsTableExists: boolean | null = null;
let plumInvoiceIngestionRunsTableExistsLoadedAt = 0;
let plumIngestionConfigColumns: Set<string> | null = null;
let plumIngestionConfigColumnsLoadedAt = 0;
let attemptedPlumIngestionAdvancedConfigUpgrade = false;
let attemptedPlumIngestionTriggerUpgrade = false;
let plumIngestionAuditTablesReady: boolean | null = null;
let plumIngestionAuditTablesLoadedAt = 0;

function normalizeRunSource(value: unknown): DbPlumIngestionRunSource {
  if (value === "altametrics" || value === "toast_pos" || value === "mixed") {
    return value;
  }
  return "plum_pos";
}

function normalizeDailySalesSource(value: unknown): DbPosDailySalesSource {
  const source = normalizeRunSource(value);
  return source === "mixed" ? "plum_pos" : source;
}

function normalizeInvoiceRunSource(value: unknown): "plum_pos" | "altametrics" {
  return value === "altametrics" ? "altametrics" : "plum_pos";
}

function toNullableInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeRunFailedRows(value: unknown): DbPlumIngestionRunFailedRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const rec = row as Record<string, unknown>;
      const rawStoreKey = rec.storeKey ?? rec.store_key;
      const rawReason = rec.reason;
      const storeKey =
        typeof rawStoreKey === "string" ? rawStoreKey.trim() : "";
      const reason = typeof rawReason === "string" ? rawReason.trim() : "";
      if (!storeKey || !reason) return null;
      return { storeKey, reason };
    })
    .filter((row): row is DbPlumIngestionRunFailedRow => row !== null);
}

function normalizeRunUpsertedRows(
  value: unknown,
): DbPlumIngestionRunUpsertedRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const rec = row as Record<string, unknown>;
      const storeIdRaw = rec.storeId ?? rec.store_id;
      const businessDateRaw = rec.businessDate ?? rec.business_date;
      const transCountRaw = rec.transCount ?? rec.trans_count;
      const netSalesRaw = rec.netSales ?? rec.net_sales;
      const grossSalesRaw = rec.grossSales ?? rec.gross_sales;
      const taxRaw = rec.tax;
      const noDataRaw = rec.noData ?? rec.no_data;
      const sourceRaw = rec.source;
      const storeKeyRaw = rec.storeKey ?? rec.store_key;

      const storeId =
        typeof storeIdRaw === "number"
          ? storeIdRaw
          : typeof storeIdRaw === "string"
            ? Number.parseInt(storeIdRaw, 10)
            : NaN;
      const transCount =
        typeof transCountRaw === "number"
          ? transCountRaw
          : typeof transCountRaw === "string"
            ? Number.parseInt(transCountRaw, 10)
            : NaN;
      const businessDate =
        typeof businessDateRaw === "string" ? businessDateRaw.trim() : "";
      const netSales = typeof netSalesRaw === "string" ? netSalesRaw : "0.00";
      const grossSales =
        typeof grossSalesRaw === "string" ? grossSalesRaw : "0.00";
      const tax = typeof taxRaw === "string" ? taxRaw : "0.00";
      const noData = noDataRaw === true;
      const storeKey =
        typeof storeKeyRaw === "string" ? storeKeyRaw.trim() : "";

      if (!Number.isFinite(storeId) || storeId <= 0) return null;
      if (!businessDate) return null;
      if (!Number.isFinite(transCount) || transCount < 0) return null;
      if (!storeKey) return null;

      return {
        storeId: Math.trunc(storeId),
        storeKey,
        businessDate,
        transCount: Math.trunc(transCount),
        netSales,
        grossSales,
        tax,
        noData,
        source: normalizeDailySalesSource(sourceRaw),
      };
    })
    .filter((row): row is DbPlumIngestionRunUpsertedRow => row !== null);
}

function mapIngestionRunRow(
  row: DbPlumIngestionRunQueryRow,
): DbPlumIngestionRun {
  return {
    ...row,
    source_used: normalizeRunSource(row.source_used),
    failed_rows: normalizeRunFailedRows(row.failed_rows),
    upserted_rows: normalizeRunUpsertedRows(row.upserted_rows),
  };
}

function normalizeInvoiceRunStatus(
  value: unknown,
): DbPlumInvoiceIngestionRunStatus {
  if (
    value === "pending" ||
    value === "running" ||
    value === "succeeded" ||
    value === "failed"
  ) {
    return value;
  }
  return "failed";
}

function normalizeInvoiceRunTrigger(
  value: unknown,
): DbPlumInvoiceIngestionRunTrigger {
  if (value === "manual" || value === "scheduled" || value === "backfill") {
    return value;
  }
  return "manual";
}

function normalizeInvoiceRunFailedRows(
  value: unknown,
): DbPlumInvoiceIngestionRunFailedRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const rec = row as Record<string, unknown>;
      const storeKeyRaw = rec.storeKey ?? rec.store_key;
      const reasonRaw = rec.reason;
      const storeKey =
        typeof storeKeyRaw === "string" ? storeKeyRaw.trim() : "";
      const reason = typeof reasonRaw === "string" ? reasonRaw.trim() : "";
      if (!storeKey || !reason) return null;

      const ssPK = toNullableInteger(rec.ssPK ?? rec.ss_pk);
      const statusCode = toNullableInteger(rec.statusCode ?? rec.status_code);
      const hostUsedRaw = rec.hostUsed ?? rec.host_used;
      const detailRaw = rec.detail;
      const hostUsed =
        typeof hostUsedRaw === "string" && hostUsedRaw.trim()
          ? hostUsedRaw.trim()
          : null;
      const detail =
        typeof detailRaw === "string" && detailRaw.trim()
          ? detailRaw.trim()
          : null;

      return {
        ssPK,
        storeKey,
        reason,
        statusCode,
        hostUsed,
        detail,
      };
    })
    .filter((row): row is DbPlumInvoiceIngestionRunFailedRow => row !== null);
}

function normalizeInvoiceRunUpsertedRows(
  value: unknown,
): DbPlumInvoiceIngestionRunUpsertedRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const rec = row as Record<string, unknown>;
      const ssPK = toNullableInteger(rec.ssPK ?? rec.ss_pk);
      const invoices = toNullableInteger(rec.invoices);
      const items = toNullableInteger(rec.items);
      const suppliers = toNullableInteger(rec.suppliers);
      const storeKeyRaw = rec.storeKey ?? rec.store_key;
      const hostUsedRaw = rec.hostUsed ?? rec.host_used;
      const storeKey =
        typeof storeKeyRaw === "string" ? storeKeyRaw.trim() : "";
      if (
        ssPK === null ||
        ssPK <= 0 ||
        invoices === null ||
        invoices < 0 ||
        items === null ||
        items < 0 ||
        suppliers === null ||
        suppliers < 0 ||
        !storeKey
      ) {
        return null;
      }
      const hostUsed =
        typeof hostUsedRaw === "string" && hostUsedRaw.trim()
          ? hostUsedRaw.trim()
          : null;
      return {
        ssPK,
        storeKey,
        invoices,
        items,
        suppliers,
        hostUsed,
      };
    })
    .filter((row): row is DbPlumInvoiceIngestionRunUpsertedRow => row !== null);
}

function mapInvoiceIngestionRunRow(
  row: DbPlumInvoiceIngestionRunQueryRow,
): DbPlumInvoiceIngestionRun {
  return {
    id: row.id,
    trigger_type: normalizeInvoiceRunTrigger(row.trigger_type),
    target_start_date: row.target_start_date,
    target_end_date: row.target_end_date,
    status: normalizeInvoiceRunStatus(row.status),
    source_used: normalizeInvoiceRunSource(row.source_used),
    rows_attempted: row.rows_attempted,
    rows_upserted: row.rows_upserted,
    rows_failed: row.rows_failed,
    failed_rows: normalizeInvoiceRunFailedRows(row.failed_rows),
    upserted_rows: normalizeInvoiceRunUpsertedRows(row.upserted_rows),
    error_text: row.error_text,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

async function getPlumIngestionRunsColumnPresence(): Promise<PlumIngestionRunsColumnPresence> {
  if (
    plumIngestionRunsColumnPresence &&
    Date.now() - plumIngestionRunsColumnPresenceLoadedAt < 60_000
  ) {
    return plumIngestionRunsColumnPresence;
  }

  const names = ["source_used", "failed_rows", "upserted_rows"];
  const { rows } = await pool.query<{ column_name: string }>(
    `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'plum_ingestion_runs'
        AND column_name = ANY($1::text[])
    `,
    [names],
  );

  const found = new Set(rows.map((r) => r.column_name));
  plumIngestionRunsColumnPresence = {
    sourceUsed: found.has("source_used"),
    failedRows: found.has("failed_rows"),
    upsertedRows: found.has("upserted_rows"),
  };
  plumIngestionRunsColumnPresenceLoadedAt = Date.now();

  return plumIngestionRunsColumnPresence;
}

async function getPlumIngestionConfigColumns(): Promise<Set<string>> {
  if (
    plumIngestionConfigColumns &&
    Date.now() - plumIngestionConfigColumnsLoadedAt < 60_000
  ) {
    return plumIngestionConfigColumns;
  }

  const { rows } = await pool.query<{ column_name: string }>(
    `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'plum_ingestion_configs'
    `,
  );

  const found = new Set(rows.map((r) => r.column_name));
  const required = [
    "dry_run_enabled",
    "dry_run_times_local",
    "primary_ingestion_time_local",
    "refresh_ingestion_time_local",
    "alert_recipients",
  ];

  if (
    !attemptedPlumIngestionAdvancedConfigUpgrade &&
    required.some((name) => !found.has(name))
  ) {
    attemptedPlumIngestionAdvancedConfigUpgrade = true;
    try {
      await pool.query(`
        ALTER TABLE public.plum_ingestion_configs
          ADD COLUMN IF NOT EXISTS dry_run_enabled boolean NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS dry_run_times_local text[] NOT NULL DEFAULT ARRAY['17:00','20:00','23:00']::text[],
          ADD COLUMN IF NOT EXISTS primary_ingestion_time_local text NOT NULL DEFAULT '01:00',
          ADD COLUMN IF NOT EXISTS refresh_ingestion_time_local text NOT NULL DEFAULT '03:00',
          ADD COLUMN IF NOT EXISTS alert_recipients text[] NOT NULL DEFAULT ARRAY[]::text[]
      `);
      plumIngestionConfigColumns = null;
      return getPlumIngestionConfigColumns();
    } catch {
      // Keep compatibility mode if the DB user cannot migrate schema.
    }
  }

  plumIngestionConfigColumns = found;
  plumIngestionConfigColumnsLoadedAt = Date.now();
  return found;
}

async function ensurePlumIngestionRunTriggerTypes(): Promise<void> {
  if (attemptedPlumIngestionTriggerUpgrade) return;
  attemptedPlumIngestionTriggerUpgrade = true;
  try {
    await pool.query(`
      ALTER TABLE public.plum_ingestion_runs
        DROP CONSTRAINT IF EXISTS plum_ingestion_runs_trigger_type_check
    `);
    await pool.query(`
      ALTER TABLE public.plum_ingestion_runs
        ADD CONSTRAINT plum_ingestion_runs_trigger_type_check
        CHECK (trigger_type = ANY (ARRAY['manual'::text, 'scheduled'::text, 'dry_run'::text]))
    `);
  } catch {
    // Dry-run inserts will still fail if the DB user cannot migrate the check.
  }
}

async function ensurePlumIngestionAuditTables(): Promise<boolean> {
  if (
    plumIngestionAuditTablesReady !== null &&
    Date.now() - plumIngestionAuditTablesLoadedAt < 60_000
  ) {
    return plumIngestionAuditTablesReady;
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.plum_ingestion_altametrics_responses (
        id bigserial PRIMARY KEY,
        run_id bigint REFERENCES public.plum_ingestion_runs(id) ON DELETE SET NULL,
        brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
        business_date date NOT NULL,
        request_url text NOT NULL,
        http_status integer NOT NULL,
        response_body text NOT NULL,
        response_sha256 text NOT NULL,
        response_bytes integer NOT NULL,
        parsed_store_count integer NOT NULL DEFAULT 0,
        filtered_store_count integer NOT NULL DEFAULT 0,
        total_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT plum_ingestion_altametrics_responses_business_date_check
          CHECK (business_date >= DATE '2025-01-01'),
        CONSTRAINT plum_ingestion_altametrics_responses_http_status_check
          CHECK (http_status >= 100 AND http_status <= 599),
        CONSTRAINT plum_ingestion_altametrics_responses_response_bytes_check
          CHECK (response_bytes >= 0),
        CONSTRAINT plum_ingestion_altametrics_responses_parsed_store_count_check
          CHECK (parsed_store_count >= 0),
        CONSTRAINT plum_ingestion_altametrics_responses_filtered_store_count_check
          CHECK (filtered_store_count >= 0)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS plum_ingestion_alt_resp_run_idx
        ON public.plum_ingestion_altametrics_responses (run_id, created_at DESC)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS plum_ingestion_alt_resp_brand_date_idx
        ON public.plum_ingestion_altametrics_responses (brand_key, business_date DESC)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS plum_ingestion_alt_resp_sha_idx
        ON public.plum_ingestion_altametrics_responses (response_sha256)
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.plum_ingestion_sales_anomalies (
        id bigserial PRIMARY KEY,
        brand_key text NOT NULL REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
        run_id bigint REFERENCES public.plum_ingestion_runs(id) ON DELETE SET NULL,
        store_id bigint NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
        store_key text NOT NULL,
        store_name text NOT NULL,
        business_date date NOT NULL,
        anomaly_type text NOT NULL DEFAULT 'closed_store_sales',
        source text NOT NULL,
        trans_count integer NOT NULL DEFAULT 0,
        net_sales numeric(14,2) NOT NULL DEFAULT 0,
        gross_sales numeric(14,2) NOT NULL DEFAULT 0,
        tax numeric(14,2) NOT NULL DEFAULT 0,
        no_data boolean NOT NULL DEFAULT false,
        message text NOT NULL,
        status text NOT NULL DEFAULT 'open',
        detected_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        resolved_at timestamptz,
        CONSTRAINT plum_ingestion_sales_anomalies_business_date_check
          CHECK (business_date >= DATE '2025-01-01'),
        CONSTRAINT plum_ingestion_sales_anomalies_source_check
          CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text])),
        CONSTRAINT plum_ingestion_sales_anomalies_type_check
          CHECK (anomaly_type = ANY (ARRAY['closed_store_sales'::text])),
        CONSTRAINT plum_ingestion_sales_anomalies_status_check
          CHECK (status = ANY (ARRAY['open'::text, 'reviewed'::text, 'resolved'::text, 'ignored'::text])),
        CONSTRAINT plum_ingestion_sales_anomalies_nonnegative_check
          CHECK (trans_count >= 0 AND net_sales >= 0 AND gross_sales >= 0 AND tax >= 0)
      )
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS plum_ingestion_sales_anomalies_uq
        ON public.plum_ingestion_sales_anomalies
          (brand_key, store_id, business_date, anomaly_type)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS plum_ingestion_sales_anomalies_status_idx
        ON public.plum_ingestion_sales_anomalies
          (brand_key, status, business_date DESC)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS plum_ingestion_sales_anomalies_run_idx
        ON public.plum_ingestion_sales_anomalies
          (run_id, business_date DESC)
    `);

    plumIngestionAuditTablesReady = true;
  } catch (err) {
    console.error("[plum-ingestion] failed to ensure audit tables", err);
    plumIngestionAuditTablesReady = false;
  }
  plumIngestionAuditTablesLoadedAt = Date.now();
  return plumIngestionAuditTablesReady;
}

async function hasPlumInvoiceIngestionRunsTable(): Promise<boolean> {
  if (
    plumInvoiceIngestionRunsTableExists !== null &&
    Date.now() - plumInvoiceIngestionRunsTableExistsLoadedAt < 60_000
  ) {
    return plumInvoiceIngestionRunsTableExists;
  }

  const { rows } = await pool.query<{ rel: string | null }>(
    `SELECT to_regclass('public.plum_invoice_ingestion_runs')::text AS rel`,
  );
  plumInvoiceIngestionRunsTableExists = Boolean(rows[0]?.rel);
  plumInvoiceIngestionRunsTableExistsLoadedAt = Date.now();
  return plumInvoiceIngestionRunsTableExists;
}

export async function getPlumIngestionConfig(
  brandKey: string,
): Promise<DbPlumIngestionConfig | null> {
  const columns = await getPlumIngestionConfigColumns();
  const dryRunEnabledSql = columns.has("dry_run_enabled")
    ? "dry_run_enabled"
    : "true::boolean AS dry_run_enabled";
  const dryRunTimesSql = columns.has("dry_run_times_local")
    ? "dry_run_times_local"
    : "ARRAY['17:00','20:00','23:00']::text[] AS dry_run_times_local";
  const primaryIngestionTimeSql = columns.has("primary_ingestion_time_local")
    ? "primary_ingestion_time_local"
    : "schedule_time_local AS primary_ingestion_time_local";
  const refreshIngestionTimeSql = columns.has("refresh_ingestion_time_local")
    ? "refresh_ingestion_time_local"
    : "'03:00'::text AS refresh_ingestion_time_local";
  const alertRecipientsSql = columns.has("alert_recipients")
    ? "alert_recipients"
    : "ARRAY[]::text[] AS alert_recipients";

  const { rows } = await pool.query<DbPlumIngestionConfig>(
    `
      SELECT
        id,
        brand_key,
        enabled,
        schedule_time_local,
        schedule_timezone,
        ${dryRunEnabledSql},
        ${dryRunTimesSql},
        ${primaryIngestionTimeSql},
        ${refreshIngestionTimeSql},
        ${alertRecipientsSql},
        updated_at
      FROM plum_ingestion_configs
      WHERE brand_key = $1
      LIMIT 1
    `,
    [brandKey],
  );

  return rows[0] ?? null;
}

export async function listEnabledPlumIngestionStores(
  brandKey: string,
): Promise<DbPlumIngestionStoreConfig[]> {
  const { rows } = await pool.query<DbPlumIngestionStoreConfig>(
    `
      SELECT
        config.store_id,
        store.store_key,
        store.display_name AS store_name
      FROM public.plum_ingestion_store_configs config
      JOIN public.stores store
        ON store.brand_key = config.brand_key
       AND store.id = config.store_id
      WHERE config.brand_key = $1
        AND config.enabled = true
      ORDER BY
        CASE WHEN store.store_key ~ '^\\d+$'
          THEN store.store_key::bigint
          ELSE NULL
        END,
        store.store_key
    `,
    [brandKey],
  );
  return rows;
}

/** Resolve this run's live MOOYAH discoveries without changing existing store metadata. */
export async function resolveDiscoveredMooyahStores(
  runId: number,
  discovered: Array<{ storeKey: string; storeName: string }>,
): Promise<DbPlumIngestionStoreConfig[]> {
  const keys = discovered.map((store) => store.storeKey);
  const names = discovered.map((store) => store.storeName);
  await pool.query(
    `INSERT INTO public.stores (brand_key, store_key, display_name, owner_franchisee_id, is_active, comp)
     SELECT 'mooyah', candidate.store_key, candidate.name, owner.id, false, false
     FROM unnest($1::text[], $2::text[]) AS candidate(store_key, name)
     JOIN public.franchisees owner ON owner.name = 'Mooyah / Ownership Unconfirmed'
     WHERE EXISTS (
       SELECT 1 FROM public.plum_ingestion_runs
       WHERE id = $3 AND brand_key = 'mooyah' AND status = 'running' AND finished_at IS NULL FOR SHARE
     ) AND NOT EXISTS (
       SELECT 1 FROM public.stores existing WHERE existing.brand_key = 'mooyah'
         AND ltrim(existing.store_key, '0') = candidate.store_key
     )
     ON CONFLICT (brand_key, store_key) DO NOTHING`,
    [keys, names, runId],
  );
  // A separate statement sees concurrent store inserts at READ COMMITTED.
  const { rows } = await pool.query<DbPlumIngestionStoreConfig>(
    `SELECT id AS store_id, ltrim(store_key, '0') AS store_key, display_name AS store_name
     FROM public.stores WHERE brand_key = 'mooyah'
       AND ltrim(store_key, '0') = ANY($1::text[])`,
    [keys],
  );
  return rows;
}

export async function upsertPlumIngestionConfig(input: {
  brandKey: string;
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  dryRunEnabled: boolean;
  dryRunTimesLocal: string[];
  primaryIngestionTimeLocal: string;
  refreshIngestionTimeLocal: string;
  alertRecipients: string[];
  updatedByUserId: number | null;
}): Promise<DbPlumIngestionConfig> {
  const columns = await getPlumIngestionConfigColumns();
  const insertColumns = [
    "brand_key",
    "enabled",
    "schedule_time_local",
    "schedule_timezone",
    "created_by_user_id",
    "updated_by_user_id",
    "created_at",
    "updated_at",
  ];
  const insertValues = ["$1", "$2", "$3", "$4", "$5", "$5", "now()", "now()"];
  const values: unknown[] = [
    input.brandKey,
    input.enabled,
    input.scheduleTimeLocal,
    input.scheduleTimezone,
    input.updatedByUserId,
  ];
  const updateClauses = [
    "enabled = EXCLUDED.enabled",
    "schedule_time_local = EXCLUDED.schedule_time_local",
    "schedule_timezone = EXCLUDED.schedule_timezone",
    "updated_by_user_id = EXCLUDED.updated_by_user_id",
    "updated_at = now()",
  ];
  const addOptionalColumn = (name: string, value: unknown) => {
    if (!columns.has(name)) return;
    values.push(value);
    insertColumns.push(name);
    insertValues.push(`$${values.length}`);
    updateClauses.push(`${name} = EXCLUDED.${name}`);
  };

  addOptionalColumn("dry_run_enabled", input.dryRunEnabled);
  addOptionalColumn("dry_run_times_local", input.dryRunTimesLocal);
  addOptionalColumn(
    "primary_ingestion_time_local",
    input.primaryIngestionTimeLocal,
  );
  addOptionalColumn(
    "refresh_ingestion_time_local",
    input.refreshIngestionTimeLocal,
  );
  addOptionalColumn("alert_recipients", input.alertRecipients);

  const dryRunEnabledSql = columns.has("dry_run_enabled")
    ? "dry_run_enabled"
    : "true::boolean AS dry_run_enabled";
  const dryRunTimesSql = columns.has("dry_run_times_local")
    ? "dry_run_times_local"
    : "ARRAY['17:00','20:00','23:00']::text[] AS dry_run_times_local";
  const primaryIngestionTimeSql = columns.has("primary_ingestion_time_local")
    ? "primary_ingestion_time_local"
    : "schedule_time_local AS primary_ingestion_time_local";
  const refreshIngestionTimeSql = columns.has("refresh_ingestion_time_local")
    ? "refresh_ingestion_time_local"
    : "'03:00'::text AS refresh_ingestion_time_local";
  const alertRecipientsSql = columns.has("alert_recipients")
    ? "alert_recipients"
    : "ARRAY[]::text[] AS alert_recipients";

  const { rows } = await pool.query<DbPlumIngestionConfig>(
    `
      INSERT INTO plum_ingestion_configs (
        ${insertColumns.join(",\n        ")}
      )
      VALUES (${insertValues.join(", ")})
      ON CONFLICT (brand_key)
      DO UPDATE
      SET
        ${updateClauses.join(",\n        ")}
      RETURNING
        id,
        brand_key,
        enabled,
        schedule_time_local,
        schedule_timezone,
        ${dryRunEnabledSql},
        ${dryRunTimesSql},
        ${primaryIngestionTimeSql},
        ${refreshIngestionTimeSql},
        ${alertRecipientsSql},
        updated_at
    `,
    values,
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
  triggerType?: "manual" | "scheduled" | "dry_run",
): Promise<DbPlumIngestionRun[]> {
  const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
  const columns = await getPlumIngestionRunsColumnPresence();
  const sourceUsedSql = columns.sourceUsed
    ? "r.source_used"
    : "'plum_pos'::text AS source_used";
  const failedRowsSql = columns.failedRows
    ? "COALESCE(r.failed_rows, '[]'::jsonb) AS failed_rows"
    : "'[]'::jsonb AS failed_rows";
  const upsertedRowsSql = columns.upsertedRows
    ? "COALESCE(r.upserted_rows, '[]'::jsonb) AS upserted_rows"
    : "'[]'::jsonb AS upserted_rows";

  const { rows } = await pool.query<DbPlumIngestionRunQueryRow>(
    `
      SELECT
        r.id,
        r.trigger_type,
        r.target_busi_date::text AS target_busi_date,
        r.status,
        ${sourceUsedSql},
        r.rows_attempted,
        r.rows_upserted,
        r.rows_failed,
        ${failedRowsSql},
        ${upsertedRowsSql},
        r.error_text,
        u.email AS requested_by_email,
        r.created_at,
        r.started_at,
        r.finished_at
      FROM plum_ingestion_runs r
      LEFT JOIN users u
        ON u.id = r.requested_by_user_id
      WHERE r.brand_key = $1
        AND ($3::text IS NULL OR r.trigger_type = $3::text)
      ORDER BY r.created_at DESC
      LIMIT $2
    `,
    [brandKey, safeLimit, triggerType ?? null],
  );

  return rows.map(mapIngestionRunRow);
}

export async function listPlumLaborIngestionSummaries(
  brandKey: string,
  limit: number,
): Promise<DbPlumLaborIngestionSummary[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const { rows } = await pool.query<DbPlumLaborIngestionSummary>(
    `
      WITH recent_dates AS (
        SELECT DISTINCT business_date
        FROM public.plum_daily_store_labor
        WHERE brand_key = $1
        ORDER BY business_date DESC
        LIMIT $2
      ),
      daily AS (
        SELECT
          labor.business_date,
          COUNT(*)::integer AS daily_rows,
          COUNT(*) FILTER (WHERE labor.no_data = false)::integer AS stores_with_data,
          COUNT(*) FILTER (WHERE labor.no_data = true)::integer AS stores_no_data,
          COALESCE(SUM(labor.labor_hours), 0)::text AS labor_hours,
          COALESCE(SUM(labor.labor_cost), 0)::text AS labor_cost,
          COALESCE(
            ARRAY_AGG(
              '#' || stores.store_key || ' - ' || stores.display_name
              ORDER BY stores.store_key
            ) FILTER (WHERE labor.no_data = true),
            ARRAY[]::text[]
          ) AS no_data_stores,
          MAX(labor.scraped_at) AS daily_scraped_at
        FROM public.plum_daily_store_labor labor
        JOIN recent_dates dates
          ON dates.business_date = labor.business_date
        JOIN public.stores stores
          ON stores.id = labor.store_id
        WHERE labor.brand_key = $1
        GROUP BY labor.business_date
      ),
      hourly AS (
        SELECT
          labor.business_date,
          COUNT(*)::integer AS hourly_rows,
          COUNT(DISTINCT labor.store_id)::integer AS hourly_stores,
          MAX(labor.scraped_at) AS hourly_scraped_at
        FROM public.plum_hourly_store_labor labor
        JOIN recent_dates dates
          ON dates.business_date = labor.business_date
        WHERE labor.brand_key = $1
        GROUP BY labor.business_date
      )
      SELECT
        daily.business_date::text AS business_date,
        daily.daily_rows,
        daily.stores_with_data,
        daily.stores_no_data,
        COALESCE(hourly.hourly_rows, 0)::integer AS hourly_rows,
        COALESCE(hourly.hourly_stores, 0)::integer AS hourly_stores,
        daily.labor_hours,
        daily.labor_cost,
        daily.no_data_stores,
        GREATEST(daily.daily_scraped_at, hourly.hourly_scraped_at) AS last_scraped_at
      FROM daily
      LEFT JOIN hourly
        ON hourly.business_date = daily.business_date
      ORDER BY daily.business_date DESC
    `,
    [brandKey, safeLimit],
  );

  return rows;
}

export async function listPlumInvoiceIngestionRuns(
  brandKey: string,
  limit: number,
): Promise<DbPlumInvoiceIngestionRun[]> {
  const tableExists = await hasPlumInvoiceIngestionRunsTable();
  if (!tableExists) return [];

  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const { rows } = await pool.query<DbPlumInvoiceIngestionRunQueryRow>(
    `
      SELECT
        r.id,
        r.trigger_type,
        r.target_start_date::text AS target_start_date,
        r.target_end_date::text AS target_end_date,
        r.status,
        COALESCE(r.source_used, 'plum_pos') AS source_used,
        r.rows_attempted,
        r.rows_upserted,
        r.rows_failed,
        COALESCE(r.failed_rows, '[]'::jsonb) AS failed_rows,
        COALESCE(r.upserted_rows, '[]'::jsonb) AS upserted_rows,
        r.error_text,
        r.created_at,
        r.started_at,
        r.finished_at
      FROM public.plum_invoice_ingestion_runs r
      WHERE r.brand_key = $1
      ORDER BY r.created_at DESC
      LIMIT $2
    `,
    [brandKey, safeLimit],
  );

  return rows.map(mapInvoiceIngestionRunRow);
}

export async function insertPlumIngestionAltametricsResponse(input: {
  runId: number;
  brandKey: string;
  businessDate: string;
  requestUrl: string;
  httpStatus: number;
  responseBody: string;
  parsedStoreCount: number;
  filteredStoreCount: number;
  totalMeta: Record<string, string>;
}): Promise<void> {
  const ready = await ensurePlumIngestionAuditTables();
  if (!ready) {
    throw new Error("plum ingestion audit tables are not available");
  }

  const responseBody = String(input.responseBody ?? "");
  const responseSha256 = createHash("sha256")
    .update(responseBody)
    .digest("hex");
  const responseBytes = Buffer.byteLength(responseBody, "utf8");

  await pool.query(
    `
      INSERT INTO public.plum_ingestion_altametrics_responses (
        run_id,
        brand_key,
        business_date,
        request_url,
        http_status,
        response_body,
        response_sha256,
        response_bytes,
        parsed_store_count,
        filtered_store_count,
        total_meta
      )
      VALUES (
        $1,
        $2,
        $3::date,
        $4,
        $5,
        $6,
        $7,
        $8,
        $9,
        $10,
        COALESCE($11::jsonb, '{}'::jsonb)
      )
    `,
    [
      input.runId,
      input.brandKey,
      input.businessDate,
      input.requestUrl,
      input.httpStatus,
      responseBody,
      responseSha256,
      responseBytes,
      Math.max(0, Math.trunc(input.parsedStoreCount)),
      Math.max(0, Math.trunc(input.filteredStoreCount)),
      JSON.stringify(input.totalMeta ?? {}),
    ],
  );
}

export type PlumClosedStoreSalesAnomalyCandidate = {
  brandKey: string;
  runId: number | null;
  storeId: number;
  storeKey: string;
  businessDate: string;
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  noData: boolean;
  source: DbPosDailySalesSource;
};

export async function recordClosedStoreSalesAnomalies(
  candidates: PlumClosedStoreSalesAnomalyCandidate[],
  activeReportStoreIds: number[],
): Promise<DbPlumIngestionSalesAnomaly[]> {
  if (candidates.length === 0) return [];
  const activeStoreIds = [...new Set(activeReportStoreIds)]
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n));
  if (activeStoreIds.length === 0) return [];

  const ready = await ensurePlumIngestionAuditTables();
  if (!ready) return [];

  const payload = candidates
    .filter((row) => !row.noData)
    .filter((row) => {
      const netSales = Number(row.netSales);
      const grossSales = Number(row.grossSales);
      const tax = Number(row.tax);
      return (
        (Number.isFinite(netSales) && netSales > 0) ||
        (Number.isFinite(grossSales) && grossSales > 0) ||
        (Number.isFinite(tax) && tax > 0) ||
        row.transCount > 0
      );
    })
    .map((row) => ({
      brand_key: row.brandKey,
      run_id: row.runId,
      store_id: row.storeId,
      store_key: row.storeKey,
      business_date: row.businessDate,
      source: row.source,
      trans_count: row.transCount,
      net_sales: Number(row.netSales) || 0,
      gross_sales: Number(row.grossSales) || 0,
      tax: Number(row.tax) || 0,
      no_data: row.noData,
    }));

  if (payload.length === 0) return [];

  const { rows } = await pool.query<DbPlumIngestionSalesAnomaly>(
    `
      WITH input_rows AS (
        SELECT *
        FROM jsonb_to_recordset($1::jsonb) AS x(
          brand_key text,
          run_id bigint,
          store_id bigint,
          store_key text,
          business_date date,
          source text,
          trans_count integer,
          net_sales numeric,
          gross_sales numeric,
          tax numeric,
          no_data boolean
        )
      ),
      candidate_rows AS (
        SELECT
          i.*,
          s.store_key AS db_store_key,
          s.display_name,
          CASE
            WHEN s.store_key ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
            ELSE NULL
          END AS store_id_num
        FROM input_rows i
        JOIN public.stores s
          ON s.id = i.store_id
         AND s.brand_key = i.brand_key
      )
      INSERT INTO public.plum_ingestion_sales_anomalies (
        brand_key,
        run_id,
        store_id,
        store_key,
        store_name,
        business_date,
        anomaly_type,
        source,
        trans_count,
        net_sales,
        gross_sales,
        tax,
        no_data,
        message,
        status,
        detected_at,
        updated_at,
        resolved_at
      )
      SELECT
        i.brand_key,
        i.run_id,
        i.store_id,
        i.db_store_key,
        i.display_name,
        i.business_date,
        'closed_store_sales',
        i.source,
        COALESCE(i.trans_count, 0),
        COALESCE(i.net_sales, 0),
        COALESCE(i.gross_sales, 0),
        COALESCE(i.tax, 0),
        COALESCE(i.no_data, false),
        concat(
          'Closed store ',
          i.db_store_key,
          ' has sales for ',
          i.business_date::text,
          ' from ',
          i.source,
          '; store is not in the active daily-sales report checklist'
        ),
        'open',
        now(),
        now(),
        NULL
      FROM candidate_rows i
      WHERE i.store_id_num IS NOT NULL
        AND NOT (i.store_id_num = ANY($2::int[]))
        AND COALESCE(i.no_data, false) = false
        AND (
          COALESCE(i.net_sales, 0) > 0
          OR COALESCE(i.gross_sales, 0) > 0
          OR COALESCE(i.tax, 0) > 0
          OR COALESCE(i.trans_count, 0) > 0
        )
      ON CONFLICT (brand_key, store_id, business_date, anomaly_type)
      DO UPDATE SET
        run_id = EXCLUDED.run_id,
        source = EXCLUDED.source,
        trans_count = EXCLUDED.trans_count,
        net_sales = EXCLUDED.net_sales,
        gross_sales = EXCLUDED.gross_sales,
        tax = EXCLUDED.tax,
        no_data = EXCLUDED.no_data,
        message = EXCLUDED.message,
        status = 'open',
        updated_at = now(),
        resolved_at = NULL
      RETURNING
        id,
        brand_key,
        run_id,
        store_id,
        store_key,
        store_name,
        business_date::text AS business_date,
        anomaly_type,
        source,
        trans_count,
        net_sales::text AS net_sales,
        gross_sales::text AS gross_sales,
        tax::text AS tax,
        no_data,
        message,
        status,
        detected_at,
        updated_at,
        resolved_at
    `,
    [JSON.stringify(payload), activeStoreIds],
  );

  return rows;
}

export async function listPlumIngestionSalesAnomalies(
  brandKey: string,
  limit: number,
  opts: { businessDateLookbackDays?: number; onlyUnresolved?: boolean } = {},
): Promise<DbPlumIngestionSalesAnomaly[]> {
  const ready = await ensurePlumIngestionAuditTables();
  if (!ready) return [];
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
  const rawLookbackDays = opts.businessDateLookbackDays;
  const lookbackDays =
    typeof rawLookbackDays === "number" && Number.isFinite(rawLookbackDays)
      ? Math.max(1, Math.min(365, Math.trunc(rawLookbackDays)))
      : null;
  const onlyUnresolved = opts.onlyUnresolved === true;

  const { rows } = await pool.query<DbPlumIngestionSalesAnomaly>(
    `
      SELECT
        id,
        brand_key,
        run_id,
        store_id,
        store_key,
        store_name,
        business_date::text AS business_date,
        anomaly_type,
        source,
        trans_count,
        net_sales::text AS net_sales,
        gross_sales::text AS gross_sales,
        tax::text AS tax,
        no_data,
        message,
        status,
        detected_at,
        updated_at,
        resolved_at
      FROM public.plum_ingestion_sales_anomalies
      WHERE brand_key = $1
        AND (
          $3::integer IS NULL
          OR business_date >= (CURRENT_DATE - ($3::integer * INTERVAL '1 day'))::date
        )
        AND (
          $4::boolean = false
          OR status IN ('open', 'reviewed')
        )
      ORDER BY
        CASE status
          WHEN 'open' THEN 0
          WHEN 'reviewed' THEN 1
          WHEN 'ignored' THEN 2
          ELSE 3
        END,
        business_date DESC,
        updated_at DESC
      LIMIT $2
    `,
    [brandKey, safeLimit, lookbackDays, onlyUnresolved],
  );

  return rows;
}

export async function resolvePlumIngestionSalesAnomaly(
  brandKey: string,
  anomalyId: number,
): Promise<DbPlumIngestionSalesAnomaly | null> {
  const ready = await ensurePlumIngestionAuditTables();
  if (!ready) return null;

  const { rows } = await pool.query<DbPlumIngestionSalesAnomaly>(
    `
      UPDATE public.plum_ingestion_sales_anomalies
      SET
        status = 'resolved',
        updated_at = now(),
        resolved_at = COALESCE(resolved_at, now())
      WHERE brand_key = $1
        AND id = $2
      RETURNING
        id,
        brand_key,
        run_id,
        store_id,
        store_key,
        store_name,
        business_date::text AS business_date,
        anomaly_type,
        source,
        trans_count,
        net_sales::text AS net_sales,
        gross_sales::text AS gross_sales,
        tax::text AS tax,
        no_data,
        message,
        status,
        detected_at,
        updated_at,
        resolved_at
    `,
    [brandKey, anomalyId],
  );

  return rows[0] ?? null;
}

export async function failTimedOutPlumInvoiceIngestionRuns(input: {
  brandKey: string;
  timeoutMinutes: number;
}): Promise<number> {
  const tableExists = await hasPlumInvoiceIngestionRunsTable();
  if (!tableExists) return 0;

  const safeTimeoutMinutes = Math.max(
    1,
    Math.min(24 * 60, Math.trunc(input.timeoutMinutes)),
  );
  const timeoutText = `timeout: invoice ingestion exceeded ${safeTimeoutMinutes} minute(s)`;

  const { rows } = await pool.query<{ id: number }>(
    `
      UPDATE public.plum_invoice_ingestion_runs
      SET
        status = 'failed',
        finished_at = now(),
        error_text = COALESCE(NULLIF(error_text, ''), $3)
      WHERE brand_key = $1
        AND status IN ('pending', 'running')
        AND finished_at IS NULL
        AND COALESCE(started_at, created_at) <= now() - ($2::int * interval '1 minute')
      RETURNING id
    `,
    [input.brandKey, safeTimeoutMinutes, timeoutText],
  );

  return rows.length;
}

export async function failTimedOutPlumIngestionRuns(input: {
  brandKey: string;
  timeoutMinutes: number;
  triggerType?: "manual" | "scheduled" | "dry_run";
}): Promise<number> {
  const safeTimeoutMinutes = Math.max(
    1,
    Math.min(24 * 60, Math.trunc(input.timeoutMinutes)),
  );
  const timeoutText = `timeout: ingestion run exceeded ${safeTimeoutMinutes} minute(s)`;
  const params: unknown[] = [input.brandKey, safeTimeoutMinutes, timeoutText];
  let triggerFilter = "";
  if (input.triggerType) {
    params.push(input.triggerType);
    triggerFilter = `AND trigger_type = $${params.length}`;
  }

  const { rows } = await pool.query<{ id: number }>(
    `
      UPDATE public.plum_ingestion_runs
      SET
        status = 'failed',
        finished_at = now(),
        error_text = COALESCE(NULLIF(error_text, ''), $3)
      WHERE brand_key = $1
        AND status IN ('pending', 'running')
        AND finished_at IS NULL
        ${triggerFilter}
        AND COALESCE(started_at, created_at) <= now() - ($2::int * interval '1 minute')
      RETURNING id
    `,
    params,
  );

  return rows.length;
}

export async function createPlumIngestionRun(input: {
  brandKey: string;
  triggerType: "manual" | "scheduled" | "dry_run";
  targetBusiDate: string;
  requestedByUserId: number | null;
}): Promise<DbPlumIngestionRun> {
  if (input.triggerType === "dry_run") {
    await ensurePlumIngestionRunTriggerTypes();
  }
  const columns = await getPlumIngestionRunsColumnPresence();
  const insertColumns = [
    "brand_key",
    "trigger_type",
    "target_busi_date",
    "status",
    ...(columns.sourceUsed ? ["source_used"] : []),
    "requested_by_user_id",
  ];
  const insertValues = [
    "$1",
    "$2",
    "$3::date",
    "'pending'",
    ...(columns.sourceUsed ? ["'plum_pos'"] : []),
    "$4",
  ];
  const sourceUsedSql = columns.sourceUsed
    ? "source_used"
    : "'plum_pos'::text AS source_used";
  const failedRowsSql = columns.failedRows
    ? "COALESCE(failed_rows, '[]'::jsonb) AS failed_rows"
    : "'[]'::jsonb AS failed_rows";
  const upsertedRowsSql = columns.upsertedRows
    ? "COALESCE(upserted_rows, '[]'::jsonb) AS upserted_rows"
    : "'[]'::jsonb AS upserted_rows";

  const { rows } = await pool.query<DbPlumIngestionRunQueryRow>(
    `
      WITH inserted AS (
        INSERT INTO plum_ingestion_runs (
          ${insertColumns.join(",\n          ")}
        )
        VALUES (${insertValues.join(", ")})
        RETURNING
          id,
          trigger_type,
          target_busi_date::text AS target_busi_date,
          status,
          ${sourceUsedSql},
          rows_attempted,
          rows_upserted,
          rows_failed,
          ${failedRowsSql},
          ${upsertedRowsSql},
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
        i.failed_rows,
        i.upserted_rows,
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
  return mapIngestionRunRow(run);
}

/** Only the worker that claims this pending brand/date may ingest its response. */
export async function claimPlumIngestionRun(
  runId: number,
  brandKey: string,
  targetDate: string,
): Promise<boolean> {
  const result = await pool.query(
    `UPDATE plum_ingestion_runs
     SET status = 'running', started_at = now()
     WHERE id = $1 AND brand_key = $2 AND target_busi_date = $3::date
       AND status = 'pending' AND finished_at IS NULL`,
    [runId, brandKey, targetDate],
  );
  return result.rowCount === 1;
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
  onlyWhileRunning = false,
): Promise<void> {
  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET rows_attempted = $2,
          rows_upserted  = $3,
          rows_failed    = $4
      WHERE id = $1 ${onlyWhileRunning ? "AND status = 'running' AND finished_at IS NULL" : ""}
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
  details?: {
    onlyWhileRunning?: boolean;
    failedRows?: DbPlumIngestionRunFailedRow[];
    upsertedRows?: DbPlumIngestionRunUpsertedRow[];
  },
): Promise<boolean> {
  const columns = await getPlumIngestionRunsColumnPresence();
  const sets = [
    "status         = 'succeeded'",
    "rows_attempted = $2",
    "rows_upserted  = $3",
    "rows_failed    = $4",
    "finished_at    = now()",
  ];
  const values: unknown[] = [
    runId,
    counts.rowsAttempted,
    counts.rowsUpserted,
    counts.rowsFailed,
  ];

  if (columns.sourceUsed) {
    values.push(sourceUsed ?? null);
    sets.splice(
      1,
      0,
      `source_used    = COALESCE($${values.length}, source_used)`,
    );
  }
  if (columns.failedRows) {
    values.push(
      details?.failedRows ? JSON.stringify(details.failedRows) : null,
    );
    sets.push(
      `failed_rows    = COALESCE($${values.length}::jsonb, failed_rows)`,
    );
  }
  if (columns.upsertedRows) {
    values.push(
      details?.upsertedRows ? JSON.stringify(details.upsertedRows) : null,
    );
    sets.push(
      `upserted_rows  = COALESCE($${values.length}::jsonb, upserted_rows)`,
    );
  }

  const result = await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET ${sets.join(",\n          ")}
      WHERE id = $1 ${details?.onlyWhileRunning ? "AND status = 'running' AND finished_at IS NULL" : ""}
    `,
    values,
  );
  return result.rowCount === 1;
}

/** Mark a run as partial after saving all valid rows. */
export async function markPlumIngestionRunPartial(
  runId: number,
  counts: {
    rowsAttempted: number;
    rowsUpserted: number;
    rowsFailed: number;
  },
  errorText: string,
  details?: {
    onlyWhileRunning?: boolean;
    sourceUsed?: DbPlumIngestionRunSource;
    failedRows?: DbPlumIngestionRunFailedRow[];
    upsertedRows?: DbPlumIngestionRunUpsertedRow[];
  },
): Promise<boolean> {
  const columns = await getPlumIngestionRunsColumnPresence();
  const sets = [
    "status         = 'partial'",
    "error_text     = $2",
    "rows_attempted = $3",
    "rows_upserted  = $4",
    "rows_failed    = $5",
    "finished_at    = now()",
  ];
  const values: unknown[] = [
    runId,
    errorText.slice(0, 2000),
    counts.rowsAttempted,
    counts.rowsUpserted,
    counts.rowsFailed,
  ];

  if (columns.sourceUsed) {
    values.push(details?.sourceUsed ?? null);
    sets.push(`source_used    = COALESCE($${values.length}, source_used)`);
  }

  if (columns.failedRows) {
    values.push(
      details?.failedRows ? JSON.stringify(details.failedRows) : null,
    );
    sets.push(
      `failed_rows    = COALESCE($${values.length}::jsonb, failed_rows)`,
    );
  }
  if (columns.upsertedRows) {
    values.push(
      details?.upsertedRows ? JSON.stringify(details.upsertedRows) : null,
    );
    sets.push(
      `upserted_rows  = COALESCE($${values.length}::jsonb, upserted_rows)`,
    );
  }

  const result = await pool.query(
    `
      UPDATE public.plum_ingestion_runs
      SET ${sets.join(",\n          ")}
      WHERE id = $1 ${details?.onlyWhileRunning ? "AND status = 'running' AND finished_at IS NULL" : ""}
    `,
    values,
  );
  return result.rowCount === 1;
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
  details?: {
    onlyWhileRunning?: boolean;
    failedRows?: DbPlumIngestionRunFailedRow[];
    upsertedRows?: DbPlumIngestionRunUpsertedRow[];
  },
): Promise<boolean> {
  const columns = await getPlumIngestionRunsColumnPresence();
  const sets = [
    "status         = 'failed'",
    "error_text     = $2",
    "rows_attempted = COALESCE($3, rows_attempted)",
    "rows_upserted  = COALESCE($4, rows_upserted)",
    "rows_failed    = COALESCE($5, rows_failed)",
    "finished_at    = now()",
  ];
  const values: unknown[] = [
    runId,
    errorText.slice(0, 2000),
    counts?.rowsAttempted ?? null,
    counts?.rowsUpserted ?? null,
    counts?.rowsFailed ?? null,
  ];

  if (columns.failedRows) {
    values.push(
      details?.failedRows ? JSON.stringify(details.failedRows) : null,
    );
    sets.push(
      `failed_rows    = COALESCE($${values.length}::jsonb, failed_rows)`,
    );
  }
  if (columns.upsertedRows) {
    values.push(
      details?.upsertedRows ? JSON.stringify(details.upsertedRows) : null,
    );
    sets.push(
      `upserted_rows  = COALESCE($${values.length}::jsonb, upserted_rows)`,
    );
  }

  const result = await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET ${sets.join(",\n          ")}
      WHERE id = $1 ${details?.onlyWhileRunning ? "AND status = 'running' AND finished_at IS NULL" : ""}
    `,
    values,
  );
  return result.rowCount === 1;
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
 * Returns the rows that were actually inserted/updated.
 */
export type DbPlumDailySalesUpsertedRow = {
  store_id: number;
  business_date: string;
  trans_count: number;
  net_sales: string;
  gross_sales: string;
  tax: string;
  no_data: boolean;
  source: DbPosDailySalesSource;
};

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
    observedZeroCashRollup?: boolean;
    source: DbPosDailySalesSource;
  }>,
  activeRunId?: number,
  mode: "normal" | "mooyah_missing" = "normal",
): Promise<DbPlumDailySalesUpsertedRow[]> {
  if (rows.length === 0) return [];
  if (
    mode === "mooyah_missing" &&
    (activeRunId === undefined ||
      rows.some(
        (r) =>
          r.brandKey !== "mooyah" ||
          r.source !== "plum_pos" ||
          (r.noData &&
            !(
              r.observedZeroCashRollup === true &&
              r.transCount === 0 &&
              r.netSales === "0.00" &&
              r.grossSales === "0.00" &&
              r.tax === "0.00"
            )),
      ))
  )
    throw new Error(
      "A missing-only backfill requires an active MOOYAH run and verified Plum observations",
    );

  // Build a VALUES clause for batch upsert
  const values: unknown[] = [];
  const placeholders: string[] = [];
  let idx = 1;

  for (const r of rows) {
    placeholders.push(
      `($${idx}::text, $${idx + 1}::bigint, $${idx + 2}::date, $${idx + 3}::integer, $${idx + 4}::numeric, $${idx + 5}::numeric, $${idx + 6}::numeric, $${idx + 7}::timestamptz, $${idx + 8}::boolean, $${idx + 9}::text)`,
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

  // A timeout must win over a late host response. The row lock orders each batch
  // against the timeout update, including runs dequeued by a second backend worker.
  let runJoin = "";
  if (activeRunId !== undefined) {
    values.push(activeRunId);
    runJoin = `JOIN (
      SELECT brand_key FROM public.plum_ingestion_runs
      WHERE id = $${values.length} AND status = 'running' AND finished_at IS NULL
      FOR SHARE
    ) active_run ON active_run.brand_key = incoming.brand_key`;
  }
  const sql = `
    WITH incoming (
      brand_key,
      store_id,
      business_date,
      trans_count,
      net_sales,
      gross_sales,
      tax,
      scraped_at,
      no_data,
      source
    ) AS (
      VALUES ${placeholders.join(",\n             ")}
    )
    INSERT INTO plum_daily_store_sales
      (brand_key, store_id, business_date, trans_count,
       net_sales, gross_sales, tax, scraped_at, no_data, source)
    SELECT
      incoming.brand_key,
      incoming.store_id,
      incoming.business_date,
      incoming.trans_count,
      incoming.net_sales,
      incoming.gross_sales,
      incoming.tax,
      incoming.scraped_at,
      incoming.no_data,
      incoming.source
    FROM incoming
    ${runJoin}
    ${mode === "mooyah_missing" ? "JOIN public.mooyah_sales_reporting_stores rs ON rs.store_id=incoming.store_id JOIN public.stores s ON s.id=rs.store_id AND s.brand_key=incoming.brand_key" : ""}
    WHERE (
      incoming.source = 'toast_pos'
      AND EXISTS (
        SELECT 1
        FROM public.pos_store_source_periods source_period
        WHERE source_period.brand_key = incoming.brand_key
          AND source_period.store_id = incoming.store_id
          AND source_period.source_system = 'toast_pos'
          AND source_period.enabled = true
          AND source_period.effective_start_date <= incoming.business_date
          AND (
            source_period.effective_end_date IS NULL
            OR source_period.effective_end_date >= incoming.business_date
          )
      )
    ) OR (
      incoming.source IN ('plum_pos', 'altametrics')
      AND NOT EXISTS (
        SELECT 1
        FROM public.pos_store_source_periods source_period
        WHERE source_period.brand_key = incoming.brand_key
          AND source_period.store_id = incoming.store_id
          AND source_period.source_system = 'toast_pos'
          AND source_period.enabled = true
          AND source_period.effective_start_date <= incoming.business_date
          AND (
            source_period.effective_end_date IS NULL
            OR source_period.effective_end_date >= incoming.business_date
          )
      )
    )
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
    -- The source-period filter above protects inserts. This conflict rule also
    -- keeps an Altametrics fallback from replacing an existing Plum row.
    WHERE (EXCLUDED.source = 'toast_pos'
       OR EXCLUDED.source = 'plum_pos'
       OR plum_daily_store_sales.source = 'altametrics')
    ${activeRunId === undefined ? "" : "AND EXCLUDED.scraped_at >= plum_daily_store_sales.scraped_at"}
    ${mode === "mooyah_missing" ? "AND plum_daily_store_sales.no_data AND plum_daily_store_sales.source='plum_pos' AND (plum_daily_store_sales.net_sales,plum_daily_store_sales.gross_sales,plum_daily_store_sales.tax,plum_daily_store_sales.trans_count) IS DISTINCT FROM (0::numeric,0::numeric,0::numeric,0)" : ""}
    RETURNING
      store_id,
      business_date::text AS business_date,
      trans_count,
      net_sales::text     AS net_sales,
      gross_sales::text   AS gross_sales,
      tax::text           AS tax,
      no_data,
      source
  `;

  const result = await pool.query<DbPlumDailySalesUpsertedRow>(sql, values);
  return result.rows;
}

/**
 * Upsert a batch of rows into plum_daily_store_labor.
 * Returns the rows that were actually inserted/updated.
 */
export type DbPlumDailyLaborUpsertedRow = {
  store_id: number;
  business_date: string;
  labor_hours: string;
  labor_cost: string;
  labor_pct_net_sales: string | null;
  guest_per_labor_hour: string | null;
  orders_per_labor_hour: string | null;
  no_data: boolean;
  source: "plum_pos" | "altametrics" | "toast_pos";
};

export async function upsertPlumDailyStoreLabor(
  rows: Array<{
    brandKey: string;
    storeId: number;
    businessDate: string;
    laborHours: string;
    laborCost: string;
    laborPctNetSales: string | null;
    guestPerLaborHour: string | null;
    ordersPerLaborHour: string | null;
    scrapedAt: Date;
    noData: boolean;
    source: "plum_pos" | "altametrics";
    rawPayload: string | null;
  }>,
): Promise<DbPlumDailyLaborUpsertedRow[]> {
  if (rows.length === 0) return [];

  const values: unknown[] = [];
  const placeholders: string[] = [];
  let idx = 1;

  for (const r of rows) {
    placeholders.push(
      `($${idx}, $${idx + 1}, $${idx + 2}::date, $${idx + 3}::numeric, $${idx + 4}::numeric, $${idx + 5}::numeric, $${idx + 6}::numeric, $${idx + 7}::numeric, $${idx + 8}::timestamptz, $${idx + 9}, $${idx + 10}, $${idx + 11}::jsonb)`,
    );
    values.push(
      r.brandKey,
      r.storeId,
      r.businessDate,
      r.laborHours,
      r.laborCost,
      r.laborPctNetSales,
      r.guestPerLaborHour,
      r.ordersPerLaborHour,
      r.scrapedAt,
      r.noData,
      r.source,
      r.rawPayload,
    );
    idx += 12;
  }

  const sql = `
    INSERT INTO plum_daily_store_labor
      (brand_key, store_id, business_date, labor_hours, labor_cost,
       labor_pct_net_sales, guest_per_labor_hour, orders_per_labor_hour,
       scraped_at, no_data, source, raw_payload)
    VALUES ${placeholders.join(",\n           ")}
    ON CONFLICT (brand_key, store_id, business_date)
    DO UPDATE SET
      labor_hours           = EXCLUDED.labor_hours,
      labor_cost            = EXCLUDED.labor_cost,
      labor_pct_net_sales   = EXCLUDED.labor_pct_net_sales,
      guest_per_labor_hour  = EXCLUDED.guest_per_labor_hour,
      orders_per_labor_hour = EXCLUDED.orders_per_labor_hour,
      scraped_at            = EXCLUDED.scraped_at,
      no_data               = EXCLUDED.no_data,
      source                = EXCLUDED.source,
      raw_payload           = COALESCE(EXCLUDED.raw_payload, plum_daily_store_labor.raw_payload),
      updated_at            = now()
    WHERE plum_daily_store_labor.no_data = true
       OR EXCLUDED.no_data = false
    RETURNING
      store_id,
      business_date::text          AS business_date,
      labor_hours::text            AS labor_hours,
      labor_cost::text             AS labor_cost,
      labor_pct_net_sales::text    AS labor_pct_net_sales,
      guest_per_labor_hour::text   AS guest_per_labor_hour,
      orders_per_labor_hour::text  AS orders_per_labor_hour,
      no_data,
      source
  `;

  const result = await pool.query<DbPlumDailyLaborUpsertedRow>(sql, values);
  return result.rows;
}

export type DbPlumHourlyLaborUpsertedRow = {
  store_id: number;
  business_date: string;
  hour_index: number;
  labor_hours: string;
  labor_cost: string;
  no_data: boolean;
  source: "plum_pos" | "altametrics";
};

export async function upsertPlumHourlyStoreLabor(
  rows: Array<{
    brandKey: string;
    storeId: number;
    businessDate: string;
    hourIndex: number;
    laborMinutes: string;
    laborHours: string;
    laborCost: string;
    salesCents: number;
    grossSalesCents: number;
    transCount: number;
    guestCount: number;
    itemCount: number;
    checkAvgCents: string | null;
    idealMinutes: string | null;
    idealHours: string | null;
    splh: string | null;
    scrapedAt: Date;
    noData: boolean;
    source: "plum_pos" | "altametrics";
    rawPayload: string | null;
  }>,
): Promise<DbPlumHourlyLaborUpsertedRow[]> {
  if (rows.length === 0) return [];

  const values: unknown[] = [];
  const placeholders: string[] = [];
  let idx = 1;

  for (const row of rows) {
    placeholders.push(
      `($${idx}, $${idx + 1}, $${idx + 2}::date, $${idx + 3}::smallint, $${idx + 4}::numeric, $${idx + 5}::numeric, $${idx + 6}::numeric, $${idx + 7}::integer, $${idx + 8}::integer, $${idx + 9}::integer, $${idx + 10}::integer, $${idx + 11}::integer, $${idx + 12}::numeric, $${idx + 13}::numeric, $${idx + 14}::numeric, $${idx + 15}::numeric, $${idx + 16}::timestamptz, $${idx + 17}, $${idx + 18}, $${idx + 19}::jsonb)`,
    );
    values.push(
      row.brandKey,
      row.storeId,
      row.businessDate,
      row.hourIndex,
      row.laborMinutes,
      row.laborHours,
      row.laborCost,
      row.salesCents,
      row.grossSalesCents,
      row.transCount,
      row.guestCount,
      row.itemCount,
      row.checkAvgCents,
      row.idealMinutes,
      row.idealHours,
      row.splh,
      row.scrapedAt,
      row.noData,
      row.source,
      row.rawPayload,
    );
    idx += 20;
  }

  const sql = `
    INSERT INTO plum_hourly_store_labor
      (brand_key, store_id, business_date, hour_index, labor_minutes,
       labor_hours, labor_cost, sales_cents, gross_sales_cents, trans_count,
       guest_count, item_count, check_avg_cents, ideal_minutes, ideal_hours,
       splh, scraped_at, no_data, source, raw_payload)
    VALUES ${placeholders.join(",\n           ")}
    ON CONFLICT (brand_key, store_id, business_date, hour_index)
    DO UPDATE SET
      labor_minutes     = EXCLUDED.labor_minutes,
      labor_hours       = EXCLUDED.labor_hours,
      labor_cost        = EXCLUDED.labor_cost,
      sales_cents       = EXCLUDED.sales_cents,
      gross_sales_cents = EXCLUDED.gross_sales_cents,
      trans_count       = EXCLUDED.trans_count,
      guest_count       = EXCLUDED.guest_count,
      item_count        = EXCLUDED.item_count,
      check_avg_cents   = EXCLUDED.check_avg_cents,
      ideal_minutes     = EXCLUDED.ideal_minutes,
      ideal_hours       = EXCLUDED.ideal_hours,
      splh              = EXCLUDED.splh,
      scraped_at        = EXCLUDED.scraped_at,
      no_data           = EXCLUDED.no_data,
      source            = EXCLUDED.source,
      raw_payload       = COALESCE(EXCLUDED.raw_payload, plum_hourly_store_labor.raw_payload),
      updated_at        = now()
    WHERE plum_hourly_store_labor.no_data = true
       OR EXCLUDED.no_data = false
    RETURNING
      store_id,
      business_date::text AS business_date,
      hour_index,
      labor_hours::text AS labor_hours,
      labor_cost::text AS labor_cost,
      no_data,
      source
  `;

  const result = await pool.query<DbPlumHourlyLaborUpsertedRow>(sql, values);
  return result.rows;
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

export type DbRustyAuthoritativeDailySalesTrafficRow = Omit<
  DbPlumDailySalesRow,
  "source"
> & {
  source: DbPosDailySalesSource;
  net_sales_source: DbPosDailySalesSource | "historical_override";
  traffic_source:
    | DbPosDailySalesSource
    | "historical_override"
    | "serving_fact_store_day";
  traffic_status: "complete" | "missing" | "no_data";
};

type DbRustyAuthoritativeDailySalesTrafficQueryRow = Omit<
  DbRustyAuthoritativeDailySalesTrafficRow,
  "trans_count" | "net_sales_source" | "traffic_source" | "traffic_status"
> & {
  canonical_trans_count: number | string;
  override_trans_count: number | string | null;
  net_sales_overridden: boolean;
  serving_check_count: number | string | null;
};

export type RustyDailyTrafficResolution = {
  traffic: number;
  trafficSource:
    | DbPosDailySalesSource
    | "historical_override"
    | "serving_fact_store_day";
  trafficStatus: "complete" | "missing" | "no_data";
};

function nonnegativeInteger(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.round(parsed);
}

function positiveMoney(value: unknown): boolean {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

/**
 * Resolve Rusty traffic without rewriting either source table. Canonical POS
 * traffic overrides win when present, followed by canonical POS traffic.
 * Serving check counts repair the remaining verified historical Plum gaps on
 * sales-bearing days. Missing traffic remains explicit so each consumer can
 * enforce the invariant within its own authorized store scope.
 */
export function resolveRustyDailyTraffic(input: {
  storeKey: string;
  businessDate: string;
  netSales: string | number;
  overrideTraffic?: string | number | null;
  canonicalTraffic: string | number;
  servingTraffic: string | number | null;
  canonicalSource: DbPosDailySalesSource;
  noData: boolean;
}): RustyDailyTrafficResolution {
  if (input.overrideTraffic !== null && input.overrideTraffic !== undefined) {
    return {
      traffic: nonnegativeInteger(input.overrideTraffic),
      trafficSource: "historical_override",
      trafficStatus: "complete",
    };
  }

  const canonicalTraffic = nonnegativeInteger(input.canonicalTraffic);
  if (input.noData) {
    return {
      traffic: 0,
      trafficSource: input.canonicalSource,
      trafficStatus: "no_data",
    };
  }

  if (canonicalTraffic > 0) {
    return {
      traffic: canonicalTraffic,
      trafficSource: input.canonicalSource,
      trafficStatus: "complete",
    };
  }

  const servingTraffic = nonnegativeInteger(input.servingTraffic);
  if (
    input.canonicalSource === "plum_pos" &&
    positiveMoney(input.netSales) &&
    servingTraffic > 0
  ) {
    return {
      traffic: servingTraffic,
      trafficSource: "serving_fact_store_day",
      trafficStatus: "complete",
    };
  }

  return {
    traffic: 0,
    trafficSource: input.canonicalSource,
    trafficStatus: positiveMoney(input.netSales) ? "missing" : "complete",
  };
}

/** Prevent a consumer from publishing a sales-bearing row with zero traffic. */
export function assertRustySalesRowsHaveTraffic(
  rows: Array<
    Pick<
      DbRustyAuthoritativeDailySalesTrafficRow,
      "store_key" | "business_date" | "net_sales" | "trans_count" | "no_data"
    >
  >,
): void {
  const missing = rows.find(
    (row) =>
      !row.no_data &&
      positiveMoney(row.net_sales) &&
      nonnegativeInteger(row.trans_count) === 0,
  );
  if (!missing) return;

  throw new Error(
    `Rusty store ${missing.store_key} has sales but no traffic on ${missing.business_date}`,
  );
}

/**
 * Sales row used as the denominator for the shared Plum labor report.
 *
 * Rusty keeps its existing direct-Plum denominator. Dunn uses its curated
 * daily serving table, whose source labels also include check fallbacks and
 * audited overrides.
 */
export type DbLaborReportDailySalesRow = Omit<DbPlumDailySalesRow, "source"> & {
  source: string;
};

type DbPlumDailySalesRawRow = Omit<DbPlumDailySalesRow, "store_id"> & {
  store_id: number | string;
};

/**
 * Row shape returned by getPlumDailyLaborForDates.
 */
export type DbPlumDailyLaborRow = {
  store_id: number;
  store_key: string;
  store_name: string;
  business_date: string;
  labor_hours: string;
  labor_cost: string;
  labor_pct_net_sales: string | null;
  guest_per_labor_hour: string | null;
  orders_per_labor_hour: string | null;
  no_data: boolean;
  source: "plum_pos" | "altametrics";
  scraped_at: Date;
};

type DbPlumDailyLaborRawRow = Omit<DbPlumDailyLaborRow, "store_id"> & {
  store_id: number | string;
};

function normalizeInternalStoreId(value: number | string): number {
  const storeId = Number(value);
  if (!Number.isSafeInteger(storeId) || storeId <= 0) {
    throw new Error(
      `Invalid internal store id returned by PostgreSQL: ${value}`,
    );
  }
  return storeId;
}

function normalizeDailySalesRow(
  row: DbPlumDailySalesRawRow,
): DbPlumDailySalesRow {
  return { ...row, store_id: normalizeInternalStoreId(row.store_id) };
}

function normalizeDailyLaborRow(
  row: DbPlumDailyLaborRawRow,
): DbPlumDailyLaborRow {
  return { ...row, store_id: normalizeInternalStoreId(row.store_id) };
}

export type DbPlumInvoiceLookupRow = {
  business_date: string;
  receive_date: string | null;
  store_id: number;
  store_key: string;
  store_id_num: number | null;
  store_name: string;
  invoice_pk: number;
  invoice_line_pk: number;
  invoice_num: string | null;
  sku_number: string | null;
  supplier_item_name: string | null;
  category: string | null;
  invoice_price: string;
  case_description: string | null;
  quantity: string;
  total_price: string;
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
    JOIN stores s ON s.id = p.store_id AND s.brand_key = p.brand_key
    WHERE p.brand_key = $1
      AND p.business_date >= $2::date
      AND p.business_date <= $3::date
      ${storeFilter}
    ORDER BY p.business_date, s.store_key
  `;

  const { rows } = await pool.query<DbPlumDailySalesRawRow>(sql, params);
  return rows.map(normalizeDailySalesRow);
}

/**
 * Fetch the brand-authoritative sales denominator for the Plum labor report.
 * Rusty intentionally retains the existing direct Plum source. Dunn must use
 * dunn_daily_store_sales so report corrections and check fallbacks are applied
 * consistently across Dunn reports.
 */
export async function getLaborReportDailySalesForDates(
  brandKey: "rusty_taco" | "dunn_brothers",
  startDate: string,
  endDate: string,
  storeIdNums?: number[],
): Promise<DbLaborReportDailySalesRow[]> {
  if (brandKey === "rusty_taco") {
    return getPlumDailySalesForDates(brandKey, startDate, endDate, storeIdNums);
  }

  const params: unknown[] = [startDate, endDate];
  let storeFilter = "";
  if (storeIdNums && storeIdNums.length > 0) {
    params.push(storeIdNums.map(String));
    storeFilter = `
      AND (
        s.store_key = ANY($3)
        OR COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') = ANY($3)
      )
    `;
  }

  const { rows } = await pool.query<DbPlumDailySalesRawRow>(
    `
      SELECT
        sales.store_id,
        s.store_key,
        sales.business_date::text AS business_date,
        sales.net_sales::text AS net_sales,
        sales.gross_sales::text AS gross_sales,
        sales.tax::text AS tax,
        sales.trans_count,
        false AS no_data,
        sales.net_sales_source AS source,
        sales.source_refreshed_at AS scraped_at
      FROM public.dunn_daily_store_sales sales
      JOIN public.stores s
        ON s.id = sales.store_id
       AND s.brand_key = sales.brand_key
      WHERE sales.brand_key = 'dunn_brothers'
        AND sales.business_date >= $1::date
        AND sales.business_date <= $2::date
        ${storeFilter}
      ORDER BY sales.business_date, s.store_key
    `,
    params,
  );

  return rows.map(normalizeDailySalesRow);
}

/**
 * Fetch the source-selected daily POS rows used by cross-POS reports.
 * This table combines Plum and Toast using pos_store_source_periods while
 * retaining the selected source for lineage.
 */
export async function getPosCanonicalDailySalesForDates(
  brandKey: string,
  startDate: string,
  endDate: string,
  storeIdNums?: number[],
): Promise<DbPlumDailySalesRow[]> {
  const params: unknown[] = [brandKey, startDate, endDate];
  let storeFilter = "";

  if (storeIdNums && storeIdNums.length > 0) {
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
      p.net_sales::text AS net_sales,
      p.gross_sales::text AS gross_sales,
      p.tax::text AS tax,
      p.trans_count,
      p.no_data,
      p.source_system AS source,
      p.source_scraped_at AS scraped_at
    FROM public.pos_daily_store_sales_canonical p
    JOIN public.stores s ON s.id = p.store_id AND s.brand_key = p.brand_key
    WHERE p.brand_key = $1
      AND p.business_date >= $2::date
      AND p.business_date <= $3::date
      ${storeFilter}
    ORDER BY p.business_date, s.store_key
  `;

  const { rows } = await pool.query<DbPlumDailySalesRawRow>(sql, params);
  return rows.map(normalizeDailySalesRow);
}

/**
 * Fetch Rusty's authoritative daily sales and traffic rows. Active historical
 * overrides replace only the metric they explicitly provide. Canonical POS
 * values remain the default, and a serving-layer check count fills a remaining
 * zero traffic value for a verified sales-bearing Plum gap.
 */
export async function getRustyAuthoritativeDailySalesTrafficForDates(
  startDate: string,
  endDate: string,
  storeIdNums?: number[],
): Promise<DbRustyAuthoritativeDailySalesTrafficRow[]> {
  const params: unknown[] = ["rusty_taco", startDate, endDate];
  let storeFilter = "";

  if (storeIdNums && storeIdNums.length > 0) {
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
      COALESCE(historical.net_sales, p.net_sales)::text AS net_sales,
      p.gross_sales::text AS gross_sales,
      p.tax::text AS tax,
      p.trans_count AS canonical_trans_count,
      historical.trans_count AS override_trans_count,
      (historical.net_sales IS NOT NULL) AS net_sales_overridden,
      serving.check_count AS serving_check_count,
      CASE
        WHEN historical.net_sales IS NOT NULL
          OR historical.trans_count IS NOT NULL
        THEN false
        ELSE p.no_data
      END AS no_data,
      p.source_system AS source,
      p.source_scraped_at AS scraped_at
    FROM public.pos_daily_store_sales_canonical p
    JOIN public.stores s
      ON s.id = p.store_id
     AND s.brand_key = p.brand_key
    LEFT JOIN public.rusty_daily_store_sales_overrides historical
      ON historical.brand_key = p.brand_key
     AND historical.store_id = p.store_id
     AND historical.business_date = p.business_date
     AND historical.active = true
    LEFT JOIN serving.fact_store_day serving
      ON serving.brand_key = p.brand_key
     AND serving.store_id = p.store_id
     AND serving.business_date = p.business_date
    WHERE p.brand_key = $1
      AND ${postgresAccessPredicate({ store: "p.store_id", date: "p.business_date" })}
      AND p.business_date >= $2::date
      AND p.business_date <= $3::date
      ${storeFilter}
    ORDER BY p.business_date, s.store_key
  `;

  const { rows } =
    await queryWithAccessScope<DbRustyAuthoritativeDailySalesTrafficQueryRow>(
      pool,
      "rusty_taco",
      sql,
      params,
    );

  return rows.map((row) => {
    const resolved = resolveRustyDailyTraffic({
      storeKey: row.store_key,
      businessDate: row.business_date,
      netSales: row.net_sales,
      overrideTraffic: row.override_trans_count,
      canonicalTraffic: row.canonical_trans_count,
      servingTraffic: row.serving_check_count,
      canonicalSource: row.source,
      noData: row.no_data,
    });

    return {
      store_id: row.store_id,
      store_key: row.store_key,
      business_date: row.business_date,
      net_sales: row.net_sales,
      gross_sales: row.gross_sales,
      tax: row.tax,
      trans_count: resolved.traffic,
      no_data: row.no_data,
      source: row.source,
      net_sales_source: row.net_sales_overridden
        ? "historical_override"
        : row.source,
      scraped_at: row.scraped_at,
      traffic_source: resolved.trafficSource,
      traffic_status: resolved.trafficStatus,
    };
  });
}

/**
 * Fetch plum_daily_store_labor rows for a brand, date range, and optional
 * set of store_key numeric IDs (e.g. [536, 3959, …]).
 */
export async function getPlumDailyLaborForDates(
  brandKey: string,
  startDate: string,
  endDate: string,
  storeIdNums?: number[],
): Promise<DbPlumDailyLaborRow[]> {
  const params: unknown[] = [brandKey, startDate, endDate];
  let storeFilter = "";

  if (storeIdNums && storeIdNums.length > 0) {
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
      COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name,
      p.business_date::text             AS business_date,
      p.labor_hours::text               AS labor_hours,
      p.labor_cost::text                AS labor_cost,
      p.labor_pct_net_sales::text       AS labor_pct_net_sales,
      p.guest_per_labor_hour::text      AS guest_per_labor_hour,
      p.orders_per_labor_hour::text     AS orders_per_labor_hour,
      p.no_data,
      p.source,
      p.scraped_at
    FROM plum_daily_store_labor p
    JOIN stores s ON s.id = p.store_id AND s.brand_key = p.brand_key
    WHERE p.brand_key = $1
      AND p.business_date >= $2::date
      AND p.business_date <= $3::date
      ${storeFilter}
    ORDER BY p.business_date, s.store_key
  `;

  const { rows } = await pool.query<DbPlumDailyLaborRawRow>(sql, params);
  return rows.map(normalizeDailyLaborRow);
}

export async function getPlumInvoiceItemsForDates(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  storeIdNums?: number[];
  q?: string | null;
  limit: number;
}): Promise<DbPlumInvoiceLookupRow[]> {
  const storeIdNums =
    input.storeIdNums?.filter((n) => Number.isFinite(n) && n > 0) ?? [];
  const q = (input.q ?? "").trim() || null;

  const sql = `
    SELECT
      i.business_date::text AS business_date,
      i.receive_date::text AS receive_date,
      i.store_id,
      st.store_key,
      CASE
        WHEN st.store_key ~ '^[0-9]+$'
          THEN COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int
        ELSE NULL
      END AS store_id_num,
      COALESCE(NULLIF(st.display_name, ''), st.store_key) AS store_name,
      i.invoice_pk,
      i.invoice_line_pk,
      i.invoice_num,
      i.sku_number,
      i.item_name AS supplier_item_name,
      i.cust_ing_catgry_name AS category,
      COALESCE(i.ui_item_price, 0)::text AS invoice_price,
      i.case_description,
      COALESCE(i.received_qnt, 0)::text AS quantity,
      COALESCE(i.total_price, 0)::text AS total_price
    FROM public.plum_daily_store_invoice_items i
    JOIN public.stores st
      ON st.id = i.store_id
    WHERE i.brand_key = $1
      AND i.business_date >= $2::date
      AND i.business_date <= $3::date
      AND i.no_data = false
      AND (
        cardinality($4::int[]) = 0
        OR (
          st.store_key ~ '^[0-9]+$'
          AND COALESCE(NULLIF(ltrim(st.store_key, '0'), ''), '0')::int = ANY($4::int[])
        )
      )
      AND (
        $5::text IS NULL
        OR COALESCE(i.invoice_num, '') ILIKE ('%' || $5 || '%')
        OR COALESCE(i.sku_number, '') ILIKE ('%' || $5 || '%')
        OR COALESCE(i.item_name, '') ILIKE ('%' || $5 || '%')
        OR COALESCE(i.cust_ing_catgry_name, '') ILIKE ('%' || $5 || '%')
      )
    ORDER BY
      i.business_date DESC,
      i.invoice_pk DESC,
      i.invoice_line_pk ASC
    LIMIT $6
  `;

  const { rows } = await pool.query<DbPlumInvoiceLookupRow>(sql, [
    input.brandKey,
    input.startDate,
    input.endDate,
    storeIdNums,
    q,
    input.limit,
  ]);
  return rows;
}
