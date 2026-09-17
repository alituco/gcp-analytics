import assert from "node:assert/strict";
import { Module } from "node:module";
import test, { type TestContext } from "node:test";

function harness(t: TestContext) {
  const state = {
    online: false,
    missing: false,
    locked: true,
    error: false,
    released: 0,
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
    ["../../../config/db", { pool: { connect: async () => client } }],
    [
      "../config/accounts",
      {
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
  return { state, api };
}
test("missing/stale scraper heartbeat is detected from API without calling the worker", async (t) => {
  const { state, api } = harness(t);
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
  const { state, api } = harness(t);
  await api.checkPortalWorker();
  state.online = true;
  await api.checkPortalWorker();
  assert.equal(state.incidents.size, 0);
  assert.equal(state.delivered.length, 3);
  assert.equal(state.queries.at(-1), "COMMIT");
});
test("monitor lock and database failures release clients without sending misleading alerts", async (t) => {
  const { state, api } = harness(t);
  state.locked = false;
  await api.checkPortalWorker();
  state.locked = true;
  state.error = true;
  await assert.rejects(api.checkPortalWorker());
  assert.equal(state.delivered.length, 0);
  assert.equal(state.released, 2);
  assert.equal(state.queries.at(-1), "ROLLBACK");
});
