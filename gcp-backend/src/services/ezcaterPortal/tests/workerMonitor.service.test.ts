import assert from "node:assert/strict";
import { Module } from "node:module";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";

async function harness(t: TestContext) {
  const directory = await mkdtemp("/tmp/ec-monitor-");
  t.after(async () => {
    await chmod(path.join(directory, "worker-control"), 0o700).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      },
    );
    await rm(directory, { recursive: true, force: true });
  });
  const state = {
    idle: false,
    online: false,
    missing: false,
    locked: true,
    error: false,
    localError: false,
    released: 0,
    connections: 0,
    queries: [] as string[],
    incidents: new Set<string>(),
    delivered: [] as string[],
  };
  const client = {
    query: async (sql: string, args?: string[]) => {
      state.queries.push(sql);
      if (sql.includes("pg_try_advisory"))
        return { rows: [{ acquired: state.locked }] };
      if (sql.includes("SELECT heartbeat_at")) {
        if (state.error) throw new Error("private db error");
        return { rows: state.missing ? [] : [{ online: state.online }] };
      }
      if (sql.startsWith("UPDATE"))
        state.incidents.delete(args![0] + ":worker:offline");
      return { rows: [] };
    },
    release: () => state.released++,
  };
  const replacements = [
    [
      "../config/runtime",
      {
        portalEnabled: () => true,
        validateRuntimeConfiguration: () => undefined,
      },
    ],
    [
      "../../../config/db",
      {
        pool: {
          connect: async () => {
            state.connections++;
            return client;
          },
        },
      },
    ],
    [
      "../jobs/workerControl.service",
      {
        idleWorkerEnabled: () => state.idle,
        readWorkerStatus: async () => {
          if (state.localError)
            throw Object.assign(new Error("private socket/path failure"), {
              code: "EACCES",
            });
          return { online: state.online };
        },
      },
    ],
    [
      "../config/accounts",
      {
        legacyStorageRoot: () => directory,
        listPortalAccounts: () =>
          ["rusty_taco", "dunn_brothers", "mooyah"].map((key) => ({ key })),
      },
    ],
    [
      "../jobs/notifications.service",
      {
        createNotification: async (
          account: string,
          kind: string,
          _message: string,
          _run: null,
          key: string,
        ) => {
          assert.equal(kind, "worker_offline");
          state.incidents.add(account + ":" + key);
        },
        deliverNotifications: async (account: string, monitor: boolean) => {
          assert.equal(monitor, true);
          state.delivered.push(account);
        },
      },
    ],
  ] as const;
  const ids = [
    ...replacements.map(([id]) => require.resolve(id)),
    require.resolve("../jobs/workerMonitor.service"),
  ];
  const old = ids.map((id) => [id, require.cache[id]] as const);
  t.after(() => {
    for (const [id, cached] of old) {
      if (cached) require.cache[id] = cached;
      else delete require.cache[id];
    }
  });
  delete require.cache[ids.at(-1)!];
  for (const [name, exports] of replacements) {
    const id = require.resolve(name);
    const mod = new Module(id);
    mod.exports = exports;
    mod.loaded = true;
    require.cache[id] = mod;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const api: typeof import("../jobs/workerMonitor.service") = require("../jobs/workerMonitor.service");
  return { state, api, directory };
}
test("missing/stale scraper heartbeat is detected from API without calling the worker", async (t) => {
  const { state, api } = await harness(t);
  state.missing = true;
  await api.checkPortalWorker();
  state.missing = false;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 3);
  assert.deepEqual(state.delivered.slice(0, 3), [
    "rusty_taco",
    "dunn_brothers",
    "mooyah",
  ]);
  assert.equal(state.released, 2);
});
test("healthy worker resolves previous offline incident", async (t) => {
  const { state, api } = await harness(t);
  await api.checkPortalWorker();
  state.online = true;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 0);
  assert.equal(state.delivered.length, 3);
  assert.equal(state.queries.at(-1), "COMMIT");
});
test("monitor lock and database failures release clients without sending misleading alerts", async (t) => {
  const { state, api } = await harness(t);
  state.locked = false;
  await api.checkPortalWorker();
  state.locked = true;
  state.error = true;
  await assert.rejects(api.checkPortalWorker());
  assert.equal(state.delivered.length, 0);
  assert.equal(state.released, 2);
  assert.equal(state.queries.at(-1), "ROLLBACK");
});

test("healthy idle worker monitoring makes zero database calls", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  state.online = true;
  for (let index = 0; index < 10; index++) await api.checkPortalWorker();
  assert.equal(state.connections, 0);
  assert.deepEqual(state.queries, []);
  assert.deepEqual(state.delivered, []);
});

test("idle mode retries offline alerts, resolves recovery once, then returns to zero database calls", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  await api.checkPortalWorker();
  now += 180_000;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.connections, 2);
  assert.equal(state.incidents.size, 3);
  assert.equal(state.delivered.length, 6);
  assert.ok(state.queries.every((sql) => !sql.includes("SELECT heartbeat_at")));
  state.online = true;
  await api.checkPortalWorker();
  assert.equal(state.connections, 3);
  assert.equal(state.incidents.size, 0);
  const count = state.queries.length;
  await api.checkPortalWorker();
  assert.equal(state.connections, 3);
  assert.equal(state.queries.length, count);
});

