import { pool } from "../../config/db";
import { syncCogsItemSalesRange } from "../../scripts/sync_cogs_item_sales";
import { sendRustyFailureAlert } from "../rusty/rustyOpsAlert.service";
import { rebuildCogsFactForDateRange } from "./cogs.service";

const DEFAULT_BRAND_KEY = "rusty_taco";
const DEFAULT_ALERT_RECIPIENT = "aaltaraif@galacapitalpartners.com";
const MAX_TIMEOUT_MS = 2_147_000_000;

export type CogsSalesSyncSettings = {
  brandKey: string;
  scheduleEnabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  lookbackDays: number;
  alertRecipients: string[];
  updatedAt: string;
};

export type CogsSalesSyncRun = {
  id: number;
  brandKey: string;
  triggerType: "manual" | "scheduled" | "backfill";
  status: "pending" | "running" | "succeeded" | "failed";
  targetStartDate: string;
  targetEndDate: string;
  rawRows: number;
  parsedRows: number;
  upsertRows: number;
  affectedRows: number;
  requestedByEmail: string | null;
  errorText: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

type SettingsRow = {
  brand_key: string;
  schedule_enabled: boolean;
  schedule_time_local: string;
  schedule_timezone: string;
  lookback_days: number;
  alert_recipient_emails: string[];
  updated_at: Date;
};

type RunRow = {
  id: string | number;
  brand_key: string;
  trigger_type: CogsSalesSyncRun["triggerType"];
  status: CogsSalesSyncRun["status"];
  target_start_date: Date | string;
  target_end_date: Date | string;
  raw_rows: number;
  parsed_rows: number;
  upsert_rows: number;
  affected_rows: number;
  requested_by_email: string | null;
  error_text: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toDateOnly(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text.slice(0, 10);
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime())
    ? text.slice(0, 10)
    : parsed.toISOString().slice(0, 10);
}

function normalizeAlertRecipients(values: unknown): string[] {
  if (!Array.isArray(values)) {
    throw new Error("Failure alert recipients must be an array");
  }
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const raw of values) {
    const email = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (!email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(`Invalid failure alert recipient: ${email}`);
    }
    if (seen.has(email)) continue;
    seen.add(email);
    recipients.push(email);
  }
  if (recipients.length === 0) {
    throw new Error("At least one failure alert recipient is required");
  }
  return recipients;
}

