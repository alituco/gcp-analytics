import assert from "node:assert/strict";
import test from "node:test";
import type { Dashboard, Run } from "../api/types";
import {
  createDashboardPolling,
  DASHBOARD_POLL_MS,
  STARTING_POLL_WINDOW_MS,
  workerAvailable,
  workerLabel,
} from "./dashboardPolling";

function dashboard(): Dashboard {
  return {
    account: { key: "rusty_taco", label: "Rusty Taco", brandKey: "rusty_taco" },
    connection: { status: "connected", checkedAt: null },
    settings: {
      enabled: false,
      weekday: 1,
      timeLocal: "09:00",
      timezone: "America/Phoenix",
    },
    notifications: {
      enabled: false,
      recipients: [],
      transportReady: true,
      issue: null,
    },
    emailHistory: [],
    worker: {
      state: "idle",
      online: false,
      heartbeatAt: null,
      nextWakeAt: null,
    },
    sourceSnapshots: {
      enabled: false,
      uploaded: 0,
      pending: 0,
      uploading: 0,
      failed: 0,
      lastUploadedAt: null,
    },
    runs: [],
    alerts: [],
    payments: [],
  };
}

function run(patch: Partial<Run> = {}): Run {
  return {
    id: "1",
    status: "queued",
    startDate: "2026-10-26",
    endDate: "2026-11-01",
    trigger: "manual",
    paymentCount: null,
    completedPayments: 0,
    orderCount: 0,
    error: null,
    createdAt: "2026-11-02T15:00:00Z",
    startedAt: null,
    finishedAt: null,
    dryRun: false,
    notBefore: null,
    scheduleTimezone: null,
    result: null,
    ...patch,
  };
}

function harness(initial = dashboard()) {
  let now = Date.parse("2026-11-02T15:00:00Z");
  let nextId = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const state = {
    response: initial,
    visible: true,
    paused: false,
    calls: 0,
    seen: [] as Dashboard[],
    errors: [] as unknown[],
    load: null as null | (() => Promise<Dashboard | null>),
  };
  const polling = createDashboardPolling({
    load: async () => {
      state.calls++;
      return state.load ? state.load() : state.response;
    },
    onDashboard: (next) => state.seen.push(next),
    onError: (error) => state.errors.push(error),
    isPaused: () => state.paused,
    isVisible: () => state.visible,
    now: () => now,
    setTimer: (callback, delay) => {
      const id = ++nextId;
      timers.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
  });
  async function flush() {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  }
  return {
    state,
    polling,
    timers,
    flush,
    now: () => now,
    async advance(ms: number) {
      const end = now + ms;
      let iterations = 0;
      while (true) {
        const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!due || due[1].at > end) break;
        assert.ok(++iterations < 2000, "polling did not settle");
        now = due[1].at;
        timers.delete(due[0]);
        due[1].callback();
        await flush();
      }
      now = end;
    },
  };
}

test("healthy idle is available with a stale heartbeat; legacy status remains compatible", () => {
  const worker = dashboard().worker;
  assert.equal(workerAvailable(worker), true);
  assert.equal(workerLabel(worker), "Idle");
  for (const state of ["starting", "working", "offline"] as const) {
    assert.equal(workerAvailable({ ...worker, state }), state !== "offline");
    assert.equal(
      workerLabel({ ...worker, state }),
      state[0].toUpperCase() + state.slice(1),
    );
  }
  assert.equal(workerAvailable({ online: false, heartbeatAt: null }), false);
  assert.equal(workerLabel({ online: true, heartbeatAt: null }), "Online");
});

test("idle makes no automatic requests; explicit refresh reads the latest dashboard", async () => {
  const h = harness();
  await h.polling.refresh();
  await h.advance(6 * 3600000);
  assert.equal(h.state.calls, 1);
  assert.equal(h.timers.size, 0);
  await h.polling.refresh();
  assert.equal(h.state.calls, 2);
});

test("legacy mode retains five-second polling even when hidden", async () => {
  const value = dashboard();
  value.worker = { online: true, heartbeatAt: null };
  const h = harness(value);
  await h.polling.refresh();
  h.state.visible = false;
  h.polling.visibilityChanged();
  await h.advance(15000);
  assert.equal(h.state.calls, 4);
});

test("future queued runs wait locally, then poll when ready", async () => {
  const h = harness();
  h.state.response.runs = [
    run({ notBefore: new Date(h.now() + 7200000).toISOString() }),
  ];
  await h.polling.refresh();
  await h.advance(7199999);
  assert.equal(h.state.calls, 1);
  await h.advance(1);
  assert.equal(h.state.calls, 2);
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.state.calls, 3);
});

