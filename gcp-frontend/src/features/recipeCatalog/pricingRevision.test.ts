import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ApiError } from "@/src/lib/api/client";
import {
  getPricingRevision,
  notifyPricingChange,
  watchPricingRevision,
} from "./pricingRevision";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function browser(t: TestContext) {
  const messages: unknown[] = [];
  const listeners = new Set<Channel>();
  class Channel {
    onmessage?: () => void;
    constructor() {
      listeners.add(this);
    }
    postMessage(message: unknown) {
      messages.push(message);
      for (const other of listeners) if (other !== this) other.onmessage?.();
    }
    close() {
      listeners.delete(this);
    }
  }
  const win = Object.assign(new EventTarget(), { BroadcastChannel: Channel });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { window: win, document: doc });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  return {
    focus: () => win.dispatchEvent(new Event("focus")),
    hide(hidden: boolean) {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    messages,
    listeners,
  };
}

test("pricing revision uses the authorized MOOYAH route and accepts only a change token", async (t) => {
  const signal = new AbortController().signal;
  const values = ["v1", null, "", 123];
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, init: RequestInit) => {
      assert.equal(path, "/api/recipe-catalog/mooyah/pricing-revision");
      assert.equal(init.credentials, "include");
      assert.equal(init.signal, signal);
      return Response.json({ revision: values.shift() });
    },
  );
  assert.equal(await getPricingRevision(signal), "v1");
  for (let i = 0; i < 3; i++)
    assert.equal(await getPricingRevision(signal), null);
});

test("focus and visible events share a read and refresh only on a changed revision", async (t) => {
  const tab = browser(t);
  const previous = { current: null };
  const refresh = t.mock.fn();
  const revisions = ["v1", "v1", null, "error", "v2", "v2"];
  const read = t.mock.fn(async () => {
    const value = revisions.shift();
    if (value === "error") throw new Error("unavailable");
    return value ?? null;
  });
  const stop = watchPricingRevision(previous, refresh, read);
  await tick();
  tab.hide(true);
  tab.focus();
  notifyPricingChange();
  assert.equal(read.mock.callCount(), 1);
  tab.hide(false);
  tab.focus();
  await tick();
  assert.equal(read.mock.callCount(), 2);
  tab.focus();
  await tick();
  tab.focus();
  await tick();
  assert.equal(previous.current, "v1");
  assert.equal(refresh.mock.callCount(), 0);
  notifyPricingChange();
  await tick();
  tab.focus();
  await tick();
  assert.equal(previous.current, "v2");
  assert.equal(refresh.mock.callCount(), 1);
  assert.deepEqual(tab.messages, ["changed", "changed"]);
  stop();
  tab.focus();
  assert.equal(read.mock.callCount(), 6);
  assert.equal(tab.listeners.size, 0);
});

test("writes during the initial revision read queue a single follow-up", async (t) => {
  browser(t);
  const previous = { current: null };
  const refresh = t.mock.fn();
  let reads = 0;
  const stop = watchPricingRevision(previous, refresh, async () =>
    String(++reads),
  );
  notifyPricingChange();
  notifyPricingChange();
  await tick();
  assert.equal(reads, 2);
  assert.equal(refresh.mock.callCount(), 1);
  stop();
});

test("an import after an unavailable initial revision revalidates once on recovery", async (t) => {
  const tab = browser(t);
  for (const first of [null, new Error("temporarily offline")]) {
    const previous = { current: null };
    const refresh = t.mock.fn();
    let calls = 0;
    const stop = watchPricingRevision(previous, refresh, async () => {
      if (++calls > 1) return "after-import";
      if (first instanceof Error) throw first;
      return first;
    });
    await tick();
    assert.equal(refresh.mock.callCount(), 0);
    notifyPricingChange();
    await tick();
    tab.focus();
    await tick();
    assert.equal(refresh.mock.callCount(), 1);
    stop();
  }
});

test("starting an edit cancels a pending focus check and a late result cannot replace the resumed view", async (t) => {
  const tab = browser(t);
  const previous = { current: "v1" };
  const refresh = t.mock.fn();
  let finish!: (revision: string) => void;
  let pending!: AbortSignal;
  const stop = watchPricingRevision(previous, refresh, async (signal) => {
    pending = signal;
    return new Promise<string>((resolve) => {
      finish = resolve;
    });
  });
  stop();
  assert.equal(pending.aborted, true);
  tab.focus();
  const resume = watchPricingRevision(previous, refresh, async () => "v3");
  await tick();
  finish("v2");
  await tick();
  assert.equal(previous.current, "v3");
  assert.equal(refresh.mock.callCount(), 1);
  resume();
});

test("a hidden tab rechecks on return instead of loading a changed catalog in the background", async (t) => {
  const tab = browser(t);
  const previous = { current: "v1" };
  const refresh = t.mock.fn();
  const stop = watchPricingRevision(previous, refresh, async () => "v2");
  tab.hide(true);
  await tick();
  assert.equal(refresh.mock.callCount(), 0);
  assert.equal(previous.current, "v1");
  tab.hide(false);
  await tick();
  assert.equal(refresh.mock.callCount(), 1);
  stop();
});

test("revocation clears the prior view once, and restored access reloads even when the token is unchanged", async (t) => {
  const tab = browser(t);
  const previous = { current: "v1" };
  const refresh = t.mock.fn();
  let allowed = false;
  const stop = watchPricingRevision(previous, refresh, async () => {
    if (!allowed) throw new ApiError("Forbidden", 403);
    return "v1";
  });
  await tick();
  tab.focus();
  await tick();
  assert.equal(refresh.mock.callCount(), 1);
  allowed = true;
  tab.focus();
  await tick();
  assert.equal(refresh.mock.callCount(), 2);
  stop();
});
