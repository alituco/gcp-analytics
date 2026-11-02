import assert from "node:assert/strict";
import { Module } from "node:module";
import test, { type TestContext } from "node:test";
import type { ScheduleSettings } from "../jobs/weeklySchedule";

const RECONCILE_MS = 6 * 60 * 60 * 1000;
const schedule: ScheduleSettings = {
  enabled: true,
  weekday: 1,
  timeLocal: "10:00",
  timezone: "America/Phoenix",
};
function stored(patch: Partial<ScheduleSettings> = {}) {
  return {
    ...schedule,
    ...patch,
    cursor: "2026-09-07" as string | null,
    dryRunSchedule: null as ScheduleSettings | null,
    dryRunCursor: null as string | null,
  };
}

/** Stub the database before loading production code; no credentials or I/O. */
function loadWithPool<T>(t: TestContext, target: string, pool: unknown): T {
  const mocks: [string, unknown][] = [
    ["../../../config/db", { pool }],
    ["../jobs/workerControl.service", { IDLE_RECONCILE_MS: RECONCILE_MS }],
  ];
  const ids = [
    ...mocks.map(([name]) => require.resolve(name)),
    require.resolve(target),
  ];
  const previous = ids.map((id) => [id, require.cache[id]] as const);
  t.after(() => {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  });
  for (const [name, exports] of mocks) {
    const id = require.resolve(name);
    const replacement = new Module(id);
    replacement.exports = exports;
    replacement.loaded = true;
    require.cache[id] = replacement;
  }
  delete require.cache[require.resolve(target)];
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Load only after installing the isolated database double.
  return require(target) as T;
}

function harness(t: TestContext) {
  const state = {
    schedules: [] as ReturnType<typeof stored>[],
    readyRuns: false,
    nextRunAt: null as Date | string | null,
    nextNotificationAt: null as Date | string | null,
  };
  const queries: { sql: string; params: unknown[] }[] = [];
  const module = loadWithPool<typeof import("../jobs/workerSchedule.service")>(
    t,
    "../jobs/workerSchedule.service",
    {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        return { rows: [state] };
      },
    },
  );
  return { state, queries, ...module };
}

test("idle state uses one read and sleeps until the six-hour safety check", async (t) => {
  const h = harness(t);
  const now = new Date("2026-09-14T12:00:00Z");
  assert.deepEqual(await h.getWorkerSleepPlan(now), {
    wakeAt: now.getTime() + RECONCILE_MS,
    readyWork: false,
  });
  assert.equal(h.queries.length, 1);
  assert.match(h.queries[0].sql.trim(), /^SELECT/);
  assert.equal(h.queries[0].params[1], now.toISOString());
  assert.ok((h.queries[0].params[0] as string[]).includes("rusty_taco"));
});

test("real and dry-run schedules select the earliest local deadline", async (t) => {
  const h = harness(t);
  h.state.schedules = [
    {
      ...stored(),
      dryRunSchedule: { ...schedule, timeLocal: "09:30" },
      dryRunCursor: "2026-09-07",
    },
  ];
  assert.deepEqual(
    await h.getWorkerSleepPlan(new Date("2026-09-14T16:00:00Z")),
    {
      wakeAt: Date.parse("2026-09-14T16:30:00Z"),
      readyWork: false,
    },
  );
  h.state.schedules[0].dryRunSchedule!.enabled = false;
  assert.equal(
    (await h.getWorkerSleepPlan(new Date("2026-09-14T16:59:59.500Z"))).wakeAt,
    Date.parse("2026-09-14T17:00:00Z"),
  );
});

test("completed and disabled schedules stay asleep; an overdue cursor requests work", async (t) => {
  const h = harness(t);
  const now = new Date("2026-09-14T17:01:00Z");
  h.state.schedules = [stored()];
  assert.deepEqual(await h.getWorkerSleepPlan(now), {
    wakeAt: now.getTime() + 1_000,
    readyWork: true,
  });
  h.state.schedules[0].cursor = "2026-09-14";
  assert.deepEqual(await h.getWorkerSleepPlan(now), {
    wakeAt: now.getTime() + RECONCILE_MS,
    readyWork: false,
  });
  h.state.schedules[0] = stored({ enabled: false });
  assert.equal((await h.getWorkerSleepPlan(now)).readyWork, false);
});

test("a missing initial cursor never schedules historical work", async (t) => {
  const h = harness(t);
  h.state.schedules = [{ ...stored(), cursor: null }];
  const after = new Date("2026-09-14T17:01:00Z");
  assert.deepEqual(await h.getWorkerSleepPlan(after), {
    wakeAt: after.getTime() + RECONCILE_MS,
    readyWork: false,
  });
  assert.equal(
    (await h.getWorkerSleepPlan(new Date("2026-09-14T16:59:00Z"))).wakeAt,
    Date.parse("2026-09-14T17:00:00Z"),
  );
});

test("weekly spring-gap schedule wakes at the first due real minute", async (t) => {
  const h = harness(t);
  h.state.schedules = [
    {
      ...stored({
        weekday: 0,
        timeLocal: "02:30",
        timezone: "America/New_York",
      }),
      cursor: "2026-03-01",
    },
  ];
  assert.equal(
    (await h.getWorkerSleepPlan(new Date("2026-03-08T06:00:00Z"))).wakeAt,
    Date.parse("2026-03-08T07:00:00Z"),
  );
});

