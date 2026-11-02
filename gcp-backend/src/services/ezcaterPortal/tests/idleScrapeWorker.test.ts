import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import {
  runIdleWorkerLoop,
  type IdleWorkerDependencies,
} from "../jobs/idleScrapeWorker.service";
import type { WakeRequest, WorkerControl } from "../jobs/workerControl.service";

const SIX_HOURS = 6 * 60 * 60 * 1000;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.fail("Expected worker checkpoint was not reached");
}

/** An in-memory queue and local control; importing the pure loop never loads pg. */
function harness(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date", "setInterval", "setTimeout"],
    now: Date.parse("2026-11-02T12:00:00Z"),
  });
  const signalCounts = {
    SIGINT: process.listenerCount("SIGINT"),
    SIGTERM: process.listenerCount("SIGTERM"),
  };
  t.after(() => {
    assert.equal(process.listenerCount("SIGINT"), signalCounts.SIGINT);
    assert.equal(process.listenerCount("SIGTERM"), signalCounts.SIGTERM);
  });
  const state = {
    queue: [] as { id: string; accountKey: string }[],
    abandoned: [] as { id: string; account_key: string }[],
    processed: [] as string[],
    restarts: [] as string[],
    wakes: [] as WakeRequest[],
    acknowledged: [] as string[],
    events: [] as string[],
    sql: [] as string[],
    waits: [] as number[],
    updates: [] as Parameters<WorkerControl["update"]>[0][],
    closed: false,
    browsersClosed: 0,
    ownershipLost: 0,
    failPing: false,
    pendingPing: undefined as Promise<void> | undefined,
    onUpdate: undefined as
      | ((
          status: Parameters<WorkerControl["update"]>[0],
        ) => void | Promise<void>)
      | undefined,
  };
  const waiters = new Set<() => void>();
  const control: WorkerControl = {
    async update(status) {
      state.updates.push(status);
      state.events.push(`state:${status.state}`);
      await state.onUpdate?.(status);
    },
    waitUntil(deadline) {
      state.waits.push(deadline);
      if (state.wakes.length || deadline <= Date.now())
        return Promise.resolve();
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, deadline - Date.now());
        waiters.add(finish);
      });
    },
    wake() {
      for (const finish of [...waiters]) finish();
    },
    async close() {
      state.events.push("control:close");
      state.closed = true;
      control.wake();
    },
  };
  class Leader extends EventEmitter {
    released = false;
    async query(sql: string) {
      assert.equal(this.released, false, "queries never use a released leader");
      const normalized = sql.replace(/\s+/g, " ").trim();
      state.sql.push(normalized);
      state.events.push(`sql:${normalized}`);
      if (sql === "SELECT 1") {
        if (state.failPing) throw new Error("leader disconnected");
        await state.pendingPing;
      }
      return {
        rows: sql.includes("pg_try_advisory") ? [{ acquired: true }] : [],
      };
    }
    release(destroy: boolean) {
      assert.equal(destroy, true);
      assert.equal(this.released, false);
      this.released = true;
      state.events.push("leader:release");
    }
  }
  const clients: Leader[] = [];
  const pool = {
    async connect() {
      state.events.push("leader:connect");
      const client = new Leader();
      clients.push(client);
      return client;
    },
    async query(sql: string) {
      assert.ok(
        clients.some((client) => !client.released),
        "database work requires awake leadership",
      );
      const normalized = sql.replace(/\s+/g, " ").trim();
      state.sql.push(normalized);
      state.events.push(`sql:${normalized}`);
      if (sql.includes("Resuming after worker restart")) {
        const rows = state.abandoned.splice(0);
        state.queue.push(
          ...rows.map((row) => ({ id: row.id, accountKey: row.account_key })),
        );
        return { rows };
      }
      if (sql.includes("RETURNING id")) {
        const run = state.queue.shift();
        return { rows: run ? [{ id: run.id }] : [] };
      }
      return { rows: [] };
    },
  };
  const deps: IdleWorkerDependencies = {
    pool: pool as unknown as IdleWorkerDependencies["pool"],
    workerLock: 72261002,
    createControl: async () => control,
    listWakes: async () => [...state.wakes],
    waitForMutations: async () => {
      state.events.push("mutations:ready");
    },
    acknowledge: async (requests) => {
      state.acknowledged.push(...requests.map((request) => request.id));
      const ids = new Set(requests.map((request) => request.id));
      state.wakes = state.wakes.filter((request) => !ids.has(request.id));
      state.events.push("wakes:acknowledge");
    },
    enqueueSchedules: async () => {
      state.events.push("schedules:enqueue");
    },
    processRun: async (id) => {
      state.processed.push(id);
      state.events.push(`run:${id}`);
    },
    deliverAlerts: async () => false,
    sleepPlan: async () => ({
      readyWork: state.queue.length > 0,
      wakeAt: Date.now() + SIX_HOURS,
    }),
    restarted: async (accountKey, runId) => {
      state.restarts.push(`${accountKey}:${runId}`);
    },
    closeBrowsers: () => {
      state.browsersClosed++;
      state.events.push("browsers:close");
    },
    ownershipLost: () => {
      state.ownershipLost++;
    },
  };
  return { state, clients, control, deps };
}

