import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Module } from "node:module";
import test, { type TestContext } from "node:test";

function harness(t: TestContext) {
  const state = {
    enabled: true,
    failWrite: false,
    published: [] as string[],
    requests: [] as { id: string; accountKey: string }[],
    clients: 0,
  };
  const holders = new Map<string, FakeClient>();
  const waiting = new Map<string, (() => void)[]>();
  const connections: FakeClient[] = [];
  let consumerWaiting: (() => void) | undefined;
  class FakeClient extends EventEmitter {
    key: string | undefined;
    destroyed = false;
    statements: string[] = [];
    failRollback = false;
    onRollback: (() => void) | undefined;
    onRelease: (() => void) | undefined;
    pendingReject: ((error: Error) => void) | undefined;
    async query(sql: string, params: unknown[] = []) {
      this.statements.push(sql);
      if (sql.includes("advisory_xact_lock")) {
        this.key = String(params[1]);
        if (sql.includes("pg_try_advisory") && holders.has(this.key))
          return { rows: [{ acquired: false }] };
        if (holders.has(this.key)) {
          const pending = new Promise<void>((resolve, reject) => {
            this.pendingReject = reject;
            waiting.set(this.key!, [
              ...(waiting.get(this.key!) || []),
              resolve,
            ]);
          });
          consumerWaiting?.();
          try {
            await pending;
          } finally {
            this.pendingReject = undefined;
          }
        }
        holders.set(this.key, this);
        if (sql.includes("pg_try_advisory"))
          return { rows: [{ acquired: true }] };
      }
      if (sql === "ROLLBACK") {
        this.onRollback?.();
        if (this.failRollback) throw new Error("private rollback failure");
        this.unlock();
      }
      return { rows: [] };
    }
    unlock() {
      if (this.key && holders.get(this.key) === this) {
        holders.delete(this.key);
        waiting.get(this.key)?.shift()?.();
      }
    }
    release(destroy?: boolean) {
      assert.equal(
        this.destroyed,
        false,
        "a checked-out client is released only once",
      );
      this.destroyed = destroy === true;
      this.unlock();
      this.onRelease?.();
      this.emit("end");
    }
    disconnect() {
      this.unlock();
      const error = new Error("publication barrier lost");
      this.emit("error", error);
      this.pendingReject?.(error);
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
            holders.has(accountKey) || state.published.includes(accountKey),
            "producer must own a barrier for the initial publication",
          );
          state.published.push(accountKey);
          state.requests.push({
            id: `wake-${state.published.length}`,
            accountKey,
          });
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

test("a disconnected publication barrier does not crash the API action", async (t) => {
  const h = harness(t);
  const finish = await h.api.beginWorkerWake("rusty_taco");
  try {
    // pg-pool removes its own error listener while a client is checked out.
    // A connection loss between BEGIN and the route's finalizer therefore
    // reaches this client even while the mutation uses a different connection.
    assert.doesNotThrow(() => {
      h.connections[0].disconnect();
    });
  } finally {
    await finish();
  }
  assert.equal(h.connections[0].listenerCount("error"), 0);
});

test("lost barriers republish after the action even if the original wake was acknowledged", async (t) => {
  const h = harness(t);
  const finish = await h.api.beginWorkerWake("rusty_taco");
  const first = h.state.requests[0];
  h.connections[0].disconnect();
  await h.api.waitForWakeMutations([first]);
  // The consumer has passed the lost barrier before the action commits.
  h.state.requests = [];
  await finish();
  assert.equal(h.state.requests.length, 1);
  assert.notEqual(h.state.requests[0].id, first.id);
  assert.equal(h.state.requests[0].accountKey, "rusty_taco");
  await finish();
  assert.equal(h.state.published.length, 2, "finalization is idempotent");
  assert.ok(h.connections.every((client) => client.destroyed));
  assert.ok(
    h.connections.every((client) => client.listenerCount("error") === 0),
  );
});

test("disconnects during rollback or destruction are handled before deciding whether to republish", async (t) => {
  for (const phase of ["rollback", "destroy", "rollback-rejection"] as const) {
    const h = harness(t);
    const finish = await h.api.beginWorkerWake("mooyah");
    const client = h.connections[0];
    if (phase === "rollback") client.onRollback = () => client.disconnect();
    if (phase === "destroy") client.onRelease = () => client.disconnect();
    if (phase === "rollback-rejection") client.failRollback = true;
    await finish();
    assert.deepEqual(h.state.published, ["mooyah", "mooyah"], phase);
    assert.equal(client.destroyed, true, phase);
    assert.equal(client.listenerCount("error"), 0, phase);
  }
});

test("a lost barrier with unavailable wake storage returns a controlled finalizer error", async (t) => {
  const h = harness(t);
  const finish = await h.api.beginWorkerWake("dunn_brothers");
  h.connections[0].disconnect();
  h.state.failWrite = true;
  await assert.rejects(
    finish(),
    /^Error: Please wait: the saved ezCater action/,
  );
  await assert.rejects(
    finish(),
    /^Error: Please wait: the saved ezCater action/,
  );
  assert.equal(h.connections[0].destroyed, true);
  assert.equal(h.connections[0].listenerCount("error"), 0);
});

test("a disconnected consumer rejects without acknowledging work and destroys its client", async (t) => {
  const h = harness(t);
  const finish = await h.api.beginWorkerWake("rusty_taco");
  const waiting = new Promise<void>((resolve) => h.onConsumerWaiting(resolve));
  const consumer = h.api.waitForWakeMutations([...h.state.requests]);
  await waiting;
  assert.doesNotThrow(() => h.connections[1].disconnect());
  await assert.rejects(consumer, /wake barrier was interrupted/);
  assert.equal(h.connections[1].destroyed, true);
  assert.equal(h.connections[1].listenerCount("error"), 0);
  assert.equal(h.state.requests.length, 1);
  await finish();
  assert.equal(h.connections[0].destroyed, true);
});