test("idle mode resolves an incident after the API monitor module restarts", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  await api.checkPortalWorker();
  now += 180_000;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 3);
  delete require.cache[require.resolve("../jobs/workerMonitor.service")];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const restarted: typeof api = require("../jobs/workerMonitor.service");
  state.online = true;
  await restarted.checkPortalWorker();
  assert.equal(state.incidents.size, 0);
  const connections = state.connections;
  await restarted.checkPortalWorker();
  assert.equal(state.connections, connections);
});

test("API startup retains the three-minute worker grace period", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  state.online = true;
  let now = 1_000;
  let tick: () => void = () => undefined;
  t.mock.method(Date, "now", () => now);
  t.mock.method(global, "setInterval", (callback: () => void, ms: number) => {
    assert.equal(ms, 60_000);
    tick = callback;
    return { unref() {} };
  });
  api.startPortalWorkerMonitor();
  now += 179_999;
  tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.connections, 0);
  now += 1;
  tick();
  // The check includes local filesystem operations before the database call.
  for (let attempt = 0; attempt < 100 && !state.connections; attempt++) {
    tick();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(state.connections, 1);
});

test("brief local health failure and recovery make zero database calls and reset the outage clock", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  await api.checkPortalWorker();
  now += 1_000;
  state.online = true;
  await api.checkPortalWorker();
  now += 180_000;
  state.online = false;
  await api.checkPortalWorker();
  now += 179_999;
  await api.checkPortalWorker();
  assert.equal(state.connections, 0);
  assert.equal(state.delivered.length, 0);
  now += 1;
  await api.checkPortalWorker();
  assert.equal(state.connections, 1);
  assert.equal(state.delivered.length, 3);
});

test("persistent local read errors receive the outage grace and recover without exposing their details", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  state.localError = true;
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const diagnostics: string[] = [];
  t.mock.method(console, "warn", (message: string) =>
    diagnostics.push(message),
  );
  await api.checkPortalWorker();
  assert.equal(state.connections, 0);
  now += 180_000;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 3);
  state.localError = false;
  state.online = true;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 0);
  assert.equal(state.connections, 2);
  assert.ok(diagnostics.length > 0);
  assert.ok(diagnostics.every((line) => line.includes("CONFIGURATION_FAILED")));
  assert.ok(diagnostics.every((line) => !line.includes("private")));
});

test("marker write failure cannot suppress offline alerts or their eventual recovery", async (t) => {
  const { state, api, directory } = await harness(t);
  const control = path.join(directory, "worker-control");
  await mkdir(control, { mode: 0o700 });
  await chmod(control, 0o500);
  t.mock.method(console, "warn", () => undefined);
  state.idle = true;
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  await api.checkPortalWorker();
  now += 180_000;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 3);
  assert.equal(state.connections, 1);
  state.online = true;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 0);
  assert.equal(state.connections, 2);
});

test("successful recovery does not poll SQL when its persisted marker cannot be deleted", async (t) => {
  const { state, api, directory } = await harness(t);
  const control = path.join(directory, "worker-control");
  await mkdir(control, { mode: 0o700 });
  await writeFile(path.join(control, "monitor-offline"), "reconcile\n");
  await chmod(control, 0o500);
  t.mock.method(console, "warn", () => undefined);
  state.idle = true;
  state.online = true;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.connections, 1);
});

test("a later incident marker is reconciled once after an earlier successful recovery", async (t) => {
  const { state, api, directory } = await harness(t);
  const control = path.join(directory, "worker-control");
  const marker = path.join(control, "monitor-offline");
  await mkdir(control, { mode: 0o700 });
  await writeFile(marker, "reconcile\n");
  state.idle = true;
  state.online = true;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.connections, 1);
  // Another API instance can report an outage after this process reconciles.
  state.incidents.add("rusty_taco:worker:offline");
  await writeFile(marker, "reconcile\n");
  await api.checkPortalWorker();
  assert.equal(state.connections, 2);
  assert.equal(state.incidents.size, 0);
  const queries = state.queries.length;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.connections, 2);
  assert.equal(state.queries.length, queries);
});

test("startup reconciles legacy offline rows once and retains retry through lock contention", async (t) => {
  const { state, api } = await harness(t);
  state.idle = true;
  state.online = true;
  state.locked = false;
  for (const account of ["rusty_taco", "dunn_brothers", "mooyah"])
    state.incidents.add(account + ":worker:offline");
  let now = 1_000;
  let tick: () => void = () => undefined;
  t.mock.method(Date, "now", () => now);
  t.mock.method(global, "setInterval", (callback: () => void) => {
    tick = callback;
    return { unref() {} };
  });
  api.startPortalWorkerMonitor();
  now += 180_000;
  tick();
  for (let attempt = 0; attempt < 100 && state.released < 1; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal(state.released, 1);
  assert.equal(state.incidents.size, 3);
  state.locked = true;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 0);
  const queries = state.queries.length;
  await api.checkPortalWorker();
  await api.checkPortalWorker();
  assert.equal(state.queries.length, queries);
  assert.equal(state.connections, 2);
});