test("one awake cycle drains three accounts and recovers saved running work", async (t) => {
  const h = harness(t);
  h.state.queue.push(
    { id: "mooyah-run", accountKey: "mooyah" },
    { id: "rusty-run", accountKey: "rusty_taco" },
  );
  h.state.abandoned.push({ id: "dunn-run", account_key: "dunn_brothers" });
  await runIdleWorkerLoop(h.deps, { once: true });
  assert.deepEqual(h.state.processed, ["mooyah-run", "rusty-run", "dunn-run"]);
  assert.deepEqual(h.state.restarts, ["dunn_brothers:dunn-run"]);
  assert.equal(h.clients.length, 1);
  assert.equal(h.clients[0].released, true);
  assert.equal(h.state.browsersClosed, 1);
  assert.equal(h.state.closed, true);
});

test("successful authentication requeues and processes work without an idle transition", async (t) => {
  const h = harness(t);
  let deliveries = 0;
  h.deps.deliverAlerts = async () => {
    if (deliveries++ === 0)
      h.state.queue.push({ id: "resumed-run", accountKey: "rusty_taco" });
    return false;
  };
  await runIdleWorkerLoop(h.deps, { once: true });
  assert.deepEqual(h.state.processed, ["resumed-run"]);
  assert.equal(deliveries, 2);
  assert.equal(h.clients.length, 1);
  assert.equal(
    h.state.updates.some((status) => status.state === "idle"),
    false,
  );
});

test("six-hour idle waiting performs zero SQL and retains no database heartbeat", async (t) => {
  const h = harness(t);
  h.control.waitUntil = async (deadline) => {
    assert.equal(h.clients[0].released, true);
    assert.equal(deadline - Date.now(), SIX_HOURS);
    const before = [...h.state.sql];
    t.mock.timers.tick(SIX_HOURS);
    await Promise.resolve();
    assert.deepEqual(h.state.sql, before);
    process.emit("SIGTERM");
  };
  await runIdleWorkerLoop(h.deps);
  const before = h.state.sql.length;
  t.mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(h.state.sql.length, before);
  assert.equal(h.clients.length, 1);
  assert.equal(h.state.closed, true);
});

test("a durable marker arriving during the idle transition is processed immediately", async (t) => {
  const h = harness(t);
  h.state.onUpdate = (status) => {
    if (status.state === "idle") {
      h.state.wakes.push({ id: "transition-wake", accountKey: "mooyah" });
      h.state.queue.push({ id: "transition-run", accountKey: "mooyah" });
    }
  };
  h.deps.processRun = async (id) => {
    h.state.processed.push(id);
    process.emit("SIGTERM");
  };
  await runIdleWorkerLoop(h.deps);
  assert.deepEqual(h.state.processed, ["transition-run"]);
  assert.deepEqual(h.state.acknowledged, ["transition-wake"]);
  assert.equal(h.clients.length, 2);
  assert.equal(h.state.waits.length, 1);
  assert.ok(h.clients.every((client) => client.released));
});

