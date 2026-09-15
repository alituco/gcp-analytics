import { randomUUID } from "node:crypto";
import path from "node:path";
import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import { pool } from "../../config/db";
import { storage } from "./connection.service";
import { importFinancialSnapshot } from "./financialStorage.service";
import {
  archiveSourceSnapshot,
  isSourceArchiveEnabled,
} from "./sourceSnapshots.service";
import {
  alert,
  enqueueDueSchedules,
  localSnapshots,
  portalAction,
  requireStaging,
  WORKER_LOCK,
} from "./jobs.service";
import { datesBetween } from "./schedule";
import {
  deliverNotifications,
  recordConnectionStatus,
} from "./notifications.service";

class RunFailure extends Error {
  constructor(
    public status: "failed" | "needs_verification" | "needs_review",
    message: string,
  ) {
    super(message);
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const FAILED_CAPTURE = "Extraction failed; resume to fetch fresh evidence";
const AUTH_FAILED_CAPTURE =
  "Extraction needs verification; reconnect and resume";
const isSnapshotId = (value: unknown): value is string =>
  typeof value === "string" && /^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(value);
async function callPortal(action: string, input: Record<string, unknown>) {
  const status = await portalAction(1, "status");
  if (status.status !== "connected")
    throw new RunFailure(
      "needs_verification",
      "Connect ezCater, then resume this run. No new verification code was requested automatically.",
    );
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await portalAction(1, action, input);
    if (!result.error) return result;
    // Preserve every partial capture before another request can create a new
    // snapshot. Authentication/transient failures still pause after archiving.
    if (action === "scrape" && isSnapshotId(result.runId)) return result;
    if (
      result.errorKind === "auth_required" ||
      result.status === "reconnect_required" ||
      result.status === "verification_required"
    )
      throw new RunFailure(
        "needs_verification",
        "ezCater needs login or browser verification. Reconnect, then resume this run.",
      );
    if (result.errorKind === "transient" && attempt < 2) {
      await pause((attempt + 1) * 5000);
      continue;
    }
    throw new RunFailure("failed", String(result.error));
  }
  throw new RunFailure("failed", "Portal request retries exhausted.");
}
async function refreshProgress(runId: string) {
  await pool.query(
    `UPDATE public.ezcater_portal_runs SET completed_payments=s.completed,order_count=s.orders,heartbeat_at=now()
    FROM (SELECT count(*) FILTER(WHERE status IN ('imported','validated'))::int AS completed,
      COALESCE(sum(order_count) FILTER(WHERE status IN ('imported','validated')),0)::int AS orders
      FROM public.ezcater_portal_run_payments WHERE run_id=$1) s WHERE id=$1`,
    [runId],
  );
}
async function writeDryRunReport(runId: string) {
  const run = (
    await pool.query(
      "SELECT id,status,start_date::text AS start,end_date::text AS finish,completed_payments,order_count,error FROM public.ezcater_portal_runs WHERE id=$1",
      [runId],
    )
  ).rows[0];
  const rows = (
    await pool.query(
      "SELECT payment_id AS id,status,order_count AS orders,payment_amount::text AS amount FROM public.ezcater_portal_run_payments WHERE run_id=$1 ORDER BY payment_id",
      [runId],
    )
  ).rows;
  const total = (
    await pool.query(
      "SELECT COALESCE(sum(payment_amount),0)::numeric(20,2)::text AS total FROM public.ezcater_portal_run_payments WHERE run_id=$1 AND status='validated'",
      [runId],
    )
  ).rows[0].total;
  const result = {
    dryRun: true,
    imported: false,
    paymentsValidated: run.completed_payments,
    ordersValidated: run.order_count,
    totalPayments: total,
    currency: "USD",
  };
  const directory = path.join(storage(), "runs", runId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(directory, "dry-run.json.tmp"),
    JSON.stringify(
      { ...result, run, payments: rows, recordedAt: new Date().toISOString() },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  await rename(
    path.join(directory, "dry-run.json.tmp"),
    path.join(directory, "dry-run.json"),
  );
  await pool.query(
    "UPDATE public.ezcater_portal_runs SET result=$2 WHERE id=$1",
    [runId, JSON.stringify(result)],
  );
}
export async function processRun(runId: string) {
  requireStaging();
  const run = (
    await pool.query(
      `SELECT *,start_date::text AS start,end_date::text AS finish,
    discovered_through::text AS through FROM public.ezcater_portal_runs WHERE id=$1`,
      [runId],
    )
  ).rows[0];
  if (!run || run.status !== "running") return;
  try {
    if (run.trigger === "local_import") {
      // Freeze the imported candidate set on first discovery; resumes retain its exact paths.
      if (run.payment_count === null) {
        const snapshots = (await localSnapshots()).filter(
          (s) => s.sentOn >= run.start && s.sentOn <= run.finish,
        );
        for (const s of snapshots)
          await pool.query(
            `INSERT INTO public.ezcater_portal_run_payments(run_id,payment_id,status,snapshot_path)
          VALUES($1,$2,'downloaded',$3) ON CONFLICT DO NOTHING`,
            [runId, s.paymentId, s.directory],
          );
      }
    } else {
      for (const date of datesBetween(run.start, run.finish)) {
        if (run.through && date <= run.through) continue;
        const response = await callPortal("payments", { date });
        const payments = response.payments as { id: string }[];
        if (!Array.isArray(payments))
          throw new RunFailure(
            "failed",
            "Portal payment listing did not return a complete list.",
          );
        for (const p of payments)
          await pool.query(
            `INSERT INTO public.ezcater_portal_run_payments(run_id,payment_id)
          VALUES($1,$2) ON CONFLICT DO NOTHING`,
            [runId, p.id],
          );
        await pool.query(
          "UPDATE public.ezcater_portal_runs SET discovered_through=$2 WHERE id=$1",
          [runId, date],
        );
      }
    }
    await pool.query(
      `UPDATE public.ezcater_portal_runs SET payment_count=(SELECT count(*) FROM public.ezcater_portal_run_payments WHERE run_id=$1) WHERE id=$1`,
      [runId],
    );
    const items = (
      await pool.query(
        `SELECT * FROM public.ezcater_portal_run_payments WHERE run_id=$1 AND status NOT IN ('imported','validated') ORDER BY payment_id`,
        [runId],
      )
    ).rows;
    for (const item of items) {
      let folder = item.snapshot_path;
      let sourceSnapshotId: string | undefined =
        item.source_snapshot_id ?? undefined;
      let reconciliationNeedsReview = false;
      let captureFailure = [FAILED_CAPTURE, AUTH_FAILED_CAPTURE].includes(
        item.error,
      )
        ? (item.error as string)
        : null;
      if (!folder || item.status !== "downloaded") {
        const result = await callPortal("scrape", {
          paymentId: item.payment_id,
        });
        if (!isSnapshotId(result.runId))
          throw new RunFailure(
            "failed",
            "Scrape did not return a valid snapshot identifier.",
          );
        folder = path.join(
          storage(),
          "payments",
          item.payment_id,
          result.runId,
        );
        reconciliationNeedsReview =
          (result.reconciliation as { status?: string })?.status !== "matched";
        captureFailure = result.error
          ? result.errorKind === "auth_required" ||
            result.status === "reconnect_required" ||
            result.status === "verification_required"
            ? AUTH_FAILED_CAPTURE
            : FAILED_CAPTURE
          : null;
        sourceSnapshotId = undefined;
        // Persist the source path before archiving, including unmatched evidence.
        // Upload/database outages can then resume this exact capture without login.
        await pool.query(
          `UPDATE public.ezcater_portal_run_payments SET status='downloaded',snapshot_path=$3,source_snapshot_id=NULL,error=$4,updated_at=now()
          WHERE run_id=$1 AND payment_id=$2`,
          [runId, item.payment_id, folder, captureFailure],
        );
      }
      if (!run.dry_run && isSourceArchiveEnabled()) {
        try {
          // The archive service verifies/reuses this capture on retry. Do not trust
          // a saved reference alone if the source bytes changed after a failure.
          const snapshot = await archiveSourceSnapshot(folder, {
            paymentId: item.payment_id,
            runId,
          });
          sourceSnapshotId = snapshot.id;
          await pool.query(
            `UPDATE public.ezcater_portal_run_payments SET source_snapshot_id=$3,updated_at=now()
            WHERE run_id=$1 AND payment_id=$2`,
            [runId, item.payment_id, sourceSnapshotId],
          );
        } catch {
          throw new RunFailure(
            "failed",
            `Payment ${item.payment_id}: source archive failed. Local files were retained; resume to retry the upload before importing financial records.`,
          );
        }
      }
      if (captureFailure) {
        await pool.query(
          `UPDATE public.ezcater_portal_run_payments SET status='needs_review',error=$3,updated_at=now()
          WHERE run_id=$1 AND payment_id=$2`,
          [runId, item.payment_id, captureFailure],
        );
        throw new RunFailure(
          captureFailure === AUTH_FAILED_CAPTURE
            ? "needs_verification"
            : "needs_review",
          `Payment ${item.payment_id}: ${captureFailure}. Original source files were retained.`,
        );
      }
      try {
        const manifest = JSON.parse(
          await readFile(path.join(folder, "manifest.json"), "utf8"),
        );
        if (manifest.paymentId !== item.payment_id)
          throw new Error(
            "Invalid ezCater financial snapshot: unexpected payment",
          );
        if (reconciliationNeedsReview)
          throw new Error(
            "Invalid ezCater financial snapshot: payment reconciliation needs review",
          );
        const imported = await importFinancialSnapshot(folder, {
          validateOnly: run.dry_run === true,
          sourceSnapshotId,
        });
        if (sourceSnapshotId)
          await pool.query(
            "UPDATE public.ezcater_portal_source_snapshots SET validation_status='matched',updated_at=now() WHERE id=$1",
            [sourceSnapshotId],
          );
        await pool.query(
          `UPDATE public.ezcater_portal_run_payments SET status=$4,order_count=$3,payment_amount=$5,error=NULL,updated_at=now()
          WHERE run_id=$1 AND payment_id=$2`,
          [
            runId,
            item.payment_id,
            imported.orderCount,
            run.dry_run ? "validated" : "imported",
            imported.paymentAmount,
          ],
        );
      } catch (error) {
        if (
          error instanceof SyntaxError ||
          (error instanceof Error &&
            /^(Invalid|Stale) ezCater financial snapshot/.test(error.message))
        ) {
          if (sourceSnapshotId)
            await pool.query(
              "UPDATE public.ezcater_portal_source_snapshots SET validation_status='needs_review',updated_at=now() WHERE id=$1",
              [sourceSnapshotId],
            );
          await pool.query(
            `UPDATE public.ezcater_portal_run_payments SET status='needs_review',
            error='Snapshot is invalid or superseded; resume to fetch fresh evidence',updated_at=now()
            WHERE run_id=$1 AND payment_id=$2`,
            [runId, item.payment_id],
          );
          throw new RunFailure(
            "needs_review",
            `Payment ${item.payment_id}: saved snapshot is invalid or older than the imported data. Resume to fetch a fresh snapshot; verified data was retained.`,
          );
        }
        throw new RunFailure(
          "failed",
          `Payment ${item.payment_id}: snapshot validation or database import failed. Local files and previously verified data were retained.`,
        );
      }
      await refreshProgress(runId);
    }
    await refreshProgress(runId);
    const changed = await pool.query(
      `UPDATE public.ezcater_portal_runs SET status='succeeded',finished_at=now(),error=NULL
      WHERE id=$1 AND completed_payments=payment_count RETURNING id`,
      [runId],
    );
    if (!changed.rowCount)
      throw new RunFailure("failed", "Payment counts did not reconcile.");
    await pool.query(
      "UPDATE public.ezcater_portal_alerts SET resolved_at=now() WHERE run_id=$1 AND resolved_at IS NULL",
      [runId],
    );
    if (run.dry_run) {
      await writeDryRunReport(runId);
      await alert(
        "dry_run_complete",
        "The ezCater dry run completed successfully. Scraping and financial validation passed; imported financial records were not changed.",
        runId,
        `${runId}:dry-complete`,
      );
    }
  } catch (error) {
    const failure =
      error instanceof RunFailure
        ? error
        : new RunFailure(
            "failed",
            "Run interrupted. Check the connection and local configuration, then resume.",
          );
    await refreshProgress(runId);
    await pool.query(
      `UPDATE public.ezcater_portal_runs SET status=$2,error=$3,finished_at=now() WHERE id=$1`,
      [runId, failure.status, failure.message],
    );
    await alert(
      failure.status,
      failure.message,
      runId,
      `${runId}:${failure.status}`,
    );
    if (run.dry_run) await writeDryRunReport(runId);
  }
}
async function deliverAlerts() {
  await recordConnectionStatus();
  await deliverNotifications();
}
export async function runWorker(options: { once?: boolean } = {}) {
  requireStaging();
  const leader = await pool.connect();
  // Hold one explicit transaction solely for leadership. Unlike a session lock,
  // this remains on one backend through the staging transaction pooler.
  try {
    await leader.query("BEGIN");
    const locked = (
      await leader.query("SELECT pg_try_advisory_xact_lock($1) AS acquired", [
        WORKER_LOCK,
      ])
    ).rows[0].acquired;
    if (!locked) throw new Error("Another ezCater worker is already running.");
  } catch (error) {
    try {
      await leader.query("ROLLBACK");
    } finally {
      leader.release();
    }
    throw error;
  }
  let stopping = false,
    activeRun: string | null = null;
  const instance = randomUUID();
  // Losing the leader connection must stop this worker before it can publish again.
  leader.on("error", () => process.exit(1));
  const signal = () => {
    stopping = true;
  };
  process.on("SIGINT", signal);
  process.on("SIGTERM", signal);
  const beat = async () => {
    // Keep the lock transaction alive without long-lived data writes/snapshots.
    // If it fails, exit before another worker can commit against lost ownership.
    await leader.query("SELECT 1").catch(() => process.exit(1));
    await pool.query(
      `INSERT INTO public.ezcater_portal_worker(id,heartbeat_at,instance_id) VALUES(true,now(),$1)
      ON CONFLICT(id) DO UPDATE SET heartbeat_at=now(),instance_id=EXCLUDED.instance_id`,
      [instance],
    );
    if (activeRun)
      await pool.query(
        "UPDATE public.ezcater_portal_runs SET heartbeat_at=now() WHERE id=$1",
        [activeRun],
      );
  };
  const heartbeat = setInterval(
    () =>
      void beat().catch(() => {
        stopping = true;
      }),
    15000,
  );
  try {
    await beat();
    // Exclusive leader lock proves the previous worker is no longer connected.
    const abandoned =
      await pool.query(`UPDATE public.ezcater_portal_runs SET status='queued',error='Resuming after worker restart'
      WHERE status='running' RETURNING id`);
    for (const r of abandoned.rows)
      await alert(
        "worker_restarted",
        "Worker restarted; saved payment checkpoints will be resumed.",
        r.id,
        `${r.id}:restart`,
      );
    do {
      await enqueueDueSchedules();
      const run = (
        await pool.query(`UPDATE public.ezcater_portal_runs SET status='running',started_at=COALESCE(started_at,now()),
        finished_at=NULL,heartbeat_at=now(),attempt=attempt+1 WHERE id=(SELECT id FROM public.ezcater_portal_runs
        WHERE status='queued' AND (not_before IS NULL OR not_before<=now()) ORDER BY created_at LIMIT 1)
        AND status='queued' RETURNING id`)
      ).rows[0];
      if (run) {
        activeRun = run.id;
        await processRun(run.id);
        activeRun = null;
      }
      await beat();
      await deliverAlerts();
      if (options.once) break;
      if (!run) await pause(3000);
    } while (!stopping);
  } finally {
    clearInterval(heartbeat);
    process.off("SIGINT", signal);
    process.off("SIGTERM", signal);
    try {
      await pool.query(
        `UPDATE public.ezcater_portal_worker SET heartbeat_at='epoch' WHERE instance_id=$1`,
        [instance],
      );
    } finally {
      try {
        await leader.query("ROLLBACK");
      } finally {
        leader.release();
      }
    }
  }
}
