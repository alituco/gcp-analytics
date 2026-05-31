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
  | "failed";

export type DbPlumIngestionRunSource = "plum_pos" | "altametrics";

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
  source: DbPlumIngestionRunSource;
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
  source_used: DbPlumIngestionRunSource;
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

function normalizeRunSource(value: unknown): DbPlumIngestionRunSource {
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
        source: normalizeRunSource(sourceRaw),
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
    source_used: normalizeRunSource(row.source_used),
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
  details?: {
    failedRows?: DbPlumIngestionRunFailedRow[];
    upsertedRows?: DbPlumIngestionRunUpsertedRow[];
  },
): Promise<void> {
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

  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET ${sets.join(",\n          ")}
      WHERE id = $1
    `,
    values,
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
  details?: {
    failedRows?: DbPlumIngestionRunFailedRow[];
    upsertedRows?: DbPlumIngestionRunUpsertedRow[];
  },
): Promise<void> {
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

  await pool.query(
    `
      UPDATE plum_ingestion_runs
      SET ${sets.join(",\n          ")}
      WHERE id = $1
    `,
    values,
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
  source: "plum_pos" | "altametrics";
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
    source: "plum_pos" | "altametrics";
  }>,
): Promise<DbPlumDailySalesUpsertedRow[]> {
  if (rows.length === 0) return [];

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
  source: "plum_pos" | "altametrics";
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
    JOIN stores s ON s.id = p.store_id
    WHERE p.brand_key = $1
      AND p.business_date >= $2::date
      AND p.business_date <= $3::date
      ${storeFilter}
    ORDER BY p.business_date, s.store_key
  `;

  const { rows } = await pool.query<DbPlumDailyLaborRow>(sql, params);
  return rows;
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
