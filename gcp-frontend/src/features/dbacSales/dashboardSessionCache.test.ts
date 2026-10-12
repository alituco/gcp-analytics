import test from "node:test";
import assert from "node:assert/strict";
import { DashboardSessionCache } from "./dashboardSessionCache";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("badge and tab share one request, including when the tab leaves", async () => {
  const cache = new DashboardSessionCache();
  const pending = deferred<{ pendingCount: number }>();
  let calls = 0;
  let signal!: AbortSignal;
  const loader = (requestSignal: AbortSignal) => {
    calls += 1;
    signal = requestSignal;
    return pending.promise;
  };
  const unsubscribe = cache.subscribe("ongoing-review", () => undefined);
  const first = cache.read("ongoing-review", loader);
  const second = cache.read("ongoing-review", loader);
  assert.equal(first, second);
  await Promise.resolve();
  unsubscribe();
  assert.equal(signal.aborted, false);
  assert.equal(calls, 1);
  pending.resolve({ pendingCount: 3 });
  await first;
  assert.deepEqual(await cache.read("ongoing-review", loader), {
    pendingCount: 3,
  });
  assert.equal(calls, 1);
});

test("stale lists display saved data while their next request refreshes", async () => {
  const cache = new DashboardSessionCache();
  await cache.read("customers:unmapped", async () => ["first"]);
  assert.equal(cache.isFresh("customers:unmapped"), true);
  const pending = deferred<string[]>();
  const refresh = cache.read("customers:unmapped", () => pending.promise, 0);
  assert.equal(cache.isFresh("customers:unmapped", 0), false);
  assert.deepEqual(cache.snapshot("customers:unmapped"), {
    data: ["first"],
    loading: true,
    error: "",
  });
  pending.resolve(["updated"]);
  await refresh;
  assert.deepEqual(cache.peek("customers:unmapped"), ["updated"]);
});

test("a dismissed flag refreshes its subscribed queue without unrelated requests", async () => {
  const cache = new DashboardSessionCache();
  let reviews = 0;
  let sales = 0;
  let calendar = 0;
  const unsubscribe = cache.subscribe("ongoing-review", () => undefined);
  await cache.read("ongoing-review", async () => ++reviews);
  await cache.read("sales:P9", async () => ++sales);
  await cache.read("calendar", async () => ++calendar, Infinity);
  cache.invalidatePrefixes("ongoing-review");
  await cache.read("ongoing-review", async () => ++reviews);
  await cache.read("sales:P9", async () => ++sales);
  await cache.read("calendar", async () => ++calendar, Infinity);
  assert.deepEqual(
    { reviews, sales, calendar },
    { reviews: 2, sales: 1, calendar: 1 },
  );
  unsubscribe();
});

test("invalidating an in-flight request ignores its late result", async () => {
  const cache = new DashboardSessionCache();
  const old = deferred<string[]>();
  let oldSignal!: AbortSignal;
  const oldRead = cache.read("accounts", (signal) => {
    oldSignal = signal;
    return old.promise;
  });
  await Promise.resolve();
  cache.invalidatePrefixes("accounts");
  assert.equal(oldSignal.aborted, true);
  await cache.read("accounts", async () => ["new company"]);
  old.resolve(["stale company"]);
  await oldRead;
  assert.deepEqual(cache.peek("accounts"), ["new company"]);
});

test("an explicitly refreshed lifetime resource reloads despite its infinite TTL", async () => {
  const cache = new DashboardSessionCache();
  let calls = 0;
  await cache.read("calendar", async () => ++calls, Infinity);
  cache.invalidatePrefixes("calendar");
  assert.equal(cache.isFresh("calendar", Infinity), false);
  assert.equal(await cache.read("calendar", async () => ++calls, Infinity), 2);
});

test("aborted and failed reads cannot poison later retries", async () => {
  const cache = new DashboardSessionCache();
  await assert.rejects(
    cache.read("customers:all", async () => {
      throw new Error("Temporary failure");
    }),
    /Temporary failure/,
  );
  assert.equal(cache.snapshot("customers:all").error, "Temporary failure");
  assert.deepEqual(
    await cache.read("customers:all", async () => ["recovered"]),
    ["recovered"],
  );
  assert.equal(cache.snapshot("customers:all").error, "");
});

test("dashboard disposal aborts requests and clears customer data without crossing sessions", async () => {
  const cache = new DashboardSessionCache();
  const other = new DashboardSessionCache();
  await cache.read("customers:all", async () => ["private customer"]);
  const pending = deferred<string[]>();
  let signal!: AbortSignal;
  const read = cache.read("accounts", (requestSignal) => {
    signal = requestSignal;
    return pending.promise;
  });
  await Promise.resolve();
  cache.clear();
  assert.equal(signal.aborted, true);
  assert.equal(cache.peek("customers:all"), null);
  assert.equal(other.peek("customers:all"), null);
  pending.resolve(["late private company"]);
  await read;
  assert.equal(cache.peek("accounts"), null);
});
