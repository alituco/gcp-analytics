/**
 * Plum ingestion scheduler — fires a scheduled ingestion run once per day
 * at the configured time/timezone.
 *
 * Uses the same plum_ingestion_configs table that the settings UI writes to.
 * Separate from the email report scheduler (rustyPlumManualSend.service.ts).
 *
 * Design:
 *   - Refreshes DB config on startup, after settings changes, and periodically.
 *   - Keeps an in-memory one-shot timer for the next configured daily HH:mm.
 *   - At the due time: verify config, compute yesterday's date as the target,
 *     then create + execute.
 *   - In-memory minute key prevents double-fire within the same minute.
 */

import {
  createPlumIngestionRun,
  failTimedOutPlumIngestionRuns,
  getPlumIngestionConfig,
} from "../../repositories/plumIngestion.repo";
import { defaultEnabledInProduction } from "../../config/env";
import {
  executePlumDryRun,
  executePlumIngestion,
} from "./plumIngestionExecutor.service";
import { runScheduledPlumInvoiceIngestion } from "../../scripts/backfill_plum_invoices";
import { sendRustyFailureAlert } from "./rustyOpsAlert.service";
import { sendPlumFailureAlert } from "./rustyOpsAlert.service";
import { executeDunnPlumIngestion } from "../dunn/dunnPlumIngestionExecutor.service";

const BRAND_KEY = "rusty_taco";
const DUNN_BRAND_KEY = "dunn_brothers";
const LOG_PREFIX = "[plum-ingestion-scheduler]";
const DEFAULT_INVOICE_DELAY_MS = 5 * 60 * 1000;
const DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const MIN_SCHEDULER_REFRESH_INTERVAL_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_DRY_RUN_TIMEOUT_MINUTES = 30;

