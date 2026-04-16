/**
 * Plum ingestion scheduler — fires a scheduled ingestion run once per day
 * at the configured time/timezone.
 *
 * Uses the same plum_ingestion_configs table that the settings UI writes to.
 * Separate from the email report scheduler (rustyPlumManualSend.service.ts).
 *
 * Design:
 *   - Runs on a setInterval (default 30s).
 *   - Each tick: read config, convert current wall-clock to config timezone,
 *     check if hour:minute matches, compute yesterday's date as the target,
 *     then create + execute.
 *   - In-memory minute key prevents double-fire within the same minute.
 */

import {
  createPlumIngestionRun,
  getPlumIngestionConfig,
} from "../../repositories/plumIngestion.repo";
import { executePlumIngestion } from "./plumIngestionExecutor.service";
import { runScheduledPlumInvoiceIngestion } from "../../scripts/backfill_plum_invoices";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";

const BRAND_KEY = "rusty_taco";
const LOG_PREFIX = "[plum-ingestion-scheduler]";
const DEFAULT_INVOICE_DELAY_MS = 5 * 60 * 1000;

// ── helpers ─────────────────────────────────────────────────────────────────

function getNowPartsInTimezone(
  now: Date,
  timezone: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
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
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";

  return {
    year: Number.parseInt(pick("year"), 10),
    month: Number.parseInt(pick("month"), 10),
    day: Number.parseInt(pick("day"), 10),
    hour: Number.parseInt(pick("hour"), 10),
    minute: Number.parseInt(pick("minute"), 10),
  };
}

