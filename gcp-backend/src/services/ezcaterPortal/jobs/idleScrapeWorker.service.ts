import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { WorkerSleepPlan } from "./workerSchedule.service";
import type { WakeRequest, WorkerControl } from "./workerControl.service";

export type IdleWorkerDependencies = {
  pool: Pick<Pool, "connect" | "query">;
  workerLock: number;
  createControl(): Promise<WorkerControl>;
  listWakes(): Promise<WakeRequest[]>;
  waitForMutations(requests: readonly WakeRequest[]): Promise<void>;
  acknowledge(requests: WakeRequest[]): Promise<void>;
  enqueueSchedules(): Promise<void>;
  processRun(id: string): Promise<void>;
  deliverAlerts(): Promise<boolean>;
  sleepPlan(): Promise<WorkerSleepPlan>;
  restarted(accountKey: string, runId: string): Promise<void>;
  closeBrowsers(): void;
  ownershipLost(): void;
};

/**
 * The daemon stays alive to own browser sessions and local timers. PostgreSQL
 * leadership exists only during an awake cycle. All idle waiting/liveness is
 * local, including the final lost-wake check performed by waitUntil().
 */
export async function runIdleWorkerLoop(
  deps: IdleWorkerDependencies,
  options: { once?: boolean } = {},
): Promise<void> {
  const control = await deps.createControl();
  let stopping = false;
  let leader: PoolClient | null = null;
  let activeRun: string | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let pendingBeat: Promise<void> | undefined;
  let failedBeat: unknown;
  let leadershipLost = false;
  const instance = randomUUID();
  const signal = () => {
    stopping = true;
    control.wake();
  };
  const lostLeader = () => {
    leadershipLost = true;
    stopping = true;
    deps.ownershipLost();
    control.wake();
  };
  process.on("SIGINT", signal);
  process.on("SIGTERM", signal);

  const beat = async () => {
    // No interval callback can outlive its leadership transaction: release()
    // first clears the timer and joins the in-flight heartbeat.
    if (!leader || leadershipLost) return;
    try {
      await leader.query("SELECT 1");
    } catch (error) {
      lostLeader();
      throw error;
    }
    await deps.pool.query(
      `INSERT INTO public.ezcater_portal_worker(id,heartbeat_at,instance_id) VALUES(true,now(),$1)
       ON CONFLICT(id) DO UPDATE SET heartbeat_at=now(),instance_id=EXCLUDED.instance_id`,
      [instance],
    );
    if (activeRun)
      await deps.pool.query(
        "UPDATE public.ezcater_portal_runs SET heartbeat_at=now() WHERE id=$1",
        [activeRun],
      );
  };
  const release = async () => {
    clearInterval(heartbeat);
    heartbeat = undefined;
    await pendingBeat;
    if (!leader) return;
    const held = leader;
    leader = null;
    held.removeListener("error", lostLeader);
    try {
      await held.query("ROLLBACK");
    } finally {
      held.release(true);
    }
  };

  try {
    while (!stopping) {
      await control.update({
        state: "starting",
        activeRunId: null,
        nextWakeAt: null,
      });
      if (stopping) break;
      leader = await deps.pool.connect();
      leader.on("error", lostLeader);
      await leader.query("BEGIN");
      const locked = await leader.query(
        "SELECT pg_try_advisory_xact_lock($1) AS acquired",
        [deps.workerLock],
      );
      if (!locked.rows[0]?.acquired)
        throw new Error("Another ezCater worker is already running.");
      if (stopping) break;
      await beat();
      heartbeat = setInterval(() => {
        // SIGTERM stops new work, but an in-flight payment retains leadership
        // throughout its grace period. Only release or actual failure ends its
        // heartbeat; otherwise database idle limits can interrupt that payment.
        if (pendingBeat || failedBeat || leadershipLost) return;
        pendingBeat = beat()
          .catch((error) => {
            failedBeat = error;
            signal();
          })
          .finally(() => {
            pendingBeat = undefined;
          });
      }, 15_000);

      // Reacquired leadership proves a previous owner has disconnected. Keep
      // the existing saved-payment restart recovery, once per awake cycle.
      const abandoned = await deps.pool.query(
        `UPDATE public.ezcater_portal_runs SET status='queued',error='Resuming after worker restart'
         WHERE status='running' RETURNING id,account_key`,
      );
      for (const row of abandoned.rows)
        await deps.restarted(row.account_key, row.id);

      let plan: WorkerSleepPlan | undefined;
      do {
        const wakes = await deps.listWakes();
        await deps.waitForMutations(wakes);
        if (stopping) break;
        await control.update({
          state: "working",
          activeRunId: null,
          nextWakeAt: null,
        });
        await deps.enqueueSchedules();
        if (stopping) break;
        const run = (
          await deps.pool.query(
            `UPDATE public.ezcater_portal_runs SET status='running',started_at=COALESCE(started_at,now()),
             finished_at=NULL,heartbeat_at=now(),attempt=attempt+1
             WHERE id=(SELECT id FROM public.ezcater_portal_runs
               WHERE status='queued' AND (not_before IS NULL OR not_before<=now())
               ORDER BY created_at LIMIT 1)
             AND status='queued' RETURNING id`,
          )
        ).rows[0];
        if (run) {
          activeRun = run.id;
          await control.update({
            state: "working",
            activeRunId: activeRun,
            nextWakeAt: null,
          });
          await deps.processRun(run.id);
          activeRun = null;
        }
        const loginActive = await deps.deliverAlerts();
        await deps.acknowledge(wakes);
        if (failedBeat) throw failedBeat;
        if (stopping) break;
        // Drain every account, including jobs requeued by successful login.
        plan = await deps.sleepPlan();
        if (plan.readyWork) continue;
        if (loginActive) {
          // Preserve the same process/browser owner while waiting for a code
          // or browser attention. This is active work, never a six-hour sleep.
          await control.waitUntil(Date.now() + 3_000);
          continue;
        }
        break;
      } while (!stopping);

      await release();
      if (failedBeat) throw failedBeat;
      if (stopping || options.once) break;
      if (!plan) throw new Error("ezCater idle deadline was not calculated.");
      await control.update({
        state: "idle",
        activeRunId: null,
        nextWakeAt: new Date(plan.wakeAt).toISOString(),
      });
      if (stopping) break;
      await control.waitUntil(plan.wakeAt);
    }
  } finally {
    process.off("SIGINT", signal);
    process.off("SIGTERM", signal);
    try {
      await release();
    } finally {
      deps.closeBrowsers();
      await control.close();
    }
  }
}