async function runChainedDunnIngestion(input: {
  triggerType: "scheduled" | "dry_run";
  targetDate: string;
  lookbackDays: number;
  eventKind: SchedulerEventKind;
}): Promise<void> {
  let runId: number | null = null;
  let recipients: string[] | undefined;
  try {
    const config = await getPlumIngestionConfig(DUNN_BRAND_KEY);
    const enabled =
      input.triggerType === "dry_run"
        ? config?.dry_run_enabled === true
        : config?.enabled === true;
    if (!config || !enabled) {
      console.log(
        `${LOG_PREFIX} Dunn ${input.triggerType} skipped reason=disabled_or_missing_config`,
      );
      return;
    }
    recipients = config.alert_recipients;
    const row = await createPlumIngestionRun({
      brandKey: DUNN_BRAND_KEY,
      triggerType: input.triggerType,
      targetBusiDate: input.targetDate,
      requestedByUserId: null,
    });
    runId = row.id;
    await executeDunnPlumIngestion(runId, input.targetDate, {
      lookbackDays: input.lookbackDays,
      alertRecipients: recipients,
      dryRun: input.triggerType === "dry_run",
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await sendPlumFailureAlert({
      brandKey: DUNN_BRAND_KEY,
      source: "plum_ingestion_scheduler",
      summary: "Queued Dunn ingestion threw unexpectedly",
      detail,
      metadata: {
        runId,
        targetDate: input.targetDate,
        triggerType: input.triggerType,
        eventKind: input.eventKind,
      },
      dedupeKey: `dunn_plum_scheduler:${runId ?? "uncreated"}:${input.targetDate}`,
      recipients,
    });
  }
}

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
  includeCurrentMinute = true,
): number {
  const nowMinuteOfDay = nowParts.hour * 60 + nowParts.minute;
  const targetMinuteOfDay = scheduleTime.hour * 60 + scheduleTime.minute;
  if (targetMinuteOfDay >= nowMinuteOfDay) {
    const delta = targetMinuteOfDay - nowMinuteOfDay;
    if (!includeCurrentMinute && delta === 0) return 24 * 60;
    return delta;
  }
  return 24 * 60 - (nowMinuteOfDay - targetMinuteOfDay);
}

function buildScheduledMinuteKey(parts: {
  eventKey: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}): string {
  return `${parts.eventKey}:${formatYmd(parts)}:${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

type SchedulerEventKind = "dry_run" | "primary_ingestion" | "refresh_ingestion";

type SchedulerEvent = {
  key: string;
  kind: SchedulerEventKind;
  label: string;
  timeLocal: string;
  time: {
    hour: number;
    minute: number;
  };
};

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const text = String(value ?? "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function buildSchedulerEvents(config: {
  schedule_time_local: string;
  dry_run_enabled: boolean;
  dry_run_times_local: string[];
  primary_ingestion_time_local: string;
  refresh_ingestion_time_local: string;
}): SchedulerEvent[] {
  const events: SchedulerEvent[] = [];
  if (config.dry_run_enabled) {
    for (const timeLocal of dedupeStrings(config.dry_run_times_local)) {
      const parsed = parseHhmm(timeLocal);
      if (!parsed) {
        console.warn(
          `${LOG_PREFIX} ignoring invalid dry_run_time_local="${timeLocal}"`,
        );
        continue;
      }
      events.push({
        key: `dry_run:${timeLocal}`,
        kind: "dry_run",
        label: `dry run ${timeLocal}`,
        timeLocal,
        time: parsed,
      });
    }
  }

  const primaryTimeLocal =
    String(config.primary_ingestion_time_local || "").trim() ||
    String(config.schedule_time_local || "").trim();
  const primaryTime = parseHhmm(primaryTimeLocal);
  if (primaryTime) {
    events.push({
      key: "primary_ingestion",
      kind: "primary_ingestion",
      label: "primary ingestion",
      timeLocal: primaryTimeLocal,
      time: primaryTime,
    });
  } else {
    console.warn(
      `${LOG_PREFIX} ignoring invalid primary_ingestion_time_local="${primaryTimeLocal}"`,
    );
  }

  const refreshTimeLocal = String(
    config.refresh_ingestion_time_local || "",
  ).trim();
  const refreshTime = parseHhmm(refreshTimeLocal);
  if (refreshTime) {
    events.push({
      key: "refresh_ingestion",
      kind: "refresh_ingestion",
      label: "refresh ingestion",
      timeLocal: refreshTimeLocal,
      time: refreshTime,
    });
  } else {
    console.warn(
      `${LOG_PREFIX} ignoring invalid refresh_ingestion_time_local="${refreshTimeLocal}"`,
    );
  }

  return events;
}

function dueEventsForNow(
  events: SchedulerEvent[],
  nowParts: { hour: number; minute: number },
): SchedulerEvent[] {
  return events.filter(
    (event) =>
      event.time.hour === nowParts.hour &&
      event.time.minute === nowParts.minute,
  );
}

function minutesUntilNextEvent(
  events: SchedulerEvent[],
  nowParts: { hour: number; minute: number },
  includeCurrentMinuteByEvent: (event: SchedulerEvent) => boolean,
): { event: SchedulerEvent; minutes: number } | null {
  let best: { event: SchedulerEvent; minutes: number } | null = null;
  for (const event of events) {
    const minutes = minutesUntilNextScheduleTime(
      event.time,
      nowParts,
      includeCurrentMinuteByEvent(event),
    );
    if (!best || minutes < best.minutes) {
      best = { event, minutes };
    }
  }
  return best;
}

// ── scheduler tick ──────────────────────────────────────────────────────────

const lastFiredMinuteKeyByEvent = new Map<string, string>();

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
  const events = buildSchedulerEvents(config);
  console.log(
    `${LOG_PREFIX} tick config config_id=${config.id} enabled=${config.enabled} timezone="${timezone}" events="${events
      .map((event) => `${event.kind}@${event.timeLocal}`)
      .join(",")}"`,
  );

  if (!config.enabled) {
    console.log(`${LOG_PREFIX} tick skip reason=schedule_disabled`);
    return;
  }

  if (events.length === 0) {
    console.log(`${LOG_PREFIX} tick skip reason=no_events`);
    return;
  }

  // 2. Check if current local time matches any configured event.
  const nowParts = getNowPartsInTimezone(now, timezone);
  const dueEvents = dueEventsForNow(events, nowParts);
  const nextEvent = minutesUntilNextEvent(events, nowParts, (event) => {
    const minuteKey = buildScheduledMinuteKey({
      eventKey: event.key,
      ...nowParts,
    });
    return lastFiredMinuteKeyByEvent.get(event.key) !== minuteKey;
  });
  console.log(
    `${LOG_PREFIX} tick evaluate local_now="${formatLocalTick(nowParts)}" due_events="${dueEvents
      .map((event) => event.kind)
      .join(
        ",",
      )}" next_event=${nextEvent?.event.kind ?? "none"} next_run_in=${nextEvent?.minutes ?? "unknown"} minute(s)`,
  );
  if (dueEvents.length === 0) {
    console.log(`${LOG_PREFIX} tick skip reason=not_due`);
    return;
  }

  // 3. Deduplicate: don't fire twice in the same minute
  const localToday = formatYmd(nowParts);

  for (const event of dueEvents) {
    const minuteKey = buildScheduledMinuteKey({
      eventKey: event.key,
      ...nowParts,
    });
    if (lastFiredMinuteKeyByEvent.get(event.key) === minuteKey) {
      console.log(
        `${LOG_PREFIX} tick skip event=${event.kind} reason=already_triggered_this_minute minute_key=${minuteKey}`,
      );
      continue;
    }
    lastFiredMinuteKeyByEvent.set(event.key, minuteKey);

    if (event.kind === "dry_run") {
      const targetDate = localToday;
      console.log(
        `${LOG_PREFIX} firing dry run for target_date=${targetDate} (local_now=${minuteKey} tz=${timezone})`,
      );
      const row = await createPlumIngestionRun({
        brandKey: BRAND_KEY,
        triggerType: "dry_run",
        targetBusiDate: targetDate,
        requestedByUserId: null,
      });
      void (async () => {
        try {
          await executePlumDryRun(row.id, targetDate, {
            alertRecipients: config.alert_recipients,
          });
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          await sendRustyFailureAlert({
            source: "plum_ingestion_dry_run",
            summary: "Plum dry-run scraper check failed",
            detail,
            metadata: {
              runId: row.id,
              targetDate,
              eventTimeLocal: event.timeLocal,
              timezone,
            },
            dedupeKey: `plum_ingestion_dry_run:${targetDate}:${event.timeLocal}:${detail}`,
            recipients: config.alert_recipients,
          });
        }
        await runChainedDunnIngestion({
          triggerType: "dry_run",
          targetDate,
          lookbackDays: 2,
          eventKind: event.kind,
        });
      })();
      continue;
    }

    const targetDate = previousDateYmd(localToday);
    console.log(
      `${LOG_PREFIX} firing ${event.label} for target_date=${targetDate} (local_now=${minuteKey} tz=${timezone})`,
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
          process.env.PLUM_INGESTION_INVOICE_DELAY_MS ??
            DEFAULT_INVOICE_DELAY_MS,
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
            eventKind: event.kind,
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
            eventKind: event.kind,
          },
          dedupeKey: `plum_ingestion_scheduler_invoice:${targetDate}`,
        });
      }

      // Keep Rusty's full sales/labor/invoice sequence intact, then switch the
      // shared Plum browser context and run Dunn at the end of the queue.
      await runChainedDunnIngestion({
        triggerType: "scheduled",
        targetDate,
        lookbackDays: 7,
        eventKind: event.kind,
      });
    })();
  }
}