test("login waiting keeps the same leader and browser owner until login settles", async (t) => {
  const h = harness(t);
  let ticks = 0;
  h.deps.deliverAlerts = async () => ++ticks < 3;
  h.control.waitUntil = async (deadline) => {
    assert.equal(deadline - Date.now(), 3_000);
    assert.equal(h.clients.length, 1);
    assert.equal(h.clients[0].released, false);
    assert.equal(h.state.browsersClosed, 0);
    t.mock.timers.tick(3_000);
  };
  await runIdleWorkerLoop(h.deps, { once: true });
  assert.equal(ticks, 3);
  assert.equal(h.state.browsersClosed, 1);
});

test("wake acknowledgement waits for mutation completion and successful processing", async (t) => {
  const h = harness(t);
  const mutation = deferred();
  h.state.wakes.push({ id: "mutation-wake", accountKey: "rusty_taco" });
  let waiting = false;
  h.deps.waitForMutations = async () => {
    waiting = true;
    await mutation.promise;
  };
  const running = runIdleWorkerLoop(h.deps, { once: true });
  await until(() => waiting);
  assert.equal(h.state.events.includes("schedules:enqueue"), false);
  assert.equal(h.state.acknowledged.length, 0);
  h.state.queue.push({ id: "committed-run", accountKey: "rusty_taco" });
  mutation.resolve();
  await running;
  assert.deepEqual(h.state.processed, ["committed-run"]);
  assert.deepEqual(h.state.acknowledged, ["mutation-wake"]);
  assert.ok(
    h.state.events.indexOf("run:committed-run") <
      h.state.events.indexOf("wakes:acknowledge"),
  );
});

test("release joins an in-flight heartbeat before destroying its connection", async (t) => {
  const h = harness(t);
  const run = deferred();
  const ping = deferred();
  h.state.queue.push({ id: "slow-run", accountKey: "mooyah" });
  let processing = false;
  h.deps.processRun = async () => {
    processing = true;
    await run.promise;
  };
  const running = runIdleWorkerLoop(h.deps, { once: true });
  await until(() => processing);
  h.state.pendingPing = ping.promise;
  t.mock.timers.tick(15_000);
  await Promise.resolve();
  process.emit("SIGTERM");
  run.resolve();
  await until(() => h.state.events.includes("wakes:acknowledge"));
  assert.equal(h.clients[0].released, false);
  ping.resolve();
  await running;
  const release = h.state.events.indexOf("leader:release");
  assert.ok(
    h.state.events
      .slice(0, release)
      .some((event) =>
        event.startsWith("sql:INSERT INTO public.ezcater_portal_worker"),
      ),
  );
  assert.equal(
    h.state.events.slice(release).some((event) => event.startsWith("sql:")),
    false,
  );
  const before = h.state.sql.length;
  t.mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(h.state.sql.length, before);
});

test("SIGTERM keeps leadership heartbeats alive while an active payment finishes", async (t) => {
  const h = harness(t);
  const run = deferred();
  h.state.queue.push({ id: "finishing-payment", accountKey: "mooyah" });
  let processing = false;
  h.deps.processRun = async () => {
    processing = true;
    await run.promise;
  };
  const running = runIdleWorkerLoop(h.deps);
  await until(() => processing);
  process.emit("SIGTERM");
  const before = h.state.sql.filter((sql) => sql === "SELECT 1").length;
  try {
    t.mock.timers.tick(30_000);
    for (let index = 0; index < 10; index++) await Promise.resolve();
    assert.ok(
      h.state.sql.filter((sql) => sql === "SELECT 1").length > before,
      "graceful shutdown must keep the leader transaction alive until active processing completes",
    );
    assert.equal(h.clients[0].released, false);
  } finally {
    run.resolve();
    await running;
  }
  assert.equal(h.clients[0].released, true);
});

