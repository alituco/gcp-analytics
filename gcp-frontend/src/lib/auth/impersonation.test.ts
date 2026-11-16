import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessFetch,
  storeActAsUser,
  readActAsUser,
  currentAccountAuthority,
} from "../access/client";
function storage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (n: number) => [...values.keys()][n] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
function fakeWindow() {
  return {
    sessionStorage: storage(),
    localStorage: storage(),
    location: { origin: "https://dashboard.test" },
    dispatchEvent: () => true,
  } as unknown as Window & typeof globalThis;
}
const metadata = (target = 42) => ({
  active: true,
  mode: "full",
  targetUserId: target,
  actor: { id: 1, email: "admin@example.invalid", displayName: "Admin" },
});

test("acting target stays per tab and all ordinary API transport carries it", async (t) => {
  const original = globalThis.window;
  const first = fakeWindow();
  globalThis.window = first;
  const headers: Headers[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_input: unknown, init?: RequestInit) => {
      assert.equal(init?.cache, "no-store");
      headers.push(new Headers(init?.headers));
      return Response.json({ ok: true });
    },
  );
  try {
    storeActAsUser(42);
    await accessFetch("/api/reports", {
      headers: { "X-Access-Context": "platform" },
      cache: "force-cache",
    });
    assert.equal(headers[0].get("X-Act-As-User"), "42");
    assert.equal(headers[0].get("X-Access-Context"), null);
    assert.equal(first.localStorage.getItem("dashboard-act-as-user-v1"), null);
    globalThis.window = fakeWindow();
    await accessFetch("/api/reports");
    assert.equal(headers[1].get("X-Act-As-User"), null);
    globalThis.window = first;
    assert.equal(readActAsUser(), "42");
  } finally {
    globalThis.window = original;
  }
});
test("account changes discard late responses instead of rendering old target data", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  let finish!: (response: Response) => void;
  t.mock.method(
    globalThis,
    "fetch",
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  try {
    storeActAsUser(42);
    const request = accessFetch("/api/reports");
    storeActAsUser(43);
    finish(Response.json({ target: 42 }));
    await assert.rejects(request, { name: "AbortError" });
  } finally {
    globalThis.window = original;
  }
});
test("invalid or conflicting acting state never falls back to a real-admin request", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json({});
  });
  try {
    for (const target of [
      "",
      "0",
      "0042",
      "4e1",
      "42,43",
      "9007199254740992",
    ]) {
      window.sessionStorage.setItem("dashboard-act-as-user-v1", target);
      await assert.rejects(accessFetch("/api/reports"));
      assert.equal(readActAsUser(), target);
    }
    storeActAsUser(42);
    await assert.rejects(
      accessFetch("/api/reports", { headers: { "X-Act-As-User": "43" } }),
    );
    await assert.rejects(
      accessFetch("/api/auth/password/start", { method: "POST" }),
    );
    await assert.rejects(
      accessFetch("/api/access/enrollment/start", { method: "POST" }),
    );
    await assert.rejects(accessFetch("/api/auth/logout", { method: "POST" }));
    assert.equal(requests, 0);
  } finally {
    globalThis.window = original;
  }
});
test("every auth bootstrap requires matching effective identity and impersonation metadata", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  let user: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json({ user }));
  try {
    storeActAsUser(42);
    for (const body of [
      { id: 1, impersonation: metadata() },
      { id: 42 },
      { id: 42, impersonation: metadata(43) },
      { id: 42, impersonation: { ...metadata(), mode: "read" } },
    ]) {
      user = body;
      await assert.rejects(accessFetch("/api/auth/me"));
      assert.equal(readActAsUser(), "42");
      assert.equal(currentAccountAuthority(), null);
    }
    user = {
      id: 42,
      email: "viewer@example.invalid",
      canSwitchAccounts: true,
      impersonation: metadata(),
    };
    await accessFetch("/api/auth/me");
    assert.equal(currentAccountAuthority()?.impersonation?.actor.id, 1);
    assert.equal(currentAccountAuthority()?.email, "viewer@example.invalid");
    storeActAsUser(null);
    assert.equal(readActAsUser(), null);
    assert.equal(currentAccountAuthority(), null);
  } finally {
    globalThis.window = original;
  }
});
