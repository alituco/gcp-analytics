import { getOptionalBooleanEnv } from "../../../config/env";
import {
  listDunnHotColdWeeksNeedingScheduledRefresh,
  withDunnHotColdScheduleLock,
} from "../../../repositories/dunnHotCold.repo";
import { sendPlumFailureAlert } from "../../rusty/rustyOpsAlert.service";
import {
  DunnHotColdBatchRefreshError,
  DunnHotColdError,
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
const IDLE_RECHECK_MS = 6 * 60 * 60_000;
const RETRY_MS = 15 * 60_000;
const THANKSGIVING_WEEK = "2026-11-23";

let timer: NodeJS.Timeout | null = null;
let running = false;
let activeScheduleDate: string | null = null;
let nextLookupAt = 0;
let thanksgivingRetryAt = 0;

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
  try {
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
  } catch (error) {
    console.error("[dunn/hot-cold] scheduler alert failed:", error);
  }
}

export async function runDunnHotColdScheduledRefresh(
  clock: () => Date = () => new Date(),
): Promise<void> {
  if (running) return;
  const now = clock();
  const plan = dunnHotColdSchedulePlan(now);
  if (activeScheduleDate !== plan.scheduleDate) {
    activeScheduleDate = plan.scheduleDate;
    // This local boundary check preserves the 06:00 refresh even when a
    // six-hour reconciliation deadline would fall later in the morning.
    nextLookupAt = 0;
  }
  if (now.getTime() < nextLookupAt) return;
  running = true;
  let idle = false;
  // Keep this one historical gap on its own deadline. A daily boundary or a
  // retry for a different week should not expand the Athena range back to it.
  if (now.getTime() >= thanksgivingRetryAt) thanksgivingRetryAt = 0;
  const runnable = (weekStart: string) =>
    weekStart !== THANKSGIVING_WEEK || thanksgivingRetryAt === 0;
  try {
    const result = await withDunnHotColdScheduleLock(
      plan.scheduleDate,
      "batch",
      async () => {
        // Recheck after acquiring the schedule-wide lock so two replicas never
        // split the weeks and perform duplicate Athena extractions.
        const due = (await listDunnHotColdScheduledWeeksDue(plan)).filter(
          runnable,
        );
        if (due.length === 0) return true;

        try {
          await refreshDunnHotColdWeeks({
            weekStarts: due,
            triggerType: "scheduled",
            dataThrough: plan.dataThrough,
            now,
          });
        } catch (error) {
          if (!(error instanceof DunnHotColdBatchRefreshError)) {
            const detail =
              error instanceof Error ? error.message : String(error);
            for (const weekStart of due) {
              await alertScheduledRefreshFailure({
                scheduleDate: plan.scheduleDate,
                summary: `Hot/cold source extraction failed for ${weekStart}`,
                detail,
                weekStart,
              });
            }
            return false;
          }

          let retryNeeded = false;
          for (const failure of error.failures) {
            if (
              failure.weekStart === THANKSGIVING_WEEK &&
              failure.error instanceof DunnHotColdError &&
              failure.error.code === "source_incomplete" &&
              failure.error.incompleteDates?.length === 1 &&
              failure.error.incompleteDates[0] === "2026-11-26"
            ) {
              // Leave the week unpublished and check for late arrivals again.
              thanksgivingRetryAt = clock().getTime() + IDLE_RECHECK_MS;
              console.log(
                `[dunn/hot-cold] Thanksgiving source gap; weekStart=${failure.weekStart}; retryAfter=${new Date(thanksgivingRetryAt).toISOString()}`,
              );
              continue;
            }
            retryNeeded = true;
            await alertScheduledRefreshFailure({
              scheduleDate: plan.scheduleDate,
              summary: `Hot/cold refresh failed for ${failure.weekStart}`,
              detail: failure.error.message,
              weekStart: failure.weekStart,
            });
          }
          if (retryNeeded) return false;
          if (!due.some(runnable)) return true;
        }

        // Even in a mixed batch, a successful WTD publication can still stop
        // short of the requested cutoff. Retry any unfinished runnable week.
        return !(await listDunnHotColdScheduledWeeksDue(plan)).some(runnable);
      },
    );
    idle = result.acquired && result.value;
  } catch (error) {
    // Connection, lookup and lock/unlock errors also need a cooldown, rather
    // than an unhandled timer rejection or another database call in 30 seconds.
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[dunn/hot-cold] scheduler check failed:", detail);
    await alertScheduledRefreshFailure({
      scheduleDate: plan.scheduleDate,
      summary: "Hot/cold scheduler could not verify completed work",
      detail,
    });
  } finally {
    // Measure the wait after work and lock release, not before a long refresh.
    const delay = idle ? IDLE_RECHECK_MS : RETRY_MS;
    nextLookupAt = clock().getTime() + delay;
    if (idle && thanksgivingRetryAt) {
      nextLookupAt = Math.min(nextLookupAt, thanksgivingRetryAt);
    }
    running = false;
    console.log(
      `[dunn/hot-cold] scheduler ${idle ? "idle" : "retry"}; scheduleDate=${plan.scheduleDate}; recheckAfter=${new Date(nextLookupAt).toISOString()}; next 06:00 ${TIMEZONE} boundary takes precedence`,
    );
  }
}

export function startDunnHotColdScheduler(): void {
  if (getOptionalBooleanEnv("DUNN_HOT_COLD_SCHEDULER_ENABLED") !== true) {
    console.log("[dunn/hot-cold] scheduler disabled");
    return;
  }
  if (timer) return;
  console.log(
    `[dunn/hot-cold] scheduler enabled with daily catch-up after 06:00 ${TIMEZONE}, six-hour idle checks and 15-minute retries`,
  );
  void runDunnHotColdScheduledRefresh();
  timer = setInterval(() => void runDunnHotColdScheduledRefresh(), POLL_MS);
  timer.unref?.();
}

export function stopDunnHotColdSchedulerForTests(): void {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
  activeScheduleDate = null;
  nextLookupAt = 0;
  thanksgivingRetryAt = 0;
}