test("a known wake discovers work; an unchanged past wake cannot poll forever", async () => {
  const h = harness();
  h.state.response.worker.nextWakeAt = new Date(h.now() + 60000).toISOString();
  await h.polling.refresh();
  await h.advance(59999);
  assert.equal(h.state.calls, 1);
  await h.advance(1);
  assert.equal(h.state.calls, 2);
  await h.advance(STARTING_POLL_WINDOW_MS);
  const calls = h.state.calls;
  await h.advance(6 * 3600000);
  assert.equal(h.state.calls, calls);
  assert.equal(h.timers.size, 0);
});

test("an action bridges stale idle into queued, running and completed states", async () => {
  const h = harness();
  await h.polling.refresh();
  await h.polling.refresh(true);
  assert.equal(h.timers.size, 1);
  h.state.response = { ...dashboard(), runs: [run()] };
  await h.advance(DASHBOARD_POLL_MS);
  h.state.response = { ...dashboard(), runs: [run({ status: "running" })] };
  await h.advance(DASHBOARD_POLL_MS);
  h.state.response = { ...dashboard(), runs: [run({ status: "succeeded" })] };
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(
    h.state.seen.slice(-3).map((value) => value.runs[0].status),
    ["queued", "running", "succeeded"],
  );
});

test("stale idle after an action and stale starting state both have bounded polling", async () => {
  for (const state of ["idle", "starting"] as const) {
    const h = harness();
    h.state.response.worker.state = state;
    await h.polling.refresh(true);
    await h.advance(STARTING_POLL_WINDOW_MS);
    assert.equal(h.timers.size, 0, state);
    const calls = h.state.calls;
    await h.advance(3600000);
    assert.equal(h.state.calls, calls, state);
  }
});

test("queued work and stale login cannot bypass the startup recovery polling limit", async () => {
  for (const activity of ["queued", "verification_required"]) {
    const h = harness();
    h.state.response.worker.state = "starting";
    if (activity === "queued") h.state.response.runs = [run()];
    else h.state.response.connection.status = activity;
    await h.polling.refresh();
    await h.advance(STARTING_POLL_WINDOW_MS);
    const calls = h.state.calls;
    await h.advance(60000);
    assert.equal(h.state.calls, calls, activity);
  }
});

test("returning to a timed-out starting worker opens a fresh observation window", async () => {
  const h = harness();
  h.state.response.worker.state = "starting";
  await h.polling.refresh();
  await h.advance(STARTING_POLL_WINDOW_MS);
  assert.equal(h.timers.size, 0);
  h.state.visible = false;
  h.polling.visibilityChanged();
  h.state.visible = true;
  h.polling.visibilityChanged();
  await h.flush();
  const working = dashboard();
  working.worker.state = "working";
  h.state.response = working;
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.state.seen.at(-1)?.worker.state, "working");
});

test("hiding before the first successful snapshot cancels pending error retries", async () => {
  const h = harness();
  h.state.load = async () => {
    throw new Error("Initial load unavailable");
  };
  await h.polling.refresh();
  const calls = h.state.calls;
  h.state.visible = false;
  h.polling.visibilityChanged();
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.state.calls, calls);
});

test("offline queued/running work and stale login challenges have bounded recovery", async () => {
  for (const activity of [
    "queued",
    "running",
    "verification_required",
  ] as const) {
    const h = harness();
    h.state.response.worker.state = "offline";
    if (activity === "verification_required")
      h.state.response.connection.status = activity;
    else h.state.response.runs = [run({ status: activity })];
    await h.polling.refresh();
    await h.advance(STARTING_POLL_WINDOW_MS);
    assert.equal(h.timers.size, 0, activity);
    const calls = h.state.calls;
    await h.advance(6 * 3600000);
    assert.equal(h.state.calls, calls, activity);

    await h.polling.refresh(true);
    assert.equal(h.state.calls, calls + 1, "an action starts a fresh attempt");
    await h.advance(STARTING_POLL_WINDOW_MS);
    assert.equal(h.timers.size, 0, "the fresh attempt is also bounded");
  }
});

test("cached deadlines cannot bypass an exhausted offline recovery window", async () => {
  for (const deadlineOffset of [-60000, 600000]) {
    const h = harness();
    h.state.response.worker.state = "offline";
    h.state.response.worker.nextWakeAt = new Date(
      h.now() + deadlineOffset,
    ).toISOString();
    h.state.response.runs = [
      run(),
      run({
        id: "future",
        notBefore: new Date(h.now() + 600000).toISOString(),
      }),
    ];
    await h.polling.refresh();
    await h.advance(STARTING_POLL_WINDOW_MS);
    const calls = h.state.calls;
    assert.equal(h.timers.size, 0);
    await h.advance(6 * 3600000);
    assert.equal(h.state.calls, calls);
  }
});

