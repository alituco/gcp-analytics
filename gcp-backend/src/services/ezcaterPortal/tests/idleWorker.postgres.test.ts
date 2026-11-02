import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { Module } from "node:module";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";
import { Pool } from "pg";

const configured = process.env.EZCATER_TEST_DATABASE_URL;
test(
  "real PostgreSQL and worker process preserve wake, schedule, recovery and quiet idle behavior",
  {
    skip: !configured,
    timeout: 90_000,
  },
  async (t) => {
    const url = new URL(configured!);
    assert.ok(
      ["localhost", "127.0.0.1"].includes(url.hostname),
      "Only a local test database is allowed",
    );
    assert.match(url.pathname, /^\/ezcater_test_[a-z0-9_]+$/);
    const admin = new Pool({
      connectionString: url.href,
      application_name: "ezcater-test-observer",
    });
    const database = `ezcater_test_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE DATABASE ${database}`);
    url.pathname = `/${database}`;
    const pool = new Pool({
      connectionString: url.href,
      application_name: "ezcater-test-api",
      max: 5,
    });
    const observer = new Pool({
      connectionString: url.href,
      application_name: "ezcater-test-observer",
    });
    const root = await mkdtemp("/tmp/ez-pg-");
    let child: ChildProcess | undefined;
    let failure = "";
    const messages: Record<string, unknown>[] = [];
    const originalFlag = process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED;
    const originalRoot = process.env.EZCATER_PORTAL_STATE_DIR;
    process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED = "true";
    process.env.EZCATER_PORTAL_STATE_DIR = root;
    const dbId = require.resolve("../../../config/db");
    const previousDb = require.cache[dbId];
    const replacement = new Module(dbId);
    replacement.exports = { pool };
    replacement.loaded = true;
    require.cache[dbId] = replacement;
    t.after(async () => {
      if (child && child.exitCode === null && child.signalCode === null) {
        const ended = new Promise<void>((resolve) =>
          child!.once("exit", () => resolve()),
        );
        child.kill("SIGTERM");
        const force = setTimeout(() => child?.kill("SIGKILL"), 3000);
        await ended;
        clearTimeout(force);
      }
      await pool.end();
      await observer.end();
      await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
      await admin.end();
      await rm(root, { recursive: true, force: true });
      if (previousDb) require.cache[dbId] = previousDb;
      else delete require.cache[dbId];
      if (originalFlag === undefined)
        delete process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED;
      else process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED = originalFlag;
      if (originalRoot === undefined)
        delete process.env.EZCATER_PORTAL_STATE_DIR;
      else process.env.EZCATER_PORTAL_STATE_DIR = originalRoot;
    });
    await observer.query(
      "CREATE TABLE public.users(id bigint PRIMARY KEY); CREATE TABLE public.stores(id bigint PRIMARY KEY)",
    );
    for (const migration of [
      "0041_ezcater_portal_financials.sql",
      "0042_ezcater_portal_jobs.sql",
      "0043_ezcater_notifications_dry_runs.sql",
      "0044_ezcater_source_snapshots.sql",
      "0045_ezcater_portal_accounts.sql",
      "0047_ezcater_weekly_dry_runs.sql",
    ])
      await observer.query(
        await readFile(
          path.resolve(__dirname, "../../../migrations", migration),
          "utf8",
        ),
      );
    await observer.query(
      "INSERT INTO public.ezcater_portal_settings(account_key) VALUES('mooyah')",
    );
    /* eslint-disable @typescript-eslint/no-require-imports -- Load real application SQL with only the isolated local pool. */
    const wake =
      require("../jobs/workerWake.service") as typeof import("../jobs/workerWake.service");
    const repo =
      require("../../../repositories/ezcaterJobs.repo") as typeof import("../../../repositories/ezcaterJobs.repo");
    /* eslint-enable @typescript-eslint/no-require-imports */
    const local = await import("../jobs/workerControl.service");
    async function until(
      predicate: () => boolean | Promise<boolean>,
      label: string,
    ) {
      const deadline = Date.now() + 8000;
      while (!(await predicate())) {
        assert.equal(failure, "", failure);
        assert.ok(Date.now() < deadline, `Timed out: ${label}`);
        await pause(20);
      }
    }
    function start() {
      child = fork(
        path.join(__dirname, "fixtures/idleWorker.postgres.child.ts"),
        [],
        {
          execArgv: ["--no-warnings", "--import", "tsx"],
          silent: true,
          env: { ...process.env, EZCATER_TEST_DATABASE_URL: url.href },
        },
      );
      child.stderr!.on("data", (chunk) => {
        failure += String(chunk);
      });
      child.on("message", (message: Record<string, unknown>) =>
        messages.push(message),
      );
    }
    const completed = (id: string) =>
      until(
        () => messages.some((m) => m.type === "completed" && m.id === id),
        `run ${id}`,
      );
    const idle = () =>
      until(
        async () => (await local.readWorkerStatus()).state === "idle",
        "healthy idle",
      );
    const report = async () => {
      const id = randomUUID();
      child!.send({ type: "report", id });
      await until(
        () => messages.some((m) => m.type === "report" && m.id === id),
        "query counter",
      );
      return messages.find((m) => m.type === "report" && m.id === id)!;
    };
    start();
    await idle();
    const initial = await local.readWorkerStatus();
    assert.ok(Date.parse(initial.nextWakeAt!) - Date.now() > 21_590_000);
    assert.equal(
      (
        await observer.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory'",
        )
      ).rows[0].n,
      0,
    );

    let release = await wake.beginWorkerWake("rusty_taco");
    const first = await repo.enqueueRun(
      "rusty_taco",
      null,
      "2026-10-01",
      "2026-10-02",
    );
    await pause(200);
    assert.equal(
      (
        await observer.query(
          "SELECT status FROM public.ezcater_portal_runs WHERE id=$1",
          [first.runId],
        )
      ).rows[0].status,
      "queued",
    );
    const requestedAt = Date.now();
    await release();
    await completed(first.runId);
    t.diagnostic(
      `Manual wake completed in ${Date.now() - requestedAt}ms after committed action`,
    );
    await idle();

    release = await wake.beginWorkerWake("mooyah");
    const deferred = await repo.enqueueRun(
      "mooyah",
      null,
      "2026-10-03",
      "2026-10-04",
      "manual",
      { dryRun: true },
    );
    const due = Date.now() + 750;
    await pool.query(
      "UPDATE public.ezcater_portal_runs SET not_before=$2 WHERE id=$1",
      [deferred.runId, new Date(due)],
    );
    await release();
    await completed(deferred.runId);
    const deferredRow = (
      await observer.query(
        "SELECT started_at,attempt FROM public.ezcater_portal_runs WHERE id=$1",
        [deferred.runId],
      )
    ).rows[0];
    assert.ok(new Date(deferredRow.started_at).getTime() >= due);
    assert.equal(deferredRow.attempt, 1);
    await idle();

    release = await wake.beginWorkerWake("dunn_brothers");
    await pool.query(
      "UPDATE public.ezcater_portal_settings SET enabled=true,weekday=$1,time_local='00:00',timezone='UTC',schedule_cursor=$2::date-7 WHERE account_key='dunn_brothers'",
      [new Date().getUTCDay(), new Date().toISOString().slice(0, 10)],
    );
    await release();
    await until(
      async () =>
        (
          await observer.query(
            "SELECT count(*)::int AS n FROM public.ezcater_portal_runs WHERE account_key='dunn_brothers' AND trigger='scheduled' AND status='succeeded'",
          )
        ).rows[0].n === 1,
      "weekly scheduled job",
    );
    await idle();
    release = await wake.beginWorkerWake("dunn_brothers");
    await pool.query(
      "UPDATE public.ezcater_portal_settings SET enabled=false WHERE account_key='dunn_brothers'",
    );
    await release();
    await until(
      async () => (await local.listWakeRequests()).length === 0,
      "schedule update consumed",
    );
    await idle();
    assert.equal(
      (
        await observer.query(
          "SELECT count(*)::int AS n FROM public.ezcater_portal_runs WHERE trigger='scheduled'",
        )
      ).rows[0].n,
      1,
    );

    // Kill just the producer's publication connection while its action is open.
    // The early marker can be consumed; finalization must publish a fresh wake.
    release = await wake.beginWorkerWake("rusty_taco");
    const producer = (
      await observer.query(
        "SELECT pid FROM pg_stat_activity WHERE application_name='ezcater-test-api' AND state='idle in transaction'",
      )
    ).rows[0];
    assert.ok(producer);
    await observer.query("SELECT pg_terminate_backend($1)", [producer.pid]);
    await until(
      async () => (await local.listWakeRequests()).length === 0,
      "early wake acknowledged after barrier loss",
    );
    await idle();
    const late = await repo.enqueueRun(
      "rusty_taco",
      null,
      "2026-10-05",
      "2026-10-06",
    );
    await release();
    await completed(late.runId);
    await idle();

    const hold = randomUUID();
    child!.send({ type: "hold-next", id: hold });
    await until(
      () => messages.some((m) => m.type === "armed" && m.id === hold),
      "arm held payment",
    );
    release = await wake.beginWorkerWake("mooyah");
    const interrupted = await repo.enqueueRun(
      "mooyah",
      null,
      "2026-10-09",
      "2026-10-10",
    );
    await release();
    await until(
      () =>
        messages.some((m) => m.type === "held" && m.id === interrupted.runId),
      "active payment",
    );
    const leader = (
      await observer.query(
        "SELECT pid FROM pg_stat_activity WHERE application_name='ezcater-test-worker' AND state='idle in transaction'",
      )
    ).rows[0];
    assert.ok(leader);
    const lostLeader = new Promise<number | null>((resolve) =>
      child!.once("exit", resolve),
    );
    await observer.query("SELECT pg_terminate_backend($1)", [leader.pid]);
    assert.equal(
      await Promise.race([lostLeader, pause(3000).then(() => "timeout")]),
      1,
      "Ownership loss stops the active owner before continuing work",
    );
    assert.equal(
      (
        await observer.query(
          "SELECT status FROM public.ezcater_portal_runs WHERE id=$1",
          [interrupted.runId],
        )
      ).rows[0].status,
      "running",
    );
    start();
    await completed(interrupted.runId);
    await idle();
    assert.equal(
      (
        await observer.query(
          "SELECT attempt FROM public.ezcater_portal_runs WHERE id=$1",
          [interrupted.runId],
        )
      ).rows[0].attempt,
      2,
    );

    const recovered = await repo.enqueueRun(
      "mooyah",
      null,
      "2026-10-07",
      "2026-10-08",
    );
    await pool.query(
      "UPDATE public.ezcater_portal_runs SET status='running',attempt=2 WHERE id=$1",
      [recovered.runId],
    );
    const exited = new Promise<void>((resolve) =>
      child!.once("exit", () => resolve()),
    );
    child!.kill("SIGKILL");
    await exited;
    start();
    await completed(recovered.runId);
    await idle();
    assert.ok(
      messages.some(
        (m) => m.type === "recovered" && m.runId === recovered.runId,
      ),
    );
    assert.equal(
      (
        await observer.query(
          "SELECT attempt FROM public.ezcater_portal_runs WHERE id=$1",
          [recovered.runId],
        )
      ).rows[0].attempt,
      3,
    );

    const before = await report();
    const databaseHeartbeat = (
      await observer.query(
        "SELECT heartbeat_at::text FROM public.ezcater_portal_worker",
      )
    ).rows[0].heartbeat_at;
    const localHeartbeat = (await local.readWorkerStatus()).heartbeatAt;
    // Exceeds the old 3s poll, 15s SQL heartbeat, 30s local heartbeat and pool idle TTL.
    for (let second = 0; second < 35; second++) {
      assert.equal((await local.readWorkerStatus()).online, true);
      await pause(1000);
    }
    const after = await report();
    assert.equal(
      after.queries,
      before.queries,
      "No worker SQL during real idle time or health probes",
    );
    assert.equal(after.connections, 0, "No held idle database connections");
    assert.equal(
      (
        await observer.query(
          "SELECT heartbeat_at::text FROM public.ezcater_portal_worker",
        )
      ).rows[0].heartbeat_at,
      databaseHeartbeat,
    );
    assert.notEqual(
      (await local.readWorkerStatus()).heartbeatAt,
      localHeartbeat,
      "Local liveness continues without SQL",
    );
    t.diagnostic(
      "35 real seconds idle: zero SQL, zero open worker connections; health remained online",
    );
  },
);
