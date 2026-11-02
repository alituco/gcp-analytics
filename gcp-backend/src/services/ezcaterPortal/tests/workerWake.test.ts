import assert from "node:assert/strict";
import { Module } from "node:module";
import test, { type TestContext } from "node:test";

function harness(t: TestContext) {
  const state = {
    enabled: true,
    failWrite: false,
    published: [] as string[],
    clients: 0,
  };
  const holders = new Map<string, FakeClient>();
  const waiting = new Map<string, (() => void)[]>();
  const connections: FakeClient[] = [];
  let consumerWaiting: (() => void) | undefined;
  class FakeClient {
    key: string | undefined;
    destroyed = false;
    statements: string[] = [];
    async query(sql: string, params: unknown[] = []) {
      this.statements.push(sql);
      if (sql.includes("advisory_xact_lock")) {
        this.key = String(params[1]);
        if (sql.includes("pg_try_advisory") && holders.has(this.key))
          return { rows: [{ acquired: false }] };
        if (holders.has(this.key)) {
          const pending = new Promise<void>((resolve) => {
            waiting.set(this.key!, [
              ...(waiting.get(this.key!) || []),
              resolve,
            ]);
          });
          consumerWaiting?.();
          await pending;
        }
        holders.set(this.key, this);
        if (sql.includes("pg_try_advisory"))
          return { rows: [{ acquired: true }] };
      }
      if (sql === "ROLLBACK") this.unlock();
      return { rows: [] };
    }
    unlock() {
      if (this.key && holders.get(this.key) === this) {
        holders.delete(this.key);
        waiting.get(this.key)?.shift()?.();
      }
    }
    release(destroy?: boolean) {
      this.destroyed = destroy === true;
      this.unlock();
    }
  }
  const replacements = [
    [
      "../../../config/db",
      {
        pool: {
          connect: async () => {
            state.clients++;
            const client = new FakeClient();
            connections.push(client);
            return client;
          },
        },
      },
    ],
    [
      "../jobs/workerControl.service",
      {
        idleWorkerEnabled: () => state.enabled,
        writeWakeRequest: async (accountKey: string) => {
          if (state.failWrite) throw new Error("private filesystem path");
          assert.ok(
            holders.has(accountKey),
            "producer must own barrier before publishing",
          );
          state.published.push(accountKey);
        },
      },
    ],
  ] as const;
  const moduleId = require.resolve("../jobs/workerWake.service");
  const ids = [
    ...replacements.map(([name]) => require.resolve(name)),
    moduleId,
  ];
  const previous = ids.map((id) => [id, require.cache[id]] as const);
  t.after(() => {
    for (const [id, original] of previous) {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    }
  });
  delete require.cache[moduleId];
  for (const [name, exports] of replacements) {
    const id = require.resolve(name);
    const replacement = new Module(id);
    replacement.exports = exports;
    replacement.loaded = true;
    require.cache[id] = replacement;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const api: typeof import("../jobs/workerWake.service") = require(moduleId);
  return {
    state,
    api,
    connections,
    onConsumerWaiting: (callback: () => void) => {
      consumerWaiting = callback;
    },
  };
}

test("wake is durable before mutation and cannot be consumed before it finishes", async (t) => {
  const h = harness(t);
  const finish = await h.api.beginWorkerWake("rusty_taco");
  assert.deepEqual(h.state.published, ["rusty_taco"]);
  let passed = false;
  const reachedBarrier = new Promise<void>((resolve) =>
    h.onConsumerWaiting(resolve),
  );
  const consumer = h.api
    .waitForWakeMutations([{ id: "one", accountKey: "rusty_taco" }])
    .then(() => {
      passed = true;
    });
  await reachedBarrier;
  assert.equal(passed, false);
  // Represents completion of both committed queue writes and saved login state.
  await finish();
  await consumer;
  assert.equal(passed, true);
  await finish();
  assert.equal(
    h.connections[0].statements.filter((s) => s === "ROLLBACK").length,
    1,
  );
  assert.ok(h.connections.every((client) => client.destroyed));
});

test("producer crash releases the barrier while preserving its wake request", async (t) => {
  const h = harness(t);
  await h.api.beginWorkerWake("mooyah");
  h.connections[0].release(true);
  await h.api.waitForWakeMutations([{ id: "crash", accountKey: "mooyah" }]);
  assert.deepEqual(h.state.published, ["mooyah"]);
});

test("unavailable wake storage fails before callers can mutate work", async (t) => {
  const h = harness(t);
  h.state.failWrite = true;
  await assert.rejects(
    h.api.beginWorkerWake("dunn_brothers"),
    /^Error: Please wait:/,
  );
  assert.equal(h.connections[0].destroyed, true);
  assert.deepEqual(h.state.published, []);
});

test("rollback mode creates no barrier or wake files", async (t) => {
  const h = harness(t);
  h.state.enabled = false;
  const finish = await h.api.beginWorkerWake("mooyah");
  await finish();
  assert.equal(h.state.clients, 0);
  assert.deepEqual(h.state.published, []);
});

test("duplicate captured requests acquire only one barrier per account", async (t) => {
  const h = harness(t);
  await h.api.waitForWakeMutations([
    { id: "a", accountKey: "rusty_taco" },
    { id: "b", accountKey: "rusty_taco" },
    { id: "c", accountKey: "mooyah" },
  ]);
  assert.equal(h.state.clients, 2);
  assert.ok(h.connections.every((client) => client.destroyed));
});

test("competing API actions release their pool clients instead of waiting on the holder", async (t) => {
  const h = harness(t);
  const finish = await h.api.beginWorkerWake("rusty_taco");
  await Promise.all(
    Array.from({ length: 5 }, () =>
      assert.rejects(h.api.beginWorkerWake("rusty_taco"), /Please wait/),
    ),
  );
  assert.equal(h.connections.filter((client) => client.destroyed).length, 5);
  assert.deepEqual(h.state.published, ["rusty_taco"]);
  await finish();
});