// ── public start / stop ─────────────────────────────────────────────────────

let schedulerRefreshTimer: NodeJS.Timeout | null = null;
let schedulerDueTimer: NodeJS.Timeout | null = null;
let schedulerRunning = false;
let schedulerRefreshRunning = false;
let schedulerPendingRefreshReason: string | null = null;

function isPlumIngestionSchedulerEnabled(): boolean {
  return defaultEnabledInProduction("PLUM_INGESTION_SCHEDULER_ENABLED");
}

function schedulerRefreshIntervalMs(): number {
  const intervalMsRaw = Number.parseInt(
    String(
      process.env.PLUM_INGESTION_SCHEDULER_INTERVAL_MS ??
        DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS,
    ),
    10,
  );
  return Number.isFinite(intervalMsRaw) &&
    intervalMsRaw >= MIN_SCHEDULER_REFRESH_INTERVAL_MS
    ? intervalMsRaw
    : DEFAULT_SCHEDULER_REFRESH_INTERVAL_MS;
}

function dryRunTimeoutMinutes(): number {
  const raw = Number.parseInt(
    String(
      process.env.PLUM_DRY_RUN_TIMEOUT_MS ??
        DEFAULT_DRY_RUN_TIMEOUT_MINUTES * 60 * 1000,
    ),
    10,
  );
  if (!Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_DRY_RUN_TIMEOUT_MINUTES;
  }
  return Math.max(1, Math.ceil(raw / 60_000));
}