test("leadership failure invokes the abort hook and cleans up without claiming work", async (t) => {
  const h = harness(t);
  h.state.failPing = true;
  h.state.queue.push({ id: "unclaimed-run", accountKey: "rusty_taco" });
  await assert.rejects(
    runIdleWorkerLoop(h.deps, { once: true }),
    /leader disconnected/,
  );
  assert.equal(h.state.ownershipLost, 1);
  assert.equal(h.state.processed.length, 0);
  assert.equal(h.clients[0].released, true);
  assert.equal(h.clients[0].listenerCount("error"), 0);
  assert.equal(h.state.closed, true);
  assert.equal(h.state.browsersClosed, 1);
});

test("a leader error during active work invokes the abort hook before another claim", async (t) => {
  const h = harness(t);
  const finish = deferred();
  h.state.queue.push(
    { id: "active-run", accountKey: "mooyah" },
    { id: "leave-queued", accountKey: "rusty_taco" },
  );
  h.deps.processRun = async (id) => {
    h.state.processed.push(id);
    h.clients[0].emit("error", new Error("connection lost"));
    await finish.promise;
  };
  const running = runIdleWorkerLoop(h.deps);
  await until(() => h.state.ownershipLost === 1);
  try {
    const before = h.state.sql.length;
    t.mock.timers.tick(30_000);
    for (let index = 0; index < 10; index++) await Promise.resolve();
    assert.equal(
      h.state.sql.length,
      before,
      "lost ownership must stop heartbeat writes",
    );
  } finally {
    finish.resolve();
    await running;
  }
  assert.equal(h.state.ownershipLost, 1);
  assert.deepEqual(h.state.processed, ["active-run"]);
  assert.equal(h.state.queue.length, 1);
  assert.equal(h.clients[0].listenerCount("error"), 0);
  assert.equal(h.clients[0].released, true);
  assert.equal(h.state.closed, true);
});

test("processing failures preserve wake markers and clean up all lifecycle resources", async (t) => {
  const h = harness(t);
  h.state.wakes.push({ id: "retry-wake", accountKey: "mooyah" });
  h.state.queue.push({ id: "failed-run", accountKey: "mooyah" });
  h.deps.processRun = async () => {
    throw new Error("processing failed");
  };
  await assert.rejects(runIdleWorkerLoop(h.deps), /processing failed/);
  assert.equal(h.state.wakes.length, 1);
  assert.equal(h.state.acknowledged.length, 0);
  assert.equal(h.clients[0].released, true);
  assert.equal(h.state.closed, true);
  assert.equal(h.state.browsersClosed, 1);
});

test("SIGTERM during the idle transition cannot be lost before waiting starts", async (t) => {
  const h = harness(t);
  h.state.onUpdate = (status) => {
    if (status.state === "idle") process.emit("SIGTERM");
  };
  h.control.waitUntil = async () => {
    assert.fail("A stopped worker must not begin an idle wait");
  };
  await runIdleWorkerLoop(h.deps);
  assert.equal(h.state.closed, true);
  assert.equal(h.clients.length, 1);
});

test("SIGTERM interrupts an already registered local idle wait", async (t) => {
  const h = harness(t);
  const running = runIdleWorkerLoop(h.deps);
  await until(() => h.state.waits.length === 1);
  const queries = h.state.sql.length;
  process.emit("SIGTERM");
  await running;
  assert.equal(h.state.sql.length, queries);
  assert.equal(h.clients.length, 1);
  assert.equal(h.state.closed, true);
  assert.equal(h.state.browsersClosed, 1);
});

test("SIGTERM while waiting for API mutation completion does not claim a new run", async (t) => {
  const h = harness(t);
  h.state.queue.push({ id: "leave-queued", accountKey: "rusty_taco" });
  h.deps.waitForMutations = async () => {
    process.emit("SIGTERM");
  };
  await runIdleWorkerLoop(h.deps);
  assert.equal(h.state.processed.length, 0);
  assert.equal(h.state.queue.length, 1);
  assert.equal(h.clients[0].released, true);
  assert.equal(h.state.closed, true);
});