function mapSettings(row: SettingsRow): CogsSalesSyncSettings {
  return {
    brandKey: row.brand_key,
    scheduleEnabled: row.schedule_enabled,
    scheduleTimeLocal: row.schedule_time_local,
    scheduleTimezone: row.schedule_timezone,
    lookbackDays: Number(row.lookback_days),
    alertRecipients:
      Array.isArray(row.alert_recipient_emails) &&
      row.alert_recipient_emails.length > 0
        ? row.alert_recipient_emails
        : [DEFAULT_ALERT_RECIPIENT],
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

function mapRun(row: RunRow): CogsSalesSyncRun {
  return {
    id: Number(row.id),
    brandKey: row.brand_key,
    triggerType: row.trigger_type,
    status: row.status,
    targetStartDate: toDateOnly(row.target_start_date),
    targetEndDate: toDateOnly(row.target_end_date),
    rawRows: Number(row.raw_rows),
    parsedRows: Number(row.parsed_rows),
    upsertRows: Number(row.upsert_rows),
    affectedRows: Number(row.affected_rows),
    requestedByEmail: row.requested_by_email,
    errorText: row.error_text,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
  };
}

function validateTimezone(timezone: string): string {
  const value = timezone.trim();
  new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
  return value;
}

function validateTime(value: string): string {
  const trimmed = value.trim();
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(trimmed)) {
    throw new Error("Schedule time must use HH:MM");
  }
  return trimmed;
}

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function addDays(ymd: string, deltaDays: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

function localDateTimeParts(now: Date, timezone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: Number(value("year")),
    month: Number(value("month")),
    day: Number(value("day")),
    hour: Number(value("hour")),
    minute: Number(value("minute")),
  };
}

function formatYmd(parts: { year: number; month: number; day: number }) {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0",
  )}-${String(parts.day).padStart(2, "0")}`;
}

function minutesUntilNextRun(
  settings: CogsSalesSyncSettings,
  now = new Date(),
): number {
  const parts = localDateTimeParts(now, settings.scheduleTimezone);
  const [targetHour, targetMinute] = settings.scheduleTimeLocal
    .split(":")
    .map(Number);
  const current = parts.hour * 60 + parts.minute;
  const target = targetHour * 60 + targetMinute;
  const delta = target - current;
  return delta > 0 ? delta : delta + 24 * 60;
}

function scheduledRange(settings: CogsSalesSyncSettings, now = new Date()) {
  const localToday = formatYmd(
    localDateTimeParts(now, settings.scheduleTimezone),
  );
  const endDate = addDays(localToday, -1);
  return {
    startDate: addDays(endDate, -(settings.lookbackDays - 1)),
    endDate,
  };
}

export async function getCogsSalesSyncSettings(
  brandKey = DEFAULT_BRAND_KEY,
): Promise<CogsSalesSyncSettings> {
  const { rows } = await pool.query<SettingsRow>(
    `
      SELECT
        brand_key,
        schedule_enabled,
        schedule_time_local,
        schedule_timezone,
        lookback_days,
        alert_recipient_emails,
        updated_at
      FROM public.cogs_sales_sync_settings
      WHERE brand_key = $1
    `,
    [brandKey],
  );
  if (!rows[0]) {
    throw new Error(`COGS sync settings not found for ${brandKey}`);
  }
  return mapSettings(rows[0]);
}

export async function saveCogsSalesSyncSettings(input: {
  brandKey: string;
  scheduleEnabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  lookbackDays: number;
  alertRecipients: string[];
  updatedByUserId: number;
}): Promise<CogsSalesSyncSettings> {
  const scheduleTimeLocal = validateTime(input.scheduleTimeLocal);
  const scheduleTimezone = validateTimezone(input.scheduleTimezone);
  const lookbackDays = Math.trunc(input.lookbackDays);
  if (lookbackDays < 1 || lookbackDays > 90) {
    throw new Error("Lookback days must be between 1 and 90");
  }
  const alertRecipients = normalizeAlertRecipients(input.alertRecipients);

  const { rows } = await pool.query<SettingsRow>(
    `
      INSERT INTO public.cogs_sales_sync_settings (
        brand_key,
        schedule_enabled,
        schedule_time_local,
        schedule_timezone,
        lookback_days,
        alert_recipient_emails,
        updated_by_user_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (brand_key) DO UPDATE SET
        schedule_enabled = EXCLUDED.schedule_enabled,
        schedule_time_local = EXCLUDED.schedule_time_local,
        schedule_timezone = EXCLUDED.schedule_timezone,
        lookback_days = EXCLUDED.lookback_days,
        alert_recipient_emails = EXCLUDED.alert_recipient_emails,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = now()
      RETURNING
        brand_key,
        schedule_enabled,
        schedule_time_local,
        schedule_timezone,
        lookback_days,
        alert_recipient_emails,
        updated_at
    `,
    [
      input.brandKey,
      input.scheduleEnabled,
      scheduleTimeLocal,
      scheduleTimezone,
      lookbackDays,
      alertRecipients,
      input.updatedByUserId,
    ],
  );
  return mapSettings(rows[0]);
}

async function listRecentRuns(
  brandKey: string,
  limit = 10,
): Promise<CogsSalesSyncRun[]> {
  const { rows } = await pool.query<RunRow>(
    `
      SELECT *
      FROM public.cogs_sales_sync_runs
      WHERE brand_key = $1
      ORDER BY created_at DESC
      LIMIT $2
    `,
    [brandKey, limit],
  );
  return rows.map(mapRun);
}

export async function getCogsSalesSyncDashboard(brandKey: string) {
  const [settings, runsResult, coverageResult] = await Promise.all([
    getCogsSalesSyncSettings(brandKey),
    listRecentRuns(brandKey),
    pool.query<{
      min_business_date: string | null;
      max_business_date: string | null;
      last_loaded_at: Date | null;
      fact_rows: string;
      stores: number;
    }>(
      `
        SELECT
          MIN(business_date)::text AS min_business_date,
          MAX(business_date)::text AS max_business_date,
          MAX(loaded_at) AS last_loaded_at,
          COUNT(*)::text AS fact_rows,
          COUNT(DISTINCT store_id)::int AS stores
        FROM serving.fact_store_day_item_sales
        WHERE brand_key = $1
      `,
      [brandKey],
    ),
  ]);
  const coverage = coverageResult.rows[0];
  const nextRunAt = settings.scheduleEnabled
    ? new Date(
        Date.now() + minutesUntilNextRun(settings) * 60_000,
      ).toISOString()
    : null;

  return {
    settings,
    nextRunAt,
    coverage: {
      minBusinessDate: coverage?.min_business_date ?? null,
      maxBusinessDate: coverage?.max_business_date ?? null,
      lastLoadedAt: toIso(coverage?.last_loaded_at ?? null),
      factRows: Number(coverage?.fact_rows ?? 0),
      stores: Number(coverage?.stores ?? 0),
    },
    activeRun:
      runsResult.find(
        (run) => run.status === "pending" || run.status === "running",
      ) ?? null,
    recentRuns: runsResult,
  };
}

async function executeRun(run: CogsSalesSyncRun): Promise<void> {
  try {
    await pool.query(
      `
        UPDATE public.cogs_sales_sync_runs
        SET status = 'running',
            started_at = now()
        WHERE id = $1
      `,
      [run.id],
    );
    const result = await syncCogsItemSalesRange({
      startDate: run.targetStartDate,
      endDate: run.targetEndDate,
    });
    await rebuildCogsFactForDateRange({
      brandKey: run.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: run.targetStartDate,
      endDate: run.targetEndDate,
    });
    await pool.query(
      `
        UPDATE public.cogs_sales_sync_runs
        SET status = 'succeeded',
            raw_rows = $2,
            parsed_rows = $3,
            upsert_rows = $4,
            affected_rows = $5,
            finished_at = now()
        WHERE id = $1
      `,
      [
        run.id,
        result.rawRows,
        result.parsedRows,
        result.upsertRows,
        result.affectedRows,
      ],
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await pool.query(
      `
        UPDATE public.cogs_sales_sync_runs
        SET status = 'failed',
            error_text = $2,
            finished_at = now()
        WHERE id = $1
      `,
      [run.id, detail.slice(0, 4000)],
    );
    console.error(`[cogs-sync] run ${run.id} failed`, detail);
    try {
      const settings = await getCogsSalesSyncSettings(run.brandKey);
      await sendRustyFailureAlert({
        source: "cogs_sales_sync",
        summary: `${run.brandKey} COGS sync failed`,
        detail,
        recipients: settings.alertRecipients,
        dedupeKey: `cogs_sales_sync_failed:${run.id}`,
        metadata: {
          runId: run.id,
          triggerType: run.triggerType,
          startDate: run.targetStartDate,
          endDate: run.targetEndDate,
        },
      });
    } catch (alertError) {
      console.error(
        `[cogs-sync] run ${run.id} failure alert could not be sent`,
        alertError,
      );
    }
  } finally {
    void refreshCogsSalesSyncScheduler("run_complete");
  }
}

export async function enqueueCogsSalesSync(input: {
  brandKey: string;
  triggerType: CogsSalesSyncRun["triggerType"];
  startDate: string;
  endDate: string;
  requestedByUserId?: number | null;
  requestedByEmail?: string | null;
}): Promise<CogsSalesSyncRun> {
  if (
    !isYmd(input.startDate) ||
    !isYmd(input.endDate) ||
    input.startDate > input.endDate
  ) {
    throw new Error("Invalid COGS sync date range");
  }

  let row: RunRow;
  try {
    const result = await pool.query<RunRow>(
      `
        INSERT INTO public.cogs_sales_sync_runs (
          brand_key,
          trigger_type,
          status,
          target_start_date,
          target_end_date,
          requested_by_user_id,
          requested_by_email
        )
        VALUES ($1, $2, 'pending', $3::date, $4::date, $5, $6)
        RETURNING *
      `,
      [
        input.brandKey,
        input.triggerType,
        input.startDate,
        input.endDate,
        input.requestedByUserId ?? null,
        input.requestedByEmail ?? null,
      ],
    );
    row = result.rows[0];
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      throw new Error("A COGS sync is already running for this brand");
    }
    throw error;
  }

  const run = mapRun(row);
  setImmediate(() => {
    void executeRun(run);
  });
  return run;
}

let dueTimer: NodeJS.Timeout | null = null;
let refreshInProgress = false;

function schedulerEnabledByEnv(): boolean {
  const configured = process.env.COGS_SYNC_SCHEDULER_ENABLED;
  if (configured !== undefined) {
    return !["false", "0", "no"].includes(configured.trim().toLowerCase());
  }
  return process.env.NODE_ENV === "production";
}

function clearDueTimer(): void {
  if (!dueTimer) return;
  clearTimeout(dueTimer);
  dueTimer = null;
}

async function runScheduledSync(): Promise<void> {
  dueTimer = null;
  const settings = await getCogsSalesSyncSettings();
  if (!settings.scheduleEnabled) return;
  const range = scheduledRange(settings);
  try {
    await enqueueCogsSalesSync({
      brandKey: settings.brandKey,
      triggerType: "scheduled",
      ...range,
    });
  } catch (error) {
    console.error("[cogs-sync/scheduler] scheduled run skipped", error);
    const detail = error instanceof Error ? error.message : String(error);
    await sendRustyFailureAlert({
      source: "cogs_sales_sync_scheduler",
      summary: `${settings.brandKey} scheduled COGS sync could not start`,
      detail,
      recipients: settings.alertRecipients,
      dedupeKey: `cogs_sales_sync_scheduler_start:${range.endDate}`,
      metadata: range,
    });
  }
}

export async function refreshCogsSalesSyncScheduler(
  reason = "manual",
): Promise<void> {
  if (refreshInProgress) return;
  refreshInProgress = true;
  try {
    clearDueTimer();
    if (!schedulerEnabledByEnv()) return;
    const settings = await getCogsSalesSyncSettings();
    if (!settings.scheduleEnabled) return;
    const delayMs = minutesUntilNextRun(settings) * 60_000;
    const boundedDelay = Math.min(delayMs, MAX_TIMEOUT_MS);
    dueTimer = setTimeout(() => {
      if (delayMs > MAX_TIMEOUT_MS) {
        void refreshCogsSalesSyncScheduler("long_delay");
        return;
      }
      void runScheduledSync();
    }, boundedDelay);
    console.log(
      `[cogs-sync/scheduler] refreshed reason=${reason} next_run=${new Date(
        Date.now() + delayMs,
      ).toISOString()}`,
    );
  } catch (error) {
    console.error("[cogs-sync/scheduler] refresh failed", error);
    const detail = error instanceof Error ? error.message : String(error);
    await sendRustyFailureAlert({
      source: "cogs_sales_sync_scheduler",
      summary: "COGS scheduler refresh failed",
      detail,
      recipients: [DEFAULT_ALERT_RECIPIENT],
      dedupeKey: "cogs_sales_sync_scheduler_refresh",
    });
  } finally {
    refreshInProgress = false;
  }
}

export function startCogsSalesSyncScheduler(): void {
  if (!schedulerEnabledByEnv()) {
    console.log("[cogs-sync/scheduler] disabled by environment");
    return;
  }
  void pool.query(
    `
      UPDATE public.cogs_sales_sync_runs
      SET status = 'failed',
          error_text = COALESCE(error_text, 'Backend restarted during sync'),
          finished_at = now()
      WHERE status IN ('pending', 'running')
        AND created_at < now() - interval '6 hours'
    `,
  );
  void refreshCogsSalesSyncScheduler("startup");
}