export async function runIdleWorker(
  options: { once?: boolean } = {},
): Promise<void> {
  // Load application dependencies only for the real entry point. The lifecycle
  // can be tested with a fake clock, queue and filesystem without opening pg.
  const { pool } = await import("../../../config/db");
  const control = await import("./workerControl.service");
  const { waitForWakeMutations } = await import("./workerWake.service");
  const { getWorkerSleepPlan } = await import("./workerSchedule.service");
  const { processRun, deliverAlerts } = await import("./scrapeWorker.service");
  const { enqueueDueSchedules, WORKER_LOCK, requireEnabled, alert } =
    await import("./portalOperations.service");
  const { closeLoginBrowsers } = await import("../auth/browserLogin.service");
  requireEnabled();
  await runIdleWorkerLoop(
    {
      pool,
      workerLock: WORKER_LOCK,
      createControl: control.createWorkerControl,
      listWakes: control.listWakeRequests,
      waitForMutations: waitForWakeMutations,
      acknowledge: control.acknowledgeWakeRequests,
      enqueueSchedules: enqueueDueSchedules,
      processRun,
      deliverAlerts,
      sleepPlan: getWorkerSleepPlan,
      restarted: (accountKey, runId) =>
        alert(
          accountKey,
          "worker_restarted",
          "Worker restarted; saved payment checkpoints will be resumed.",
          runId,
          `${runId}:restart`,
        ),
      closeBrowsers: closeLoginBrowsers,
      ownershipLost: () => process.exit(1),
    },
    options,
  );
}
