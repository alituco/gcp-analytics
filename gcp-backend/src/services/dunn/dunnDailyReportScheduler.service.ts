import {
  defaultEnabledInProduction,
  getOptionalBooleanEnv,
} from "../../config/env";
import { getReportDeliveryConfig } from "../../repositories/reportDelivery.repo";
import { sendPlumFailureAlert } from "../rusty/rustyOpsAlert.service";
import { sendDunnDailyReportOnSchedule } from "./dunnDailyReportDelivery.service";
import {
  DUNN_BRAND_KEY,
  DUNN_DAILY_REPORT_KEY,
} from "./dunnDailyReportSettings.service";

const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const MAX_TIMEOUT_MS = 2_147_483_647;

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
};

type ParsedCron = {
  minute: number;
  hour: number;
  dayOfMonth: number | null;
  dayOfWeek: number | null;
};

let dueTimer: NodeJS.Timeout | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
let refreshRunning = false;
let pendingRefreshReason: string | null = null;
let runInProgress = false;
let lastScheduledMinuteKey: string | null = null;

export function isDunnDailyReportSchedulerEnabled(): boolean {
  const explicit = getOptionalBooleanEnv("DUNN_DAILY_REPORT_SCHEDULER_ENABLED");
  if (explicit != null) return explicit;
  return defaultEnabledInProduction("RUSTY_PLUM_SCHEDULER_ENABLED");
}

function parseCron(value: string): ParsedCron | null {
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts;
  const minute = Number.parseInt(minuteRaw, 10);
  const hour = Number.parseInt(hourRaw, 10);
  if (
    !Number.isFinite(minute) ||
    minute < 0 ||
    minute > 59 ||
    !Number.isFinite(hour) ||
    hour < 0 ||
    hour > 23 ||
    monthRaw !== "*"
  ) {
    return null;
  }
  const dayOfMonth = domRaw === "*" ? null : Number.parseInt(domRaw, 10);
  const parsedDow = dowRaw === "*" ? null : Number.parseInt(dowRaw, 10);
  const dayOfWeek = parsedDow === 7 ? 0 : parsedDow;
  if (
    dayOfMonth != null &&
    (!Number.isFinite(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31)
  ) {
    return null;
  }
  if (
    dayOfWeek != null &&
    (!Number.isFinite(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6)
  ) {
    return null;
  }
  if (dayOfMonth != null && dayOfWeek != null) return null;
  return { minute, hour, dayOfMonth, dayOfWeek };
}

function isCronDue(cron: ParsedCron, parts: LocalParts): boolean {
  if (parts.minute !== cron.minute || parts.hour !== cron.hour) return false;
  if (cron.dayOfMonth != null && parts.day !== cron.dayOfMonth) return false;
  if (cron.dayOfWeek != null && parts.weekday !== cron.dayOfWeek) return false;
  return true;
}

function localParts(date: Date, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    value("weekday"),
  );
  if (weekday < 0) throw new Error(`invalid weekday for ${timezone}`);
  return {
    year: Number(value("year")),
    month: Number(value("month")),
    day: Number(value("day")),
    hour: Number(value("hour")),
    minute: Number(value("minute")),
    weekday,
  };
}

function localDateToUtc(input: Omit<LocalParts, "weekday">, timezone: string) {
  const targetAsUtc = Date.UTC(
    input.year,
    input.month - 1,
    input.day,
    input.hour,
    input.minute,
  );
  let candidate = new Date(targetAsUtc);
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const current = localParts(candidate, timezone);
    const currentAsUtc = Date.UTC(
      current.year,
      current.month - 1,
      current.day,
      current.hour,
      current.minute,
    );
    const delta = targetAsUtc - currentAsUtc;
    if (delta === 0) return candidate;
    candidate = new Date(candidate.getTime() + delta);
  }
  return candidate;
}

function nextRunAt(
  now: Date,
  cron: ParsedCron,
  timezone: string,
  includeCurrentMinute = false,
): Date | null {
  const nowLocal = localParts(now, timezone);
  const localStart = new Date(
    Date.UTC(nowLocal.year, nowLocal.month - 1, nowLocal.day),
  );
  for (let dayOffset = 0; dayOffset <= 400; dayOffset += 1) {
    const date = new Date(localStart);
    date.setUTCDate(date.getUTCDate() + dayOffset);
    const day = date.getUTCDate();
    const weekday = date.getUTCDay();
    if (cron.dayOfMonth != null && day !== cron.dayOfMonth) continue;
    if (cron.dayOfWeek != null && weekday !== cron.dayOfWeek) continue;
    if (
      includeCurrentMinute &&
      dayOffset === 0 &&
      nowLocal.hour === cron.hour &&
      nowLocal.minute === cron.minute
    ) {
      return new Date(now.getTime());
    }
    const candidate = localDateToUtc(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day,
        hour: cron.hour,
        minute: cron.minute,
      },
      timezone,
    );
    if (candidate.getTime() > now.getTime()) return candidate;
  }
  return null;
}