function clearSchedulerDueTimer(): void {
  if (!schedulerDueTimer) return;
  clearTimeout(schedulerDueTimer);
  schedulerDueTimer = null;
}

async function alertSchedulerFailure(
  context: string,
  error: unknown,
): Promise<void> {
  const detail = error instanceof Error ? error.message : "unknown error";
  console.error(`${LOG_PREFIX} ${context} failed:`, detail);
  await sendRustyFailureAlert({
    source: `plum_ingestion_scheduler_${context}`,
    summary: "Ingestion scheduler failed",
    detail,
    dedupeKey: `plum_ingestion_scheduler_${context}:${detail}`,
  });
}

async function runScheduledDueTimer(): Promise<void> {
  schedulerDueTimer = null;
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    await runSchedulerTick();
  } catch (error) {
    await alertSchedulerFailure("due_timer", error);
  } finally {
    schedulerRunning = false;
    void refreshPlumIngestionScheduler("post_due_timer");
  }
}

export async function refreshPlumIngestionScheduler(
  reason = "manual",
): Promise<void> {
  if (schedulerRefreshRunning) {
    schedulerPendingRefreshReason = reason;
    return;
  }
  schedulerRefreshRunning = true;

  try {
    if (!isPlumIngestionSchedulerEnabled()) {
      clearSchedulerDueTimer();
      console.log(`${LOG_PREFIX} refresh skip reason=disabled_by_env`);
      return;
    }

    const now = new Date();
    console.log(
      `${LOG_PREFIX} refresh start reason=${reason} now_utc=${now.toISOString()}`,
    );

    const config = await getPlumIngestionConfig(BRAND_KEY);
    clearSchedulerDueTimer();
    if (!config) {
      console.log(`${LOG_PREFIX} refresh skip reason=no_config`);
      return;
    }

    const dryRunTimeoutMins = dryRunTimeoutMinutes();
    const timedOutDryRunCount = await failTimedOutPlumIngestionRuns({
      brandKey: BRAND_KEY,
      triggerType: "dry_run",
      timeoutMinutes: dryRunTimeoutMins,
    });
    if (timedOutDryRunCount > 0) {
      console.warn(
        `${LOG_PREFIX} auto-failed timed-out dry run(s) count=${timedOutDryRunCount} timeout_minutes=${dryRunTimeoutMins}`,
      );
      await sendRustyFailureAlert({
        source: "plum_ingestion_dry_run_timeout",
        summary: "Plum dry-run check timed out",
        metadata: {
          timedOutDryRunCount,
          timeoutMinutes: dryRunTimeoutMins,
        },
        dedupeKey: `plum_ingestion_dry_run_timeout:${timedOutDryRunCount}:${dryRunTimeoutMins}`,
        recipients: config.alert_recipients,
      });
    }

    const timedOutDunnRunCount = await failTimedOutPlumIngestionRuns({
      brandKey: DUNN_BRAND_KEY,
      timeoutMinutes: Math.max(dryRunTimeoutMins, 60),
    });
    if (timedOutDunnRunCount > 0) {
      const dunnConfig = await getPlumIngestionConfig(DUNN_BRAND_KEY);
      await sendPlumFailureAlert({
        brandKey: DUNN_BRAND_KEY,
        source: "plum_ingestion_timeout",
        summary: "Dunn ingestion run timed out",
        metadata: {
          timedOutRunCount: timedOutDunnRunCount,
          timeoutMinutes: Math.max(dryRunTimeoutMins, 60),
        },
        dedupeKey: `dunn_plum_timeout:${timedOutDunnRunCount}:${dryRunTimeoutMins}`,
        recipients: dunnConfig?.alert_recipients,
      });
    }

    const timezone = config.schedule_timezone || "America/Phoenix";
    const events = buildSchedulerEvents(config);
    console.log(
      `${LOG_PREFIX} refresh config config_id=${config.id} enabled=${config.enabled} timezone="${timezone}" events="${events
        .map((event) => `${event.kind}@${event.timeLocal}`)
        .join(",")}"`,
    );

    if (!config.enabled) {
      console.log(`${LOG_PREFIX} refresh skip reason=schedule_disabled`);
      return;
    }

    if (events.length === 0) {
      console.log(`${LOG_PREFIX} refresh skip reason=no_events`);
      return;
    }

    const nowParts = getNowPartsInTimezone(now, timezone);
    const nextEvent = minutesUntilNextEvent(events, nowParts, (event) => {
      const currentMinuteKey = buildScheduledMinuteKey({
        eventKey: event.key,
        ...nowParts,
      });
      return lastFiredMinuteKeyByEvent.get(event.key) !== currentMinuteKey;
    });
    if (!nextEvent) {
      console.log(`${LOG_PREFIX} refresh skip reason=no_next_event`);
      return;
    }

    const exactDelayMs = nextEvent.minutes * 60_000;
    const delayMs = Math.min(exactDelayMs, MAX_TIMEOUT_MS);
    const fireAt = new Date(now.getTime() + exactDelayMs).toISOString();
    schedulerDueTimer = setTimeout(() => {
      if (exactDelayMs > MAX_TIMEOUT_MS) {
        void refreshPlumIngestionScheduler("long_delay_refresh");
        return;
      }
      void runScheduledDueTimer();
    }, delayMs);

    console.log(
      `${LOG_PREFIX} next event=${nextEvent.event.kind} scheduled in ${nextEvent.minutes} minute(s) fire_at_approx_utc=${fireAt}`,
    );
  } catch (error) {
    await alertSchedulerFailure("refresh", error);
  } finally {
    schedulerRefreshRunning = false;
    const pendingReason = schedulerPendingRefreshReason;
    schedulerPendingRefreshReason = null;
    if (pendingReason) {
      void refreshPlumIngestionScheduler(pendingReason);
    }
  }
}

export function startPlumIngestionScheduler(): void {
  if (schedulerRefreshTimer) return;

  const enabled = isPlumIngestionSchedulerEnabled();
  if (!enabled) {
    console.log(
      `${LOG_PREFIX} disabled by env PLUM_INGESTION_SCHEDULER_ENABLED`,
    );
    return;
  }

  const intervalMs = schedulerRefreshIntervalMs();
  schedulerRefreshTimer = setInterval(() => {
    void refreshPlumIngestionScheduler("periodic_refresh");
  }, intervalMs);

  console.log(`${LOG_PREFIX} started (refresh_interval=${intervalMs}ms)`);
  void refreshPlumIngestionScheduler("initial");
}

export function stopPlumIngestionScheduler(): void {
  if (schedulerRefreshTimer) {
    clearInterval(schedulerRefreshTimer);
    schedulerRefreshTimer = null;
  }
  clearSchedulerDueTimer();
  schedulerRunning = false;
  schedulerRefreshRunning = false;
  schedulerPendingRefreshReason = null;
  lastFiredMinuteKeyByEvent.clear();
}
