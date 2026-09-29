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
const HOUR = 6;
const MINUTE = 0;
// Winning Dunn source files have been observed up to 31 days after their
// business date. Keep Tuesday's six-week correction sweep; on other days,
// refresh WTD and the latest completed week in one bounded Athena query.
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
  dataThrough: string;
  correctionScheduleDate: string;
  correctionWeekStarts: readonly string[];
}>;

/** Daily 06:00 Central boundary; Tuesday retains the six-week correction sweep. */
export function dunnHotColdSchedulePlan(
  now = new Date(),
): DunnHotColdSchedulePlan {
  const parts = localParts(now);
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  const beforeBoundary =
    parts.hour < HOUR || (parts.hour === HOUR && parts.minute < MINUTE);
  const scheduleDate = addCalendarDays(localDate, beforeBoundary ? -1 : 0);
  const dataThrough = addCalendarDays(scheduleDate, -1);
  const weekday = new Date(`${scheduleDate}T00:00:00Z`).getUTCDay();
  const monday = addCalendarDays(
    scheduleDate,
    -(weekday === 0 ? 6 : weekday - 1),
  );
  const completed = [addCalendarDays(monday, -7)];
  const correctionScheduleDate = addCalendarDays(
    scheduleDate,
    -((weekday - 2 + 7) % 7),
  );
  const correctionWeekStarts = Array.from(
    { length: CORRECTION_WINDOW_WEEKS },
    (_, index) => addCalendarDays(correctionScheduleDate, -8 - index * 7),
  );
  return {
    scheduleDate,
    dataThrough,
    // Monday has no complete current-week business day: never publish zero WTD.
    weekStarts: dataThrough >= monday ? [monday, ...completed] : completed,
    correctionScheduleDate,
    correctionWeekStarts,
  };
}

/** Keep Tuesday's unfinished correction work due after restarts on later days. */
export async function listDunnHotColdScheduledWeeksDue(
  plan: DunnHotColdSchedulePlan,
): Promise<string[]> {
  const [daily, corrections] = await Promise.all([
    listDunnHotColdWeeksNeedingScheduledRefresh({
      weekStarts: plan.weekStarts,
      scheduleDate: plan.scheduleDate,
      dataThrough: plan.dataThrough,
    }),
    listDunnHotColdWeeksNeedingScheduledRefresh({
      weekStarts: plan.correctionWeekStarts,
      scheduleDate: plan.correctionScheduleDate,
      dataThrough: plan.dataThrough,
    }),
  ]);
  return [...new Set([...daily, ...corrections])].sort().reverse();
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
        weekStarts = await listDunnHotColdScheduledWeeksDue(plan);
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
          dataThrough: plan.dataThrough,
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
    `[dunn/hot-cold] scheduler enabled with daily catch-up after 06:00 ${TIMEZONE}`,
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
