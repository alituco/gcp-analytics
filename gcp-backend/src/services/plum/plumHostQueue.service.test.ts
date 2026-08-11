import assert from "node:assert/strict";
import test from "node:test";

import {
  PlumHostRequestQueue,
  PlumHostQueueWaitTimeoutError,
} from "./plumHostQueue.service";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("serializes Plum host requests", async () => {
  const queue = new PlumHostRequestQueue();
  const releaseFirst = deferred<void>();
  const events: string[] = [];
  let active = 0;
  let maxActive = 0;

  const first = queue.enqueue({
    label: "first",
    priority: "production",
    waitTimeoutMs: 1_000,
    task: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      events.push("first:start");
      await releaseFirst.promise;
      events.push("first:end");
      active -= 1;
    },
  });
  const second = queue.enqueue({
    label: "second",
    priority: "production",
    waitTimeoutMs: 1_000,
    task: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      events.push("second:start");
      active -= 1;
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["first:start"]);
  releaseFirst.resolve();
  await Promise.all([first, second]);

  assert.equal(maxActive, 1);
  assert.deepEqual(events, ["first:start", "first:end", "second:start"]);
});

test("runs queued production work before queued dry runs", async () => {
  const queue = new PlumHostRequestQueue();
  const releaseActive = deferred<void>();
  const events: string[] = [];

  const active = queue.enqueue({
    label: "active",
    priority: "dry_run",
    waitTimeoutMs: 1_000,
    task: async () => {
      events.push("active");
      await releaseActive.promise;
    },
  });
  const dryRun = queue.enqueue({
    label: "dry-run",
    priority: "dry_run",
    waitTimeoutMs: 1_000,
    task: async () => {
      events.push("dry-run");
    },
  });
  const production = queue.enqueue({
    label: "production",
    priority: "production",
    waitTimeoutMs: 1_000,
    task: async () => {
      events.push("production");
    },
  });

  releaseActive.resolve();
  await Promise.all([active, dryRun, production]);

  assert.deepEqual(events, ["active", "production", "dry-run"]);
});

test("releases the queue after a request fails", async () => {
  const queue = new PlumHostRequestQueue();
  const events: string[] = [];

  const failed = queue.enqueue({
    label: "failed",
    priority: "production",
    waitTimeoutMs: 1_000,
    task: async () => {
      events.push("failed");
      throw new Error("expected failure");
    },
  });
  const next = queue.enqueue({
    label: "next",
    priority: "production",
    waitTimeoutMs: 1_000,
    task: async () => {
      events.push("next");
    },
  });

  await assert.rejects(failed, /expected failure/);
  await next;
  assert.deepEqual(events, ["failed", "next"]);
});

test("rejects a request that waits past its queue deadline", async () => {
  const queue = new PlumHostRequestQueue();
  const releaseActive = deferred<void>();

  const active = queue.enqueue({
    label: "active",
    priority: "production",
    waitTimeoutMs: 1_000,
    task: () => releaseActive.promise,
  });
  const timedOut = queue.enqueue({
    label: "waiting",
    priority: "dry_run",
    waitTimeoutMs: 20,
    task: async () => undefined,
  });

  await assert.rejects(
    timedOut,
    (error: unknown) =>
      error instanceof PlumHostQueueWaitTimeoutError &&
      error.label === "waiting" &&
      error.waitTimeoutMs === 20,
  );
  releaseActive.resolve();
  await active;
});
