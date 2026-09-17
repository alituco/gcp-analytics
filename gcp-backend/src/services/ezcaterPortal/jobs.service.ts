import { randomUUID } from "node:crypto";
import { readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { pool } from "../../config/db";
import { connectionAction, enabled, type Result } from "./connection.service";
import {
  accountStorage,
  getPortalAccount,
  legacyStorageRoot,
  listPortalAccounts,
} from "./accounts";
import {
  addDays,
  datesBetween,
  mostRecentSlot,
  previousWeek,
  validateSchedule,
  scheduledInstant,
  type ScheduleSettings,
} from "./schedule";
import {
  assertSnapshotAccount,
  financialPaymentDetail,
  listFinancialPayments,
  snapshotAccountPath,
} from "./financialStorage.service";
import {
  createNotification,
  notificationSettings,
  ensureAccountSettings,
} from "./notifications.service";

export const CONNECTION_LOCK = 72261001;
// pg otherwise emits an unhandled idle-client error that can terminate the
// local process and dump connection internals. The pool discards that client;
// active-operation failures still propagate and preserve durable checkpoints.
if (
  enabled() &&
  typeof pool.on === "function" &&
  pool.listenerCount("error") === 0
) {
  pool.on("error", () =>
    console.warn(
      "Staging database dropped an idle connection; the next operation will reconnect.",
    ),
  );
}
export const WORKER_LOCK = 72261002;
const ENQUEUE_LOCK = 72061003;
export function requireStaging() {
  if (!enabled()) throw new Error("Staging ezCater feature is disabled.");
}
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
export async function portalAction(
  accountKey: string,
  actor: number,
  action: string,
  input: Record<string, unknown> = {},
): Promise<Result> {
  requireStaging();
  getPortalAccount(accountKey);
  if (action === "status") return connectionAction(accountKey, actor, action);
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
    const result = await connectionAction(accountKey, actor, action, input);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
export async function getSettings(
  accountKey: string,
): Promise<
  ScheduleSettings & { cursor: string | null; dryRunSchedule: ScheduleSettings }
> {
  await ensureAccountSettings(accountKey);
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
  requireStaging();
  const settings = validateSchedule(input);
  const dryInput = (input as { dryRunSchedule?: unknown }).dryRunSchedule;
  const drySettings =
    dryInput === undefined ? undefined : validateSchedule(dryInput);
  await ensureAccountSettings(accountKey);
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
  requireStaging();
  getPortalAccount(accountKey);
  datesBetween(startDate, endDate, trigger === "local_import" ? 3660 : 31);
  if (options.dryRun !== undefined && typeof options.dryRun !== "boolean")
    throw new Error("Choose a valid dry-run setting.");
  if (options.runDate && !options.dryRun)
    throw new Error("Choose dry run for a one-time scheduled test.");
  const notBefore = options.runDate
    ? scheduledInstant(options.runDate, options.runTime, options.timezone)
    : null;
  await ensureAccountSettings(accountKey);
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
export async function enqueueDueSchedules(now = new Date()) {
  requireStaging();
  for (const account of listPortalAccounts()) {
    await ensureAccountSettings(account.key);
    await enqueueAccountSchedule(account.key, now);
  }
}
async function enqueueAccountSchedule(accountKey: string, now: Date) {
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
      let cursor = (dryRun ? row.dryRunCursor : row.cursor) || latest;
      for (let i = 0; i < 52 && addDays(cursor, 7) <= latest; i++) {
        cursor = addDays(cursor, 7);
        const range = previousWeek(cursor);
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
  requireStaging();
  getPortalAccount(accountKey);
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
export async function alert(
  accountKey: string,
  kind: string,
  message: string,
  runId: string | null,
  dedupeKey: string,
) {
  await createNotification(accountKey, kind, message, runId, dedupeKey);
}
export async function cancelDryRun(accountKey: string, runId: unknown) {
  requireStaging();
  getPortalAccount(accountKey);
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
  requireStaging();
  getPortalAccount(accountKey);
  const result = await pool.query(
    `UPDATE public.ezcater_portal_alerts SET acknowledged_at=now(),acknowledged_by=$2 WHERE id=$1 AND account_key=$3 RETURNING id`,
    [uuid(alertId), actor, accountKey],
  );
  if (!result.rowCount) throw new Error("Choose an alert for this account.");
  return { ok: true };
}
export async function dashboard(accountKey: string, actor: number) {
  requireStaging();
  const { key, label, brandKey } = getPortalAccount(accountKey);
  const [
    connection,
    settings,
    runs,
    alerts,
    payments,
    worker,
    notifications,
    emailHistory,
    sourceSnapshots,
  ] = await Promise.all([
    connectionAction(accountKey, actor, "status"),
    getSettings(accountKey),
    pool.query(
      `SELECT id,status,start_date::text AS "startDate",end_date::text AS "endDate",trigger,
      payment_count AS "paymentCount",completed_payments AS "completedPayments",order_count AS "orderCount",error,
      created_at AS "createdAt",started_at AS "startedAt",finished_at AS "finishedAt",dry_run AS "dryRun",not_before AS "notBefore",schedule_timezone AS "scheduleTimezone",result
      FROM public.ezcater_portal_runs WHERE account_key=$1 ORDER BY created_at DESC LIMIT 50`,
      [accountKey],
    ),
    pool.query(
      `SELECT id,kind,message,run_id AS "runId",created_at AS "createdAt",resolved_at AS "resolvedAt",
      notification_status AS "notificationStatus" FROM public.ezcater_portal_alerts
      WHERE account_key=$1 AND acknowledged_at IS NULL AND resolved_at IS NULL ORDER BY created_at DESC LIMIT 50`,
      [accountKey],
    ),
    listFinancialPayments(accountKey, 100),
    pool.query(`SELECT heartbeat_at AS "heartbeatAt",heartbeat_at>now()-interval '90 seconds' AS online
      FROM public.ezcater_portal_worker WHERE id=true`),
    notificationSettings(accountKey),
    pool.query(
      `SELECT id,kind,notification_status AS status,notification_error AS error,notification_attempts AS attempts,
        notification_recipients AS recipients,created_at AS "createdAt" FROM public.ezcater_portal_alerts WHERE account_key=$1 ORDER BY created_at DESC LIMIT 20`,
      [accountKey],
    ),
    pool.query(
      `SELECT
        count(*) FILTER (WHERE upload_status='uploaded')::int AS uploaded,
        count(*) FILTER (WHERE upload_status='pending')::int AS pending,
        count(*) FILTER (WHERE upload_status='uploading')::int AS uploading,
        count(*) FILTER (WHERE upload_status='failed')::int AS failed,
        max(uploaded_at) AS "lastUploadedAt"
      FROM public.ezcater_portal_source_snapshots WHERE account_key=$1`,
      [accountKey],
    ),
  ]);
  return {
    account: { key, label, brandKey },
    connection,
    settings,
    notifications,
    emailHistory: emailHistory.rows,
    sourceSnapshots: {
      enabled: process.env.EZCATER_FINANCIALS_UPLOAD_ENABLED === "true",
      ...sourceSnapshots.rows[0],
    },
    runs: runs.rows,
    alerts: alerts.rows,
    payments: payments.map((p) => ({
      paymentId: p.paymentId,
      sentOn: p.sentOn,
      name: p.name,
      amount: p.amount,
      orderCount: p.orderCount,
      updatedAt: p.updatedAt,
    })),
    worker: worker.rows[0] || { online: false, heartbeatAt: null },
  };
}

/** Admin-facing financial detail. Internal paths, hashes and raw rows stay server-side. */
export async function paymentDetail(accountKey: string, paymentId: string) {
  requireStaging();
  const detail = await financialPaymentDetail(accountKey, paymentId);
  if (!detail) return null;
  const { payment, orders, adSpend } = detail;
  return {
    payment: {
      paymentId: payment.paymentId,
      name: payment.name,
      sentOn: payment.sentOn,
      startDate: payment.startDate,
      endDate: payment.endDate,
      amount: payment.amount,
      orderCount: payment.orderCount,
      adSpendCount: payment.adSpendCount,
      orderPayoutTotal: payment.orderPayoutTotal,
      advertisingTotal: payment.advertisingTotal,
      updatedAt: payment.updatedAt,
    },
    orders: orders.map((order) => ({
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      storeNumber: order.storeNumber,
      foodTotal: order.foodTotal,
      commission: order.commission,
      salesTax: order.salesTax,
      paymentTransactionFee: order.paymentTransactionFee,
      amountPaid: order.amountPaid,
      catererTotalDue: order.catererTotalDue,
    })),
    adSpend: adSpend.map((row) => ({
      rowIndex: row.rowIndex,
      storeNumber: row.storeNumber,
      transactionDate: row.transactionDate,
      chargeType: row.chargeType,
      cost: row.cost,
      tax: row.tax,
      credit: row.credit,
      total: row.total,
    })),
  };
}
export type LocalSnapshot = {
  paymentId: string;
  directory: string;
  sentOn: string;
  runId: string;
};
export async function localSnapshots(
  accountKey: string,
): Promise<LocalSnapshot[]> {
  getPortalAccount(accountKey);
  const roots: string[] = [];
  for (const candidate of [
    accountStorage(accountKey),
    ...(accountKey === "rusty_taco" ? [legacyStorageRoot()] : []),
  ]) {
    try {
      roots.push(await realpath(candidate));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const bases: { root: string; base: string }[] = [];
  for (const root of new Set(roots)) {
    bases.push({ root, base: path.join(root, "payments") });
    // Only Rusty can discover evidence from the original shared/admin connector.
    if (
      accountKey === "rusty_taco" &&
      root === (await realpath(legacyStorageRoot()).catch(() => ""))
    )
      for (const entry of await readdir(root, { withFileTypes: true }))
        if (entry.isDirectory() && /^admin-\d+$/.test(entry.name))
          bases.push({ root, base: path.join(root, entry.name, "payments") });
  }
  const latest = new Map<string, LocalSnapshot>();
  for (const { root, base } of bases) {
    let dirs;
    try {
      dirs = await readdir(base, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    for (const p of dirs) {
      if (!p.isDirectory() || !/^\d{1,20}$/.test(p.name)) continue;
      for (const s of await readdir(path.join(base, p.name), {
        withFileTypes: true,
      })) {
        if (
          !s.isDirectory() ||
          !/^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/.test(s.name)
        )
          continue;
        const directory = await realpath(path.join(base, p.name, s.name));
        if (!directory.startsWith(root + path.sep))
          throw new Error("Snapshot path is outside the private folder.");
        let manifest;
        try {
          manifest = JSON.parse(
            await readFile(path.join(directory, "manifest.json"), "utf8"),
          );
        } catch {
          continue;
        } // Hard-stopped/incomplete snapshots are not candidates.
        try {
          const location = await snapshotAccountPath(directory, accountKey);
          assertSnapshotAccount(manifest, accountKey, location.legacy);
        } catch {
          // Reject invalid provenance before choosing the latest capture, so it
          // cannot hide an older valid legacy or account-scoped snapshot.
          continue;
        }
        if (
          manifest.status !== "complete" ||
          manifest.reconciliationStatus !== "matched" ||
          manifest.paymentId !== p.name
        )
          continue;
        const payment = JSON.parse(
          await readFile(path.join(directory, "payment.json"), "utf8"),
        );
        datesBetween(payment.sentOn, payment.sentOn);
        if (!latest.has(p.name) || latest.get(p.name)!.runId < s.name)
          latest.set(p.name, {
            paymentId: p.name,
            directory,
            sentOn: payment.sentOn,
            runId: s.name,
          });
      }
    }
  }
  return [...latest.values()];
}
export async function queueLocalImport(accountKey: string, actor: number) {
  requireStaging();
  const snapshots = await localSnapshots(accountKey);
  if (!snapshots.length)
    throw new Error(
      "Choose a scrape first; no verified local snapshots were found.",
    );
  const dates = snapshots.map((s) => s.sentOn).sort();
  return enqueueRun(accountKey, actor, dates[0], dates.at(-1)!, "local_import");
}