test("weekly fall fold wakes once and respects the persisted slot afterward", async (t) => {
  const h = harness(t);
  h.state.schedules = [
    {
      ...stored({
        weekday: 0,
        timeLocal: "01:30",
        timezone: "America/New_York",
      }),
      cursor: "2026-10-25",
    },
  ];
  assert.equal(
    (await h.getWorkerSleepPlan(new Date("2026-11-01T05:00:00Z"))).wakeAt,
    Date.parse("2026-11-01T05:30:00Z"),
  );
  h.state.schedules[0].cursor = "2026-11-01";
  const now = new Date("2026-11-01T06:00:00Z");
  assert.deepEqual(await h.getWorkerSleepPlan(now), {
    wakeAt: now.getTime() + RECONCILE_MS,
    readyWork: false,
  });
});

test("deferred runs and notification retries wake before the safety check", async (t) => {
  const h = harness(t);
  const now = new Date("2026-09-14T12:00:00Z");
  h.state.nextRunAt = new Date("2026-09-14T13:00:00Z");
  h.state.nextNotificationAt = "2026-09-14T12:05:00Z";
  assert.equal(
    (await h.getWorkerSleepPlan(now)).wakeAt,
    Date.parse(h.state.nextNotificationAt),
  );
  h.state.nextNotificationAt = null;
  assert.equal(
    (await h.getWorkerSleepPlan(now)).wakeAt,
    h.state.nextRunAt.getTime(),
  );
  h.state.nextRunAt = "2026-09-16T12:00:00Z";
  assert.equal(
    (await h.getWorkerSleepPlan(now)).wakeAt,
    now.getTime() + RECONCILE_MS,
  );
});

test("ready queue and overdue notification produce a bounded immediate wake", async (t) => {
  const h = harness(t);
  const now = new Date("2026-09-14T12:00:00Z");
  h.state.readyRuns = true;
  assert.deepEqual(await h.getWorkerSleepPlan(now), {
    wakeAt: now.getTime() + 1_000,
    readyWork: true,
  });
  h.state.readyRuns = false;
  h.state.nextNotificationAt = "2026-09-14T11:00:00Z";
  assert.deepEqual(await h.getWorkerSleepPlan(now), {
    wakeAt: now.getTime() + 1_000,
    readyWork: false,
  });
  const sql = h.queries[0].sql;
  assert.match(
    sql,
    /status='queued' AND \(not_before IS NULL OR not_before<=\$2::timestamptz\)/,
  );
  assert.match(sql, /s\.email_enabled/);
  assert.match(sql, /notification_status IN \('pending','failed'\)/);
  assert.match(sql, /notification_attempts<3/);
  assert.match(sql, /resolved_at IS NULL AND a\.acknowledged_at IS NULL/);
  assert.match(sql, /a\.kind<>'worker_offline'/);
});

function repositoryHarness(t: TestContext, row = stored()) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("SELECT enabled")) return { rows: [row] };
      if (/^(INSERT|UPDATE)/.test(sql)) writes.push({ sql, params });
      if (sql.includes("SET schedule_cursor=")) row.cursor = String(params[0]);
      if (sql.includes("SET dry_run_schedule_cursor="))
        row.dryRunCursor = String(params[0]);
      return { rows: [] };
    },
    release() {},
  };
  const repo = loadWithPool<
    typeof import("../../../repositories/ezcaterJobs.repo")
  >(t, "../../../repositories/ezcaterJobs.repo", {
    connect: async () => client,
  });
  return { row, writes, repo };
}

test("schedule scans do not rewrite unchanged real or dry-run cursors", async (t) => {
  const h = repositoryHarness(t, {
    ...stored(),
    dryRunSchedule: { ...schedule },
    dryRunCursor: "2026-09-07",
  });
  await h.repo.enqueueAccountSchedule(
    "rusty_taco",
    new Date("2026-09-14T16:59:00Z"),
  );
  assert.equal(h.writes.length, 0);
  await h.repo.enqueueAccountSchedule(
    "rusty_taco",
    new Date("2026-09-14T17:00:00Z"),
  );
  assert.equal(
    h.writes.filter((entry) => entry.sql.startsWith("INSERT")).length,
    2,
  );
  assert.equal(
    h.writes.filter((entry) => entry.sql.startsWith("UPDATE")).length,
    2,
  );
  h.writes.length = 0;
  await h.repo.enqueueAccountSchedule(
    "rusty_taco",
    new Date("2026-09-14T17:01:00Z"),
  );
  assert.equal(h.writes.length, 0);
});

test("initial schedule cursors are still persisted without historical runs", async (t) => {
  const h = repositoryHarness(t, {
    ...stored(),
    cursor: null,
    dryRunSchedule: { ...schedule },
    dryRunCursor: null,
  });
  await h.repo.enqueueAccountSchedule(
    "rusty_taco",
    new Date("2026-09-14T17:01:00Z"),
  );
  assert.equal(h.writes.length, 2);
  assert.ok(h.writes.every((entry) => entry.sql.startsWith("UPDATE")));
  assert.equal(h.row.cursor, "2026-09-14");
  assert.equal(h.row.dryRunCursor, "2026-09-14");
});
