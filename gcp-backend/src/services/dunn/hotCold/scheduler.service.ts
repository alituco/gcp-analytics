import { getOptionalBooleanEnv } from "../../../config/env";
import {
  listDunnHotColdWeeksNeedingScheduledRefresh,
  withDunnHotColdScheduleLock,
} from "../../../repositories/dunnHotCold.repo";
import { sendPlumFailureAlert } from "../../rusty/rustyOpsAlert.service";
import {
  DunnHotColdBatchRefreshError,
  refreshDunnHotColdWeeks,
} from "./analysis.service";

const TIMEZONE = "America/Chicago";
const TUESDAY = 2;
const HOUR = 6;
const MINUTE = 0;
// Winning Dunn source files have been observed up to 31 days after their
// business date. Rebuild six completed weeks in one Athena query so those late
// corrections are incorporated without issuing one query per week.
const CORRECTION_WINDOW_WEEKS = 6;
const POLL_MS = 30_000;
const LOOKUP_RETRY_MS = 5 * 60_000;
const REFRESH_RETRY_MS = 15 * 60_000;

let timer: NodeJS.Timeout | null = null;
let running = false;
let activeScheduleDate: string | null = null;
const attemptedAtByKey = new Map<string, number>();

type LocalParts = {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  weekday: number;
};

function localParts(now: Date): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: Number(value("hour")),
    minute: Number(value("minute")),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      value("weekday"),
    ),
  };
}

function addCalendarDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export type DunnHotColdSchedulePlan = Readonly<{
  scheduleDate: string;
  weekStarts: readonly string[];
}>;

/**
 * Returns the most recent Tuesday 06:00 America/Chicago schedule boundary and
 * the completed six-week correction window that boundary is responsible for.
 * Working from the local calendar date keeps the result stable across CST/CDT
 * changes.
 */
export function dunnHotColdSchedulePlan(
  now = new Date(),
): DunnHotColdSchedulePlan {
  const parts = localParts(now);
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  let daysSinceTuesday = (parts.weekday - TUESDAY + 7) % 7;
  if (
    parts.weekday === TUESDAY &&
    (parts.hour < HOUR || (parts.hour === HOUR && parts.minute < MINUTE))
  ) {
    daysSinceTuesday = 7;
  }
  const scheduleDate = addCalendarDays(localDate, -daysSinceTuesday);
  const latestCompletedWeek = addCalendarDays(scheduleDate, -8);
  return {
    scheduleDate,
    weekStarts: Array.from({ length: CORRECTION_WINDOW_WEEKS }, (_, index) =>
      addCalendarDays(latestCompletedWeek, index * -7),
    ),
  };
}

async function alertScheduledRefreshFailure(input: {
  summary: string;
  detail: string;
  scheduleDate: string;
  weekStart?: string;
}): Promise<void> {
  await sendPlumFailureAlert({
    brandKey: "dunn_brothers",
    source: "dunn_hot_cold_refresh",
    summary: input.summary,
    detail: input.detail,
    dedupeKey: [
      "dunn_hot_cold_refresh",
      input.scheduleDate,
      input.weekStart ?? "lookup",
      input.detail,
    ].join("|"),
    metadata: {
      scheduleDate: input.scheduleDate,
      weekStart: input.weekStart,
      timezone: TIMEZONE,
    },
  });
}

async function scheduledRefresh(now = new Date()): Promise<void> {
  if (running) return;
  const plan = dunnHotColdSchedulePlan(now);
  if (activeScheduleDate !== plan.scheduleDate) {
    activeScheduleDate = plan.scheduleDate;
    attemptedAtByKey.clear();
  }
  const lookupKey = `${plan.scheduleDate}|lookup`;
  const lookupAttemptedAt = attemptedAtByKey.get(lookupKey);
  if (
    lookupAttemptedAt !== undefined &&
    now.getTime() - lookupAttemptedAt < LOOKUP_RETRY_MS
  ) {
    return;
  }
  running = true;
  try {
    await withDunnHotColdScheduleLock(plan.scheduleDate, "batch", async () => {
      let weekStarts: string[];
      try {
        // Recheck after acquiring the schedule-wide lock so two replicas never
        // split the weeks and perform duplicate Athena extractions.
        weekStarts = await listDunnHotColdWeeksNeedingScheduledRefresh({
          weekStarts: plan.weekStarts,
          scheduleDate: plan.scheduleDate,
        });
        attemptedAtByKey.set(lookupKey, now.getTime());
      } catch (error) {
        attemptedAtByKey.set(lookupKey, now.getTime());
        const detail = error instanceof Error ? error.message : String(error);
        await alertScheduledRefreshFailure({
          scheduleDate: plan.scheduleDate,
          summary: "Hot/cold scheduler could not determine pending weeks",
          detail,
        });
        return;
      }

      const due = weekStarts.filter((weekStart) => {
        const attemptedAt = attemptedAtByKey.get(
          `${plan.scheduleDate}|${weekStart}`,
        );
        return (
          attemptedAt === undefined ||
          now.getTime() - attemptedAt >= REFRESH_RETRY_MS
        );
      });
      if (due.length === 0) return;
      for (const weekStart of due) {
        attemptedAtByKey.set(
          `${plan.scheduleDate}|${weekStart}`,
          now.getTime(),
        );
      }

      try {
        await refreshDunnHotColdWeeks({
          weekStarts: due,
          triggerType: "scheduled",
          now,
        });
      } catch (error) {
        if (error instanceof DunnHotColdBatchRefreshError) {
          for (const failure of error.failures) {
            await alertScheduledRefreshFailure({
              scheduleDate: plan.scheduleDate,
              summary: `Hot/cold refresh failed for ${failure.weekStart}`,
              detail: failure.error.message,
              weekStart: failure.weekStart,
            });
          }
          return;
        }
        const detail = error instanceof Error ? error.message : String(error);
        for (const weekStart of due) {
          await alertScheduledRefreshFailure({
            scheduleDate: plan.scheduleDate,
            summary: `Hot/cold source extraction failed for ${weekStart}`,
            detail,
            weekStart,
          });
        }
      }
    });
  } finally {
    running = false;
  }
}

export function startDunnHotColdScheduler(): void {
  if (getOptionalBooleanEnv("DUNN_HOT_COLD_SCHEDULER_ENABLED") !== true) {
    console.log("[dunn/hot-cold] scheduler disabled");
    return;
  }
  if (timer) return;
  console.log(
    `[dunn/hot-cold] scheduler enabled with catch-up after Tuesday 06:00 ${TIMEZONE}`,
  );
  void scheduledRefresh();
  timer = setInterval(() => void scheduledRefresh(), POLL_MS);
  timer.unref?.();
}

export function stopDunnHotColdSchedulerForTests(): void {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
  activeScheduleDate = null;
  attemptedAtByKey.clear();
}