function scheduledMinuteKey(configId: number, parts: LocalParts): string {
  return `${configId}:${ymd(parts)}:${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export const dunnDailyReportSchedulerTestUtils = {
  parseCron,
  nextRunAt,
  scheduledMinuteKey,
};

function ymd(parts: Pick<LocalParts, "year" | "month" | "day">): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function priorDay(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function clearDueTimer() {
  if (!dueTimer) return;
  clearTimeout(dueTimer);
  dueTimer = null;
}

async function alertFailure(source: string, error: unknown) {
  const detail = error instanceof Error ? error.message : "unknown error";
  console.error(`[dunn/report/scheduler] ${source} failed`, error);
  await sendPlumFailureAlert({
    brandKey: DUNN_BRAND_KEY,
    source: `dunn_daily_report_scheduler_${source}`,
    summary: "Dunn daily report scheduler failed",
    detail,
    dedupeKey: `dunn_daily_report_scheduler_${source}:${detail}`,
  });
}

async function runScheduledReport() {
  if (runInProgress) return;
  runInProgress = true;
  try {
    const config = await getReportDeliveryConfig(
      DUNN_BRAND_KEY,
      DUNN_DAILY_REPORT_KEY,
    );
    if (
      !config ||
      !config.config.is_active ||
      !config.config.schedule_enabled
    ) {
      return;
    }
    const timezone = config.config.schedule_timezone || "America/Los_Angeles";
    const cron = parseCron(config.config.schedule_cron ?? "");
    const nowParts = localParts(new Date(), timezone);
    if (!cron || !isCronDue(cron, nowParts)) {
      console.log(
        "[dunn/report/scheduler] skip reason=not_due_after_config_refresh",
      );
      return;
    }
    const minuteKey = scheduledMinuteKey(config.config.id, nowParts);
    if (lastScheduledMinuteKey === minuteKey) {
      console.log(
        `[dunn/report/scheduler] skip reason=already_triggered_this_minute minute_key=${minuteKey}`,
      );
      return;
    }
    lastScheduledMinuteKey = minuteKey;
    const asOf = priorDay(ymd(nowParts));
    const result = await sendDunnDailyReportOnSchedule(asOf);
    console.log(
      `[dunn/report/scheduler] sent run_id=${result.runId} as_of=${asOf} stores=${result.storeIds.length} recipients=${result.recipients.length}`,
    );
  } catch (error) {
    await alertFailure("send", error);
  } finally {
    runInProgress = false;
    void refreshDunnDailyReportScheduler("post_run");
  }
}

export async function refreshDunnDailyReportScheduler(reason = "manual") {
  if (refreshRunning) {
    pendingRefreshReason = reason;
    console.log(
      `[dunn/report/scheduler] refresh queued reason=${reason} active_refresh=true`,
    );
    return;
  }
  refreshRunning = true;
  try {
    clearDueTimer();
    if (!isDunnDailyReportSchedulerEnabled()) {
      console.log("[dunn/report/scheduler] disabled by environment");
      return;
    }
    const config = await getReportDeliveryConfig(
      DUNN_BRAND_KEY,
      DUNN_DAILY_REPORT_KEY,
    );
    if (
      !config ||
      !config.config.is_active ||
      !config.config.schedule_enabled
    ) {
      console.log(
        `[dunn/report/scheduler] refresh skip reason=${reason} config_inactive=true`,
      );
      return;
    }
    const cron = parseCron(config.config.schedule_cron ?? "");
    if (!cron) throw new Error("Dunn report schedule cron is invalid");
    const timezone = config.config.schedule_timezone || "America/Los_Angeles";
    const now = new Date();
    const nowParts = localParts(now, timezone);
    const currentMinuteKey = scheduledMinuteKey(config.config.id, nowParts);
    const next = nextRunAt(
      now,
      cron,
      timezone,
      lastScheduledMinuteKey !== currentMinuteKey,
    );
    if (!next) throw new Error("unable to calculate next Dunn report run");
    const exactDelay = next.getTime() - now.getTime();
    const delay = Math.min(exactDelay, MAX_TIMEOUT_MS);
    dueTimer = setTimeout(() => {
      dueTimer = null;
      if (exactDelay > MAX_TIMEOUT_MS) {
        void refreshDunnDailyReportScheduler("long_delay");
        return;
      }
      void runScheduledReport();
    }, delay);
    console.log(
      `[dunn/report/scheduler] next_run=${next.toISOString()} timezone=${timezone} reason=${reason}`,
    );
  } catch (error) {
    await alertFailure("refresh", error);
  } finally {
    refreshRunning = false;
    const queuedReason = pendingRefreshReason;
    pendingRefreshReason = null;
    if (queuedReason) {
      void refreshDunnDailyReportScheduler(queuedReason);
    }
  }
}

export function startDunnDailyReportScheduler() {
  if (refreshTimer) return;
  if (!isDunnDailyReportSchedulerEnabled()) {
    console.log("[dunn/report/scheduler] disabled by environment");
    return;
  }
  refreshTimer = setInterval(() => {
    void refreshDunnDailyReportScheduler("periodic");
  }, REFRESH_INTERVAL_MS);
  void refreshDunnDailyReportScheduler("initial");
}

export function stopDunnDailyReportScheduler() {
  clearDueTimer();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  refreshRunning = false;
  pendingRefreshReason = null;
  runInProgress = false;
}
