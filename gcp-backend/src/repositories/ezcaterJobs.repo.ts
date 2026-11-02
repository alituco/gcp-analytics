import { randomUUID } from "node:crypto";
import { pool } from "../config/db";
import {
  addDays,
  datesBetween,
  mostRecentSlot,
  scheduledPaymentWindow,
  validateSchedule,
  scheduledInstant,
  type ScheduleSettings,
} from "../services/ezcaterPortal/jobs/weeklySchedule";
const CONNECTION_LOCK = 72261001;
const ENQUEUE_LOCK = 72061003;
export function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new Error("Choose a valid run or alert.");
  return value;
}

export async function getSettings(
  accountKey: string,
): Promise<
  ScheduleSettings & { cursor: string | null; dryRunSchedule: ScheduleSettings }
> {
  const r = (
    await pool.query(
      `SELECT enabled,weekday,time_local AS "timeLocal",timezone,schedule_cursor::text AS cursor,dry_run_schedule AS "dryRunSchedule"
    FROM public.ezcater_portal_settings WHERE account_key=$1`,
      [accountKey],
    )
  ).rows[0];
  if (!r) throw new Error("Staging ezCater migration is required.");
  return r;
}

export async function saveSettings(
  accountKey: string,
  actor: number,
  input: unknown,
) {
  const settings = validateSchedule(input);
  const dryInput = (input as { dryRunSchedule?: unknown }).dryRunSchedule;
  const drySettings =
    dryInput === undefined ? undefined : validateSchedule(dryInput);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const old = (
      await client.query(
        "SELECT * FROM public.ezcater_portal_settings WHERE account_key=$1 FOR UPDATE",
        [accountKey],
      )
    ).rows[0];
    const reset =
      settings.enabled &&
      (!old.enabled ||
        old.weekday !== settings.weekday ||
        old.time_local !== settings.timeLocal ||
        old.timezone !== settings.timezone);
    const cursor = reset
      ? mostRecentSlot(new Date(), settings)
      : old.schedule_cursor;
    await client.query(
      `UPDATE public.ezcater_portal_settings SET enabled=$1,weekday=$2,time_local=$3,timezone=$4,
      schedule_cursor=$5,updated_by=$6,updated_at=now() WHERE account_key=$7`,
      [
        settings.enabled,
        settings.weekday,
        settings.timeLocal,
        settings.timezone,
        cursor,
        actor,
        accountKey,
      ],
    );
    if (drySettings) {
      const previous = old.dry_run_schedule as ScheduleSettings;
      const dryReset =
        drySettings.enabled &&
        (!previous?.enabled ||
          previous.weekday !== drySettings.weekday ||
          previous.timeLocal !== drySettings.timeLocal ||
          previous.timezone !== drySettings.timezone);
      await client.query(
        `UPDATE public.ezcater_portal_settings SET dry_run_schedule=$1::jsonb,dry_run_schedule_cursor=$2 WHERE account_key=$3`,
        [
          JSON.stringify(drySettings),
          dryReset
            ? mostRecentSlot(new Date(), drySettings)
            : old.dry_run_schedule_cursor,
          accountKey,
        ],
      );
    }
    await client.query("COMMIT");
    return { ...settings, dryRunSchedule: drySettings || old.dry_run_schedule };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function enqueueRun(
  accountKey: string,
  actor: number | null,
  startDate: string,
  endDate: string,
  trigger = "manual",
  options: {
    dryRun?: boolean;
    runDate?: unknown;
    runTime?: unknown;
    timezone?: unknown;
  } = {},
): Promise<{ runId: string }> {
  datesBetween(startDate, endDate, trigger === "local_import" ? 3660 : 31);
  if (options.dryRun !== undefined && typeof options.dryRun !== "boolean")
    throw new Error("Choose a valid dry-run setting.");
  if (options.runDate && !options.dryRun)
    throw new Error("Choose dry run for a one-time scheduled test.");
  const notBefore = options.runDate
    ? scheduledInstant(options.runDate, options.runTime, options.timezone)
    : null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1,hashtext($2))", [
      ENQUEUE_LOCK,
      accountKey,
    ]);
    const existing = (
      await client.query(
        `SELECT id FROM public.ezcater_portal_runs
      WHERE start_date=$1 AND end_date=$2 AND trigger=$3 AND dry_run=$4 AND not_before IS NOT DISTINCT FROM $5::timestamptz AND account_key=$6
      AND status IN ('queued','running','needs_verification','needs_review')
      ORDER BY created_at DESC LIMIT 1`,
        [
          startDate,
          endDate,
          trigger,
          options.dryRun === true,
          notBefore,
          accountKey,
        ],
      )
    ).rows[0];
    const id = existing?.id || randomUUID();
    if (!existing)
      await client.query(
        `INSERT INTO public.ezcater_portal_runs(id,trigger,start_date,end_date,requested_by,dry_run,not_before,schedule_timezone,account_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          id,
          trigger,
          startDate,
          endDate,
          actor,
          options.dryRun === true,
          notBefore,
          notBefore ? options.timezone : null,
          accountKey,
        ],
      );
    await client.query("COMMIT");
    return { runId: id };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function enqueueAccountSchedule(accountKey: string, now: Date) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const row = (
      await client.query(
        `SELECT enabled,weekday,time_local AS "timeLocal",timezone,schedule_cursor::text AS cursor,
        dry_run_schedule AS "dryRunSchedule",dry_run_schedule_cursor::text AS "dryRunCursor"
      FROM public.ezcater_portal_settings WHERE account_key=$1 FOR UPDATE`,
        [accountKey],
      )
    ).rows[0];
    for (const dryRun of [false, true]) {
      const schedule = dryRun ? row.dryRunSchedule : row;
      if (!schedule?.enabled) continue;
      const latest = mostRecentSlot(now, schedule);
      // No surprise historical run on first enable; settings save establishes cursor.
      const previousCursor = dryRun ? row.dryRunCursor : row.cursor;
      let cursor = previousCursor || latest;
      for (let i = 0; i < 52 && addDays(cursor, 7) <= latest; i++) {
        cursor = addDays(cursor, 7);
        const range = scheduledPaymentWindow(cursor);
        await client.query(
          `INSERT INTO public.ezcater_portal_runs(id,trigger,start_date,end_date,schedule_slot,account_key,dry_run)
          VALUES($1,'scheduled',$2,$3,$4,$5,$6) ON CONFLICT(account_key,schedule_slot,dry_run) DO NOTHING`,
          [
            randomUUID(),
            range.startDate,
            range.endDate,
            cursor,
            accountKey,
            dryRun,
          ],
        );
      }
      if (cursor !== previousCursor)
        await client.query(
          dryRun
            ? "UPDATE public.ezcater_portal_settings SET dry_run_schedule_cursor=$1 WHERE account_key=$2"
            : "UPDATE public.ezcater_portal_settings SET schedule_cursor=$1 WHERE account_key=$2",
          [cursor, accountKey],
        );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function resumeRun(accountKey: string, runId: unknown) {
  const id = uuid(runId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      `SELECT id FROM public.ezcater_portal_runs
      WHERE id=$1 AND account_key=$2 AND status IN ('failed','needs_review','needs_verification') FOR UPDATE`,
      [id, accountKey],
    );
    if (!r.rowCount)
      throw new Error("Choose a failed or paused run to resume.");
    await client.query(
      `UPDATE public.ezcater_portal_run_payments SET status='pending',snapshot_path=NULL,error=NULL
      WHERE run_id=$1 AND account_key=$2 AND status IN ('failed','needs_review')`,
      [id, accountKey],
    );
    await client.query(
      `UPDATE public.ezcater_portal_runs SET status='queued',error=NULL,finished_at=NULL WHERE id=$1 AND account_key=$2`,
      [id, accountKey],
    );
    await client.query("COMMIT");
    return { runId: id };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function cancelDryRun(accountKey: string, runId: unknown) {
  const r = await pool.query(
    `UPDATE public.ezcater_portal_runs SET status='cancelled',finished_at=now() WHERE id=$1 AND account_key=$2 AND dry_run=true AND status='queued' RETURNING id`,
    [uuid(runId), accountKey],
  );
  if (!r.rowCount) throw new Error("Choose a queued dry run to cancel.");
  return { ok: true };
}

export async function acknowledgeAlert(
  accountKey: string,
  actor: number,
  alertId: unknown,
) {
  const result = await pool.query(
    `UPDATE public.ezcater_portal_alerts SET acknowledged_at=now(),acknowledged_by=$2 WHERE id=$1 AND account_key=$3 RETURNING id`,
    [uuid(alertId), actor, accountKey],
  );
  if (!result.rowCount) throw new Error("Choose an alert for this account.");
  return { ok: true };
}
export async function withAccountLock<T>(
  accountKey: string,
  operation: () => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    // Explicit transaction pins the backend when staging uses transaction pooling.
    await client.query("BEGIN");
    // The scraper may legitimately take up to ten minutes for a large payment.
    // Keep its lock alive beyond that bound; this changes only this transaction.
    await client.query(
      "SET LOCAL idle_in_transaction_session_timeout = '15min'",
    );
    const locked = (
      await client.query(
        "SELECT pg_try_advisory_xact_lock($1,hashtext($2)) AS acquired",
        [CONNECTION_LOCK, accountKey],
      )
    ).rows[0].acquired;
    if (!locked)
      throw new Error(
        "A connection request is already running. Try again after this payment.",
      );
    const result = await operation();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listRuns(accountKey: string) {
  return pool.query(
    `SELECT id,status,start_date::text AS "startDate",end_date::text AS "endDate",trigger,
      payment_count AS "paymentCount",completed_payments AS "completedPayments",order_count AS "orderCount",error,
      created_at AS "createdAt",started_at AS "startedAt",finished_at AS "finishedAt",dry_run AS "dryRun",not_before AS "notBefore",schedule_timezone AS "scheduleTimezone",result
      FROM public.ezcater_portal_runs WHERE account_key=$1 ORDER BY created_at DESC LIMIT 50`,
    [accountKey],
  );
}

export async function listAlerts(accountKey: string) {
  return pool.query(
    `SELECT id,kind,message,run_id AS "runId",created_at AS "createdAt",resolved_at AS "resolvedAt",
      notification_status AS "notificationStatus" FROM public.ezcater_portal_alerts
      WHERE account_key=$1 AND acknowledged_at IS NULL AND resolved_at IS NULL ORDER BY created_at DESC LIMIT 50`,
    [accountKey],
  );
}

export async function workerHeartbeat() {
  return pool.query(`SELECT heartbeat_at AS "heartbeatAt",heartbeat_at>now()-interval '90 seconds' AS online
      FROM public.ezcater_portal_worker WHERE id=true`);
}

export async function emailHistory(accountKey: string) {
  return pool.query(
    `SELECT id,kind,notification_status AS status,notification_error AS error,notification_attempts AS attempts,
        notification_recipients AS recipients,created_at AS "createdAt" FROM public.ezcater_portal_alerts WHERE account_key=$1 ORDER BY created_at DESC LIMIT 20`,
    [accountKey],
  );
}

export async function sourceUploadSummary(accountKey: string) {
  return pool.query(
    `SELECT
        count(*) FILTER (WHERE upload_status='uploaded')::int AS uploaded,
        count(*) FILTER (WHERE upload_status='pending')::int AS pending,
        count(*) FILTER (WHERE upload_status='uploading')::int AS uploading,
        count(*) FILTER (WHERE upload_status='failed')::int AS failed,
        max(uploaded_at) AS "lastUploadedAt"
      FROM public.ezcater_portal_source_snapshots WHERE account_key=$1`,
    [accountKey],
  );
}
