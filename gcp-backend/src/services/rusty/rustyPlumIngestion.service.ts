import {
  createPlumIngestionRun,
  failTimedOutPlumInvoiceIngestionRuns,
  getPlumIngestionConfig,
  listPlumIngestionSalesAnomalies,
  listPlumInvoiceIngestionRuns,
  listPlumIngestionRuns,
  resolvePlumIngestionSalesAnomaly,
  upsertPlumIngestionConfig,
  type DbPlumInvoiceIngestionRun,
  type DbPlumIngestionRun,
  type DbPlumIngestionSalesAnomaly,
} from "../../repositories/plumIngestion.repo";
import { executePlumIngestion } from "./plumIngestionExecutor.service";
import { runManualPlumInvoiceIngestion } from "../../scripts/backfill_plum_invoices";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";

const BRAND_KEY = "rusty_taco";
const TIME_LOCAL_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_TARGET_DATE = "2025-01-01";
const DEFAULT_INVOICE_RUN_TIMEOUT_MINUTES = 30;
const DEFAULT_SALES_ANOMALY_LOOKBACK_DAYS = 14;

export class RustyPlumIngestionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RustyPlumIngestionValidationError";
  }
}

export type RustyPlumIngestionSettings = {
  brandKey: string;
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  dryRunEnabled: boolean;
  dryRunTimesLocal: string[];
  primaryIngestionTimeLocal: string;
  refreshIngestionTimeLocal: string;
  alertRecipients: string[];
  updatedAt: string | null;
};