test("repeated fetch failures cannot keep a stale working snapshot polling forever", async () => {
  const h = harness();
  h.state.response.worker.state = "working";
  await h.polling.refresh();
  h.state.load = async () => {
    throw new Error("Unavailable");
  };
  await h.advance(DASHBOARD_POLL_MS + STARTING_POLL_WINDOW_MS);
  assert.ok(
    h.state.errors.length > 1,
    "transient failures receive a recovery window",
  );
  assert.equal(h.timers.size, 0);
  const calls = h.state.calls;
  await h.advance(6 * 3600000);
  assert.equal(h.state.calls, calls);

  h.state.visible = false;
  h.polling.visibilityChanged();
  h.state.visible = true;
  h.polling.visibilityChanged();
  await h.flush();
  assert.equal(
    h.state.calls,
    calls + 1,
    "returning to the page retries immediately",
  );
  await h.advance(STARTING_POLL_WINDOW_MS);
  assert.equal(h.timers.size, 0, "focus does not restart unlimited retries");
});

test("failed initial loads stop after a bounded window before the backend mode is known", async () => {
  const h = harness();
  h.state.load = async () => {
    throw new Error("Unavailable");
  };
  await h.polling.refresh();
  await h.advance(STARTING_POLL_WINDOW_MS);
  assert.equal(h.state.seen.length, 0);
  assert.ok(h.state.errors.length > 1);
  assert.equal(h.timers.size, 0);
  const calls = h.state.calls;
  await h.advance(6 * 3600000);
  assert.equal(h.state.calls, calls);

  h.state.load = null;
  await h.polling.refresh();
  assert.equal(h.state.calls, calls + 1);
  assert.equal(h.state.seen.length, 1);
  assert.equal(h.timers.size, 0, "a healthy idle response settles immediately");
});

test("successful user refresh restores healthy idle deadline scheduling after failures", async () => {
  const h = harness();
  h.state.response.worker.state = "working";
  await h.polling.refresh();
  h.state.load = async () => {
    throw new Error("Unavailable");
  };
  await h.advance(DASHBOARD_POLL_MS + STARTING_POLL_WINDOW_MS);
  assert.equal(h.timers.size, 0);

  h.state.load = null;
  h.state.response = dashboard();
  h.state.response.worker.nextWakeAt = new Date(h.now() + 60000).toISOString();
  await h.polling.refresh();
  const calls = h.state.calls;
  await h.advance(59999);
  assert.equal(h.state.calls, calls);
  await h.advance(1);
  assert.equal(
    h.state.calls,
    calls + 1,
    "healthy idle still discovers scheduled work",
  );
});

test("hidden new-mode pages stop even active polling and refresh when visible", async () => {
  const h = harness();
  h.state.response.worker.state = "working";
  await h.polling.refresh();
  h.state.visible = false;
  h.polling.visibilityChanged();
  await h.advance(60000);
  await h.polling.refresh(true);
  assert.equal(h.state.calls, 1);
  h.state.visible = true;
  h.polling.visibilityChanged();
  await h.flush();
  assert.equal(h.state.calls, 2);
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.state.calls, 3);
});

test("login and pending actionable notifications keep progress visible", async () => {
  for (const status of [
    "connecting",
    "verifying",
    "verification_required",
    "browser_attention_required",
  ]) {
    const h = harness();
    h.state.response.connection.status = status;
    await h.polling.refresh();
    await h.advance(DASHBOARD_POLL_MS);
    assert.equal(h.state.calls, 2, status);
  }
  const h = harness();
  h.state.response.notifications.enabled = true;
  h.state.response.emailHistory = [
    {
      id: "email",
      kind: "email_test",
      status: "pending",
      error: null,
      attempts: 0,
      recipients: [],
      createdAt: new Date(h.now()).toISOString(),
    },
  ];
  h.state.response.alerts = [
    {
      id: "email",
      kind: "email_test",
      message: "Test",
      runId: null,
      createdAt: new Date(h.now()).toISOString(),
      resolvedAt: null,
    },
  ];
  await h.polling.refresh();
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.state.calls, 2);
  h.state.response = { ...h.state.response, alerts: [] };
  await h.advance(DASHBOARD_POLL_MS);
  assert.equal(h.timers.size, 0, "acknowledged notifications no longer poll");
});

test("refreshes never overlap; a superseded read is followed by the action refresh", async () => {
  const h = harness();
  let resolve!: (value: Dashboard | null) => void;
  h.state.load = () =>
    new Promise((done) => {
      resolve = done;
    });
  const first = h.polling.refresh();
  await h.polling.refresh(true);
  assert.equal(h.state.calls, 1);
  h.state.load = null;
  resolve(null);
  await first;
  await h.flush();
  assert.equal(h.state.calls, 2);
  assert.equal(h.state.seen.length, 1);
  assert.equal(h.state.errors.length, 0, "superseded reads are not failures");
});

test("dispose discards a pending account response and clears every timer", async () => {
  const h = harness();
  let resolve!: (value: Dashboard) => void;
  h.state.load = () =>
    new Promise((done) => {
      resolve = done;
    });
  const request = h.polling.refresh();
  h.polling.dispose();
  resolve(dashboard());
  await request;
  await h.advance(60000);
  assert.equal(h.state.seen.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state.calls, 1);
});
