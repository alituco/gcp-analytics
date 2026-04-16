import {
  createPlumIngestionRun,
  failTimedOutPlumInvoiceIngestionRuns,
  getPlumIngestionConfig,
  listPlumInvoiceIngestionRuns,
  listPlumIngestionRuns,
  upsertPlumIngestionConfig,
  type DbPlumInvoiceIngestionRun,
  type DbPlumIngestionRun,
} from "../../repositories/plumIngestion.repo";
import { executePlumIngestion } from "./plumIngestionExecutor.service";
import { runManualPlumInvoiceIngestion } from "../../scripts/backfill_plum_invoices";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";

const BRAND_KEY = "rusty_taco";
const TIME_LOCAL_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_TARGET_DATE = "2025-01-01";
const DEFAULT_INVOICE_RUN_TIMEOUT_MINUTES = 30;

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
  updatedAt: string | null;
};

export type RustyPlumIngestionRun = {
  id: number;
  triggerType: "manual" | "scheduled";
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
    scheduleTimeLocal: "03:30",
    scheduleTimezone: "America/Phoenix",
    updatedAt: null,
  };
}

function normalizeSettingsInput(raw: unknown): {
  enabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
} {
  const body =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  if (typeof body.enabled !== "boolean") {
    throw new RustyPlumIngestionValidationError("enabled must be a boolean");
  }

  const scheduleTimeLocal =
    typeof body.scheduleTimeLocal === "string"
      ? body.scheduleTimeLocal.trim()
      : "";
  if (!TIME_LOCAL_RE.test(scheduleTimeLocal)) {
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

  return {
    enabled: body.enabled,
    scheduleTimeLocal,
    scheduleTimezone,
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
    updatedByUserId: input.updatedByUserId,
  });

  return {
    brandKey: BRAND_KEY,
    enabled: config.enabled,
    scheduleTimeLocal: config.schedule_time_local,
    scheduleTimezone: config.schedule_timezone,
    updatedAt: config.updated_at?.toISOString?.() ?? null,
  };
}

export async function listRustyPlumIngestionRuns(
  limit: number,
): Promise<RustyPlumIngestionRun[]> {
  const rows = await listPlumIngestionRuns(BRAND_KEY, limit);
  return rows.map(mapRun);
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