export type RustyPlumIngestionRun = {
  id: number;
  triggerType: "manual" | "scheduled" | "dry_run";
  targetBusiDate: string;
  status: "pending" | "running" | "succeeded" | "failed";
  sourceUsed: "plum_pos" | "altametrics";
  rowsAttempted: number;
  rowsUpserted: number;
  rowsFailed: number;
  failedRows: Array<{
    storeKey: string;
    reason: string;
  }>;
  upsertedRows: Array<{
    storeId: number;
    storeKey: string;
    businessDate: string;
    transCount: number;
    netSales: string;
    grossSales: string;
    tax: string;
    noData: boolean;
    source: "plum_pos" | "altametrics";
  }>;
  errorText: string | null;
  requestedByEmail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RustyPlumIngestionSalesAnomaly = {
  id: number;
  brandKey: string;
  runId: number | null;
  storeId: number;
  storeKey: string;
  storeName: string;
  businessDate: string;
  anomalyType: "closed_store_sales";
  source: "plum_pos" | "altametrics";
  transCount: number;
  netSales: string;
  grossSales: string;
  tax: string;
  noData: boolean;
  message: string;
  status: "open" | "reviewed" | "resolved" | "ignored";
  detectedAt: string;
  updatedAt: string;
  resolvedAt: string | null;
};

export type RustyPlumInvoiceIngestionRun = {
  id: number;
  triggerType: "manual" | "scheduled" | "backfill";
  targetStartDate: string;
  targetEndDate: string;
  status: "pending" | "running" | "succeeded" | "failed";
  sourceUsed: "plum_pos" | "altametrics";
  rowsAttempted: number;
  rowsUpserted: number;
  rowsFailed: number;
  failedRows: Array<{
    ssPK: number | null;
    storeKey: string;
    reason: string;
    statusCode: number | null;
    hostUsed: string | null;
    detail: string | null;
  }>;
  upsertedRows: Array<{
    ssPK: number;
    storeKey: string;
    invoices: number;
    items: number;
    suppliers: number;
    hostUsed: string | null;
  }>;
  errorText: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

function defaultSettings(): RustyPlumIngestionSettings {
  return {
    brandKey: BRAND_KEY,
    enabled: false,
    scheduleTimeLocal: "01:00",
    scheduleTimezone: "America/Los_Angeles",
    dryRunEnabled: true,
    dryRunTimesLocal: ["17:00", "20:00", "23:00"],
    primaryIngestionTimeLocal: "01:00",
    refreshIngestionTimeLocal: "03:00",
    alertRecipients: [],
    updatedAt: null,
  };
}

function normalizeSettingsInput(raw: unknown): {
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  dryRunEnabled: boolean;
  dryRunTimesLocal: string[];
  primaryIngestionTimeLocal: string;
  refreshIngestionTimeLocal: string;
  alertRecipients: string[];
} {
  const body =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  if (typeof body.enabled !== "boolean") {
    throw new RustyPlumIngestionValidationError("enabled must be a boolean");
  }

  const fallback = defaultSettings();
  const primaryIngestionTimeLocal =
    typeof body.primaryIngestionTimeLocal === "string"
      ? body.primaryIngestionTimeLocal.trim()
      : typeof body.scheduleTimeLocal === "string"
        ? body.scheduleTimeLocal.trim()
        : "";
  if (!TIME_LOCAL_RE.test(primaryIngestionTimeLocal)) {
    throw new RustyPlumIngestionValidationError(
      "primaryIngestionTimeLocal must be HH:mm (24-hour)",
    );
  }

  const refreshIngestionTimeLocal =
    typeof body.refreshIngestionTimeLocal === "string"
      ? body.refreshIngestionTimeLocal.trim()
      : fallback.refreshIngestionTimeLocal;
  if (!TIME_LOCAL_RE.test(refreshIngestionTimeLocal)) {
    throw new RustyPlumIngestionValidationError(
      "refreshIngestionTimeLocal must be HH:mm (24-hour)",
    );
  }

  const legacyScheduleTimeLocal =
    typeof body.scheduleTimeLocal === "string"
      ? body.scheduleTimeLocal.trim()
      : primaryIngestionTimeLocal;
  if (!TIME_LOCAL_RE.test(legacyScheduleTimeLocal)) {
    throw new RustyPlumIngestionValidationError(
      "scheduleTimeLocal must be HH:mm (24-hour)",
    );
  }

  const scheduleTimezone =
    typeof body.scheduleTimezone === "string"
      ? body.scheduleTimezone.trim()
      : "";
  if (!scheduleTimezone) {
    throw new RustyPlumIngestionValidationError("scheduleTimezone is required");
  }

  const dryRunEnabled =
    typeof body.dryRunEnabled === "boolean"
      ? body.dryRunEnabled
      : fallback.dryRunEnabled;

  const rawDryRunTimes = Array.isArray(body.dryRunTimesLocal)
    ? body.dryRunTimesLocal
    : fallback.dryRunTimesLocal;
  const seenTimes = new Set<string>();
  const dryRunTimesLocal: string[] = [];
  for (const rawTime of rawDryRunTimes) {
    const time = String(rawTime ?? "").trim();
    if (!time) continue;
    if (!TIME_LOCAL_RE.test(time)) {
      throw new RustyPlumIngestionValidationError(
        "dryRunTimesLocal entries must be HH:mm (24-hour)",
      );
    }
    if (seenTimes.has(time)) continue;
    seenTimes.add(time);
    dryRunTimesLocal.push(time);
  }

  const rawRecipients = Array.isArray(body.alertRecipients)
    ? body.alertRecipients
    : [];
  const seenRecipients = new Set<string>();
  const alertRecipients: string[] = [];
  for (const rawRecipient of rawRecipients) {
    const email = String(rawRecipient ?? "")
      .trim()
      .toLowerCase();
    if (!email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new RustyPlumIngestionValidationError(
        `invalid alert recipient email: ${email}`,
      );
    }
    if (seenRecipients.has(email)) continue;
    seenRecipients.add(email);
    alertRecipients.push(email);
  }

  return {
    enabled: body.enabled,
    scheduleTimeLocal: primaryIngestionTimeLocal,
    scheduleTimezone,
    dryRunEnabled,
    dryRunTimesLocal,
    primaryIngestionTimeLocal,
    refreshIngestionTimeLocal,
    alertRecipients,
  };
}

function assertYmd(value: string): void {
  if (!YMD_RE.test(value)) {
    throw new RustyPlumIngestionValidationError(
      "targetDate must be YYYY-MM-DD",
    );
  }

  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new RustyPlumIngestionValidationError(
      "targetDate must be YYYY-MM-DD",
    );
  }

  if (value < MIN_TARGET_DATE) {
    throw new RustyPlumIngestionValidationError(
      `targetDate must be on or after ${MIN_TARGET_DATE}`,
    );
  }
}

function mapRun(row: DbPlumIngestionRun): RustyPlumIngestionRun {
  return {
    id: row.id,
    triggerType: row.trigger_type,
    targetBusiDate: row.target_busi_date,
    status: row.status,
    sourceUsed: row.source_used,
    rowsAttempted: row.rows_attempted,
    rowsUpserted: row.rows_upserted,
    rowsFailed: row.rows_failed,
    failedRows: row.failed_rows,
    upsertedRows: row.upserted_rows,
    errorText: row.error_text,
    requestedByEmail: row.requested_by_email,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString?.() ?? null,
    finishedAt: row.finished_at?.toISOString?.() ?? null,
  };
}

function mapSalesAnomaly(
  row: DbPlumIngestionSalesAnomaly,
): RustyPlumIngestionSalesAnomaly {
  return {
    id: row.id,
    brandKey: row.brand_key,
    runId: row.run_id,
    storeId: row.store_id,
    storeKey: row.store_key,
    storeName: row.store_name,
    businessDate: row.business_date,
    anomalyType: row.anomaly_type,
    source: row.source,
    transCount: row.trans_count,
    netSales: row.net_sales,
    grossSales: row.gross_sales,
    tax: row.tax,
    noData: row.no_data,
    message: row.message,
    status: row.status,
    detectedAt: row.detected_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString?.() ?? null,
  };
}

function mapInvoiceRun(
  row: DbPlumInvoiceIngestionRun,
): RustyPlumInvoiceIngestionRun {
  return {
    id: row.id,
    triggerType: row.trigger_type,
    targetStartDate: row.target_start_date,
    targetEndDate: row.target_end_date,
    status: row.status,
    sourceUsed: row.source_used,
    rowsAttempted: row.rows_attempted,
    rowsUpserted: row.rows_upserted,
    rowsFailed: row.rows_failed,
    failedRows: row.failed_rows,
    upsertedRows: row.upserted_rows,
    errorText: row.error_text,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString?.() ?? null,
    finishedAt: row.finished_at?.toISOString?.() ?? null,
  };
}

export async function getRustyPlumIngestionSettings(): Promise<RustyPlumIngestionSettings> {
  const config = await getPlumIngestionConfig(BRAND_KEY);
  if (!config) return defaultSettings();

  return {
    brandKey: BRAND_KEY,
    enabled: config.enabled,
    scheduleTimeLocal: config.schedule_time_local,
    scheduleTimezone: config.schedule_timezone,
    dryRunEnabled: config.dry_run_enabled,
    dryRunTimesLocal: config.dry_run_times_local,
    primaryIngestionTimeLocal: config.primary_ingestion_time_local,
    refreshIngestionTimeLocal: config.refresh_ingestion_time_local,
    alertRecipients: config.alert_recipients,
    updatedAt: config.updated_at?.toISOString?.() ?? null,
  };
}

export async function saveRustyPlumIngestionSettings(input: {
  rawBody: unknown;
  updatedByUserId: number | null;
}): Promise<RustyPlumIngestionSettings> {
  const normalized = normalizeSettingsInput(input.rawBody);
  const config = await upsertPlumIngestionConfig({
    brandKey: BRAND_KEY,
    enabled: normalized.enabled,
    scheduleTimeLocal: normalized.scheduleTimeLocal,
    scheduleTimezone: normalized.scheduleTimezone,
    dryRunEnabled: normalized.dryRunEnabled,
    dryRunTimesLocal: normalized.dryRunTimesLocal,
    primaryIngestionTimeLocal: normalized.primaryIngestionTimeLocal,
    refreshIngestionTimeLocal: normalized.refreshIngestionTimeLocal,
    alertRecipients: normalized.alertRecipients,
    updatedByUserId: input.updatedByUserId,
  });

  return {
    brandKey: BRAND_KEY,
    enabled: config.enabled,
    scheduleTimeLocal: config.schedule_time_local,
    scheduleTimezone: config.schedule_timezone,
    dryRunEnabled: config.dry_run_enabled,
    dryRunTimesLocal: config.dry_run_times_local,
    primaryIngestionTimeLocal: config.primary_ingestion_time_local,
    refreshIngestionTimeLocal: config.refresh_ingestion_time_local,
    alertRecipients: config.alert_recipients,
    updatedAt: config.updated_at?.toISOString?.() ?? null,
  };
}

export async function listRustyPlumIngestionRuns(
  limit: number,
  triggerType?: "manual" | "scheduled" | "dry_run",
): Promise<RustyPlumIngestionRun[]> {
  const rows = await listPlumIngestionRuns(BRAND_KEY, limit, triggerType);
  return rows.map(mapRun);
}

export async function listRustyPlumIngestionSalesAnomalies(
  limit: number,
): Promise<RustyPlumIngestionSalesAnomaly[]> {
  const rows = await listPlumIngestionSalesAnomalies(BRAND_KEY, limit, {
    businessDateLookbackDays: DEFAULT_SALES_ANOMALY_LOOKBACK_DAYS,
    onlyUnresolved: true,
  });
  return rows.map(mapSalesAnomaly);
}

export async function resolveRustyPlumIngestionSalesAnomaly(
  anomalyId: number,
): Promise<RustyPlumIngestionSalesAnomaly | null> {
  if (!Number.isInteger(anomalyId) || anomalyId <= 0) {
    throw new RustyPlumIngestionValidationError(
      "anomaly id must be a positive integer",
    );
  }

  const row = await resolvePlumIngestionSalesAnomaly(BRAND_KEY, anomalyId);
  return row ? mapSalesAnomaly(row) : null;
}

export async function listRustyPlumInvoiceIngestionRuns(
  limit: number,
): Promise<RustyPlumInvoiceIngestionRun[]> {
  const timeoutMinutesRaw = Number.parseInt(
    String(
      process.env.PLUM_INVOICE_INGESTION_RUN_TIMEOUT_MINUTES ??
        DEFAULT_INVOICE_RUN_TIMEOUT_MINUTES,
    ),
    10,
  );
  const timeoutMinutes =
    Number.isFinite(timeoutMinutesRaw) && timeoutMinutesRaw > 0
      ? timeoutMinutesRaw
      : DEFAULT_INVOICE_RUN_TIMEOUT_MINUTES;

  const timedOutCount = await failTimedOutPlumInvoiceIngestionRuns({
    brandKey: BRAND_KEY,
    timeoutMinutes,
  });
  if (timedOutCount > 0) {
    console.warn(
      `[plum-ingestion] auto-failed timed-out invoice run(s) count=${timedOutCount} timeout_minutes=${timeoutMinutes}`,
    );
    await sendRustyFailureAlert({
      source: "plum_invoice_ingestion_timeout",
      summary: "Invoice ingestion run(s) auto-failed by timeout",
      metadata: {
        timedOutCount,
        timeoutMinutes,
      },
      dedupeKey: `plum_invoice_ingestion_timeout:${timedOutCount}:${timeoutMinutes}`,
    });
  }

  const rows = await listPlumInvoiceIngestionRuns(BRAND_KEY, limit);
  return rows.map(mapInvoiceRun);
}

export async function queueRustyPlumManualIngestion(input: {
  targetDate: string;
  requestedByUserId: number | null;
}): Promise<RustyPlumIngestionRun> {
  const targetDate = String(input.targetDate ?? "").trim();
  assertYmd(targetDate);

  const row = await createPlumIngestionRun({
    brandKey: BRAND_KEY,
    triggerType: "manual",
    targetBusiDate: targetDate,
    requestedByUserId: input.requestedByUserId,
  });

  // Fire-and-forget: kick off sales/labor first, then invoices for same date.
  // The frontend polls /ingestion-runs to see progress.
  void (async () => {
    try {
      await executePlumIngestion(row.id, targetDate);
    } catch (err) {
      console.error(
        `[plum-ingestion] background sales/labor execution failed for run=${row.id}:`,
        err,
      );
      const detail = err instanceof Error ? err.message : String(err);
      await sendRustyFailureAlert({
        source: "plum_ingestion_manual_sales_labor",
        summary: "Manual sales/labor execution threw unexpectedly",
        detail,
        metadata: {
          runId: row.id,
          targetDate,
        },
        dedupeKey: `plum_ingestion_manual_sales_labor:${row.id}:${targetDate}`,
      });
    }

    try {
      await runManualPlumInvoiceIngestion(targetDate);
    } catch (err) {
      console.error(
        `[plum-ingestion] background invoice execution failed for target_date=${targetDate}:`,
        err,
      );
      const detail = err instanceof Error ? err.message : String(err);
      await sendRustyFailureAlert({
        source: "plum_ingestion_manual_invoice",
        summary: "Manual invoice execution threw",
        detail,
        metadata: {
          targetDate,
        },
        dedupeKey: `plum_ingestion_manual_invoice:${targetDate}`,
      });
    }
  })();

  return mapRun(row);
}
