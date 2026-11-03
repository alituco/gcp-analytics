import { pool } from "../../../config/db";
import { listPortalAccounts } from "../config/accounts";
import {
  addDays,
  mostRecentSlot,
  type ScheduleSettings,
} from "./weeklySchedule";
import { IDLE_RECONCILE_MS } from "./workerControl.service";

export type WorkerSleepPlan = { wakeAt: number; readyWork: boolean };
type StoredSchedule = ScheduleSettings & {
  cursor: string | null;
  dryRunSchedule: ScheduleSettings | null;
  dryRunCursor: string | null;
};
type SleepState = {
  schedules: StoredSchedule[];
  readyRuns: boolean;
  nextRunAt: Date | string | null;
  nextNotificationAt: Date | string | null;
};

/** The existing enqueuer owns catch-up, deduplication, and cursor updates. */
function scheduleDeadline(
  schedule: ScheduleSettings | null,
  cursor: string | null,
  now: Date,
  limit: number,
): number {
  if (!schedule?.enabled) return limit;
  // A new schedule establishes its cursor without creating historical work.
  const nextSlot = addDays(cursor || mostRecentSlot(now, schedule), 7);
  const due = (instant: number) =>
    mostRecentSlot(new Date(instant), schedule) >= nextSlot;
  if (due(now.getTime())) return now.getTime();
  // Search real UTC minutes, retaining mostRecentSlot's spring-gap catch-up and
  // single fall-fold slot instead of rejecting ambiguous local weekly times.
  for (
    let candidate = Math.floor(now.getTime() / 60_000) * 60_000 + 60_000;
    candidate <= limit;
    candidate += 60_000
  ) {
    if (due(candidate)) return candidate;
  }
  return limit;
}

/** One snapshot at the end of an awake cycle; no polling or timers are started. */
export async function getWorkerSleepPlan(
  now = new Date(),
): Promise<WorkerSleepPlan> {
  const accountKeys = listPortalAccounts().map((account) => account.key);
  const state = (
    await pool.query<SleepState>(
      `SELECT
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'enabled',enabled,'weekday',weekday,'timeLocal',time_local,'timezone',timezone,
          'cursor',schedule_cursor::text,'dryRunSchedule',dry_run_schedule,
          'dryRunCursor',dry_run_schedule_cursor::text))
          FROM public.ezcater_portal_settings WHERE account_key=ANY($1::text[])), '[]'::jsonb) AS schedules,
        EXISTS(SELECT 1 FROM public.ezcater_portal_runs
          WHERE status='queued' AND (not_before IS NULL OR not_before<=$2::timestamptz)) AS "readyRuns",
        (SELECT min(not_before) FROM public.ezcater_portal_runs
          WHERE status='queued' AND not_before>$2::timestamptz) AS "nextRunAt",
        (SELECT min(a.next_attempt_at) FROM public.ezcater_portal_alerts a
          JOIN public.ezcater_portal_settings s USING(account_key)
          WHERE a.account_key=ANY($1::text[]) AND s.email_enabled
          AND a.notification_status IN ('pending','failed') AND a.notification_attempts<3
          AND a.resolved_at IS NULL AND a.acknowledged_at IS NULL
          AND a.kind<>'worker_offline') AS "nextNotificationAt"`,
      [accountKeys, now.toISOString()],
    )
  ).rows[0];
  const nowMs = now.getTime();
  let wakeAt = nowMs + IDLE_RECONCILE_MS;
  let readyWork = state.readyRuns;
  for (const row of state.schedules) {
    for (const [schedule, cursor] of [
      [row, row.cursor],
      [row.dryRunSchedule, row.dryRunCursor],
    ] as const) {
      const deadline = scheduleDeadline(schedule, cursor, now, wakeAt);
      if (deadline <= nowMs) readyWork = true;
      wakeAt = Math.min(wakeAt, deadline);
    }
  }
  for (const deadline of [state.nextRunAt, state.nextNotificationAt]) {
    if (deadline !== null)
      wakeAt = Math.min(wakeAt, new Date(deadline).getTime());
  }
  if (readyWork) wakeAt = nowMs;
  // A due notification or concurrent enqueue can require another cycle; avoid
  // a zero-delay timer if its handler cannot clear it immediately.
  return { wakeAt: wakeAt <= nowMs ? nowMs + 1_000 : wakeAt, readyWork };
}