function formatYmd(p: { year: number; month: number; day: number }): string {
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function previousDateYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function parseHhmm(value: string): { hour: number; minute: number } | null {
  const m = value.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number.parseInt(m[1], 10);
  const minute = Number.parseInt(m[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function formatLocalTick(parts: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function minutesUntilNextScheduleTime(
  scheduleTime: { hour: number; minute: number },
  nowParts: { hour: number; minute: number },
): number {
  const nowMinuteOfDay = nowParts.hour * 60 + nowParts.minute;
  const targetMinuteOfDay = scheduleTime.hour * 60 + scheduleTime.minute;
  if (targetMinuteOfDay >= nowMinuteOfDay) {
    return targetMinuteOfDay - nowMinuteOfDay;
  }
  return 24 * 60 - (nowMinuteOfDay - targetMinuteOfDay);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// ── scheduler tick ──────────────────────────────────────────────────────────

let lastFiredMinuteKey: string | null = null;

async function runSchedulerTick(now = new Date()): Promise<void> {
  console.log(`${LOG_PREFIX} tick start now_utc=${now.toISOString()}`);

  // 1. Load config
  const config = await getPlumIngestionConfig(BRAND_KEY);
  if (!config) {
    // No config row → nothing to do
    console.log(`${LOG_PREFIX} tick skip reason=no_config`);
    return;
  }
  const timezone = config.schedule_timezone || "America/Phoenix";
  const scheduleTimeRaw = String(config.schedule_time_local ?? "").trim();
  console.log(
    `${LOG_PREFIX} tick config config_id=${config.id} enabled=${config.enabled} schedule_time_local="${scheduleTimeRaw}" timezone="${timezone}"`,
  );

  if (!config.enabled) {
    console.log(`${LOG_PREFIX} tick skip reason=schedule_disabled`);
    return;
  }

  const scheduleTime = parseHhmm(scheduleTimeRaw);
  if (!scheduleTime) {
    console.warn(
      `${LOG_PREFIX} invalid schedule_time_local="${config.schedule_time_local}"`,
    );
    return;
  }

  // 2. Check if current local time matches the schedule
  const nowParts = getNowPartsInTimezone(now, timezone);
  const dueNow =
    nowParts.hour === scheduleTime.hour &&
    nowParts.minute === scheduleTime.minute;
  const nextRunInMin = minutesUntilNextScheduleTime(scheduleTime, nowParts);
  console.log(
    `${LOG_PREFIX} tick evaluate local_now="${formatLocalTick(nowParts)}" due_now=${dueNow} next_run_in=${nextRunInMin} minute(s)`,
  );
  if (!dueNow) {
    console.log(`${LOG_PREFIX} tick skip reason=not_due`);
    return;
  }

  // 3. Deduplicate: don't fire twice in the same minute
  const localToday = formatYmd(nowParts);
  const minuteKey = `${localToday}:${String(nowParts.hour).padStart(2, "0")}:${String(nowParts.minute).padStart(2, "0")}`;
  if (lastFiredMinuteKey === minuteKey) {
    console.log(
      `${LOG_PREFIX} tick skip reason=already_triggered_this_minute minute_key=${minuteKey}`,
    );
    return;
  }
  lastFiredMinuteKey = minuteKey;

  // 4. Target date = yesterday in the configured timezone
  const targetDate = previousDateYmd(localToday);

  // 5. Create the run row + fire-and-forget execution
  console.log(
    `${LOG_PREFIX} firing scheduled ingestion for target_date=${targetDate} (local_now=${minuteKey} tz=${timezone})`,
  );
  const row = await createPlumIngestionRun({
    brandKey: BRAND_KEY,
    triggerType: "scheduled",
    targetBusiDate: targetDate,
    requestedByUserId: null,
  });

  void (async () => {
    const invoiceDelayRaw = Number.parseInt(
      String(
        process.env.PLUM_INGESTION_INVOICE_DELAY_MS ?? DEFAULT_INVOICE_DELAY_MS,
      ),
      10,
    );
    const invoiceDelayMs =
      Number.isFinite(invoiceDelayRaw) && invoiceDelayRaw >= 0
        ? invoiceDelayRaw
        : DEFAULT_INVOICE_DELAY_MS;

    try {
      await executePlumIngestion(row.id, targetDate);
    } catch (err) {
      console.error(
        `${LOG_PREFIX} background sales/labor execution failed for run=${row.id}:`,
        err,
      );
      const detail = err instanceof Error ? err.message : String(err);
      await sendRustyFailureAlert({
        source: "plum_ingestion_scheduler_sales_labor",
        summary: "Scheduled sales/labor execution threw unexpectedly",
        detail,
        metadata: {
          runId: row.id,
          targetDate,
        },
        dedupeKey: `plum_ingestion_scheduler_sales_labor:${row.id}:${targetDate}`,
      });
    }

    if (invoiceDelayMs > 0) {
      console.log(
        `${LOG_PREFIX} delaying invoice ingestion by ${invoiceDelayMs}ms for target_date=${targetDate}`,
      );
      await sleep(invoiceDelayMs);
    }

    console.log(
      `${LOG_PREFIX} firing scheduled invoice ingestion for target_date=${targetDate}`,
    );
    try {
      await runScheduledPlumInvoiceIngestion(targetDate);
      console.log(
        `${LOG_PREFIX} scheduled invoice ingestion completed for target_date=${targetDate}`,
      );
    } catch (err) {
      console.error(
        `${LOG_PREFIX} background invoice execution failed for target_date=${targetDate}:`,
        err,
      );
      const detail = err instanceof Error ? err.message : String(err);
      await sendRustyFailureAlert({
        source: "plum_ingestion_scheduler_invoice",
        summary: "Scheduled invoice execution threw",
        detail,
        metadata: {
          targetDate,
        },
        dedupeKey: `plum_ingestion_scheduler_invoice:${targetDate}`,
      });
    }
  })();
}

// ── public start / stop ─────────────────────────────────────────────────────

let schedulerTimer: NodeJS.Timeout | null = null;
let schedulerRunning = false;

export function startPlumIngestionScheduler(): void {
  if (schedulerTimer) return;

  const enabledRaw = String(
    process.env.PLUM_INGESTION_SCHEDULER_ENABLED ?? "true",
  )
    .trim()
    .toLowerCase();
  const enabled = enabledRaw !== "false" && enabledRaw !== "0";
  if (!enabled) {
    console.log(
      `${LOG_PREFIX} disabled by env PLUM_INGESTION_SCHEDULER_ENABLED`,
    );
    return;
  }

  const intervalMsRaw = Number.parseInt(
    String(process.env.PLUM_INGESTION_SCHEDULER_INTERVAL_MS ?? "30000"),
    10,
  );
  const intervalMs =
    Number.isFinite(intervalMsRaw) && intervalMsRaw >= 5000
      ? intervalMsRaw
      : 30_000;

  schedulerTimer = setInterval(async () => {
    if (schedulerRunning) return;
    schedulerRunning = true;
    try {
      await runSchedulerTick();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown error";
      console.error(`${LOG_PREFIX} tick failed:`, detail);
      await sendRustyFailureAlert({
        source: "plum_ingestion_scheduler_tick",
        summary: "Ingestion scheduler tick failed",
        detail,
        dedupeKey: `plum_ingestion_scheduler_tick:${detail}`,
      });
    } finally {
      schedulerRunning = false;
    }
  }, intervalMs);

  console.log(`${LOG_PREFIX} started (interval=${intervalMs}ms)`);

  // Run once immediately at boot
  void (async () => {
    if (schedulerRunning) return;
    schedulerRunning = true;
    try {
      await runSchedulerTick();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown error";
      console.error(`${LOG_PREFIX} initial tick failed:`, detail);
      await sendRustyFailureAlert({
        source: "plum_ingestion_scheduler_initial_tick",
        summary: "Ingestion scheduler initial tick failed",
        detail,
        dedupeKey: `plum_ingestion_scheduler_initial_tick:${detail}`,
      });
    } finally {
      schedulerRunning = false;
    }
  })();
}

export function stopPlumIngestionScheduler(): void {
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
  schedulerRunning = false;
}
