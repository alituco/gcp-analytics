// Isolated integration-test process: real PostgreSQL, queue SQL, sockets and
// timers. Only external scraping/login/email work is replaced with a fixture.
import { Module } from "node:module";
import { Pool } from "pg";

async function main() {
  const pool = new Pool({
    connectionString: process.env.EZCATER_TEST_DATABASE_URL,
    application_name: "ezcater-test-worker",
    max: 5,
  });
  let queries = 0;
  pool.on("connect", (client) => {
    client.query = new Proxy(client.query, {
      apply(target, receiver, args) {
        queries++;
        return Reflect.apply(target, receiver, args);
      },
    });
  });
  const dbId = require.resolve("../../../../config/db");
  const replacement = new Module(dbId);
  replacement.exports = { pool };
  replacement.loaded = true;
  require.cache[dbId] = replacement;
  /* eslint-disable @typescript-eslint/no-require-imports -- Inject a real isolated pool before application SQL loads; never load private credentials. */
  const repo =
    require("../../../../repositories/ezcaterJobs.repo") as typeof import("../../../../repositories/ezcaterJobs.repo");
  const schedule =
    require("../../jobs/workerSchedule.service") as typeof import("../../jobs/workerSchedule.service");
  const wake =
    require("../../jobs/workerWake.service") as typeof import("../../jobs/workerWake.service");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const control = await import("../../jobs/workerControl.service");
  const { runIdleWorkerLoop } =
    await import("../../jobs/idleScrapeWorker.service");
  let holdNextRun = false;
  process.on("message", (message: { type: string; id: string }) => {
    if (message.type === "hold-next") {
      holdNextRun = true;
      process.send?.({ type: "armed", id: message.id });
    }
    if (message.type === "report")
      process.send?.({
        type: "report",
        id: message.id,
        queries,
        connections: pool.totalCount,
      });
  });
  try {
    await runIdleWorkerLoop({
      pool,
      workerLock: 72261002,
      createControl: async () => {
        const local = await control.createWorkerControl();
        return {
          ...local,
          update: async (status) => {
            await local.update(status);
            process.send?.({ type: "state", ...status });
          },
        };
      },
      listWakes: control.listWakeRequests,
      waitForMutations: wake.waitForWakeMutations,
      acknowledge: control.acknowledgeWakeRequests,
      enqueueSchedules: async () => {
        for (const key of ["rusty_taco", "dunn_brothers", "mooyah"])
          await repo.enqueueAccountSchedule(key, new Date());
      },
      processRun: async (id) => {
        if (holdNextRun) {
          holdNextRun = false;
          process.send?.({ type: "held", id });
          await new Promise<void>(() => {});
        }
        await pool.query(
          "UPDATE public.ezcater_portal_runs SET status='succeeded',finished_at=now() WHERE id=$1",
          [id],
        );
        process.send?.({ type: "completed", id });
      },
      deliverAlerts: async () => false,
      sleepPlan: schedule.getWorkerSleepPlan,
      restarted: async (accountKey, runId) => {
        process.send?.({ type: "recovered", accountKey, runId });
      },
      closeBrowsers: () => {},
      ownershipLost: () => process.exit(1),
    });
  } finally {
    await pool.end();
    process.disconnect?.();
  }
}
void main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
