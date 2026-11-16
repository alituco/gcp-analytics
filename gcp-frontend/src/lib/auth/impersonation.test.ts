import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessFetch,
  AUTH_ME_EVENT,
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

test("concurrent auth readers share one request and independent bodies, but never cache settled permissions", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  let requests = 0;
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => {
    requests++;
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  const payload = (modules: string[]) => ({
    user: {
      id: 42,
      impersonation: metadata(),
      access: {
        version: 2,
        contexts: [],
        selectedContext: "account",
        canManagePlatform: false,
        canManageTeam: false,
        effectiveModulesByBrand: { dunn_brothers: modules },
      },
    },
  });
  try {
    storeActAsUser(42);
    const readers = Array.from({ length: 7 }, () =>
      accessFetch("/api/auth/me", { credentials: "include" }),
    );
    assert.equal(requests, 1);
    finish(Response.json(payload(["daily-sales"])));
    const bodies = await Promise.all(
      readers.map(async (reader) => (await reader).json()),
    );
    assert.ok(
      bodies.every(
        (body) =>
          body.user.access.effectiveModulesByBrand.dunn_brothers[0] ===
          "daily-sales",
      ),
    );
    const fresh = accessFetch("/api/auth/me", { credentials: "include" });
    assert.equal(requests, 2);
    finish(Response.json(payload([])));
    assert.deepEqual(
      (await (await fresh).json()).user.access.effectiveModulesByBrand
        .dunn_brothers,
      [],
    );
  } finally {
    globalThis.window = original;
  }
});

test("switching account invalidates all shared auth readers and gives the new target a separate request", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  const finishes: Array<(response: Response) => void> = [];
  t.mock.method(
    globalThis,
    "fetch",
    () =>
      new Promise<Response>((resolve) => {
        finishes.push(resolve);
      }),
  );
  try {
    storeActAsUser(42);
    const first = accessFetch("/api/auth/me");
    const duplicate = accessFetch("/api/auth/me");
    assert.equal(finishes.length, 1);
    storeActAsUser(43);
    const next = accessFetch("/api/auth/me");
    assert.equal(finishes.length, 2);
    finishes[1](
      Response.json({ user: { id: 43, impersonation: metadata(43) } }),
    );
    assert.equal((await (await next).json()).user.id, 43);
    const discarded = Promise.allSettled([first, duplicate]);
    finishes[0](
      Response.json({ user: { id: 42, impersonation: metadata(42) } }),
    );
    const results = await discarded;
    assert.ok(
      results.every(
        (result) =>
          result.status === "rejected" && result.reason.name === "AbortError",
      ),
    );
    assert.equal(currentAccountAuthority()?.impersonation?.targetUserId, 43);
  } finally {
    globalThis.window = original;
  }
});

test("malformed shared permissions reject every reader and a retry performs a fresh request", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json({
      user: {
        id: 42,
        impersonation: metadata(),
        access:
          requests === 1
            ? { version: 2 }
            : {
                version: 2,
                contexts: [],
                selectedContext: "account",
                canManagePlatform: false,
                canManageTeam: false,
                effectiveModulesByBrand: {},
              },
      },
    });
  });
  try {
    storeActAsUser(42);
    const results = await Promise.allSettled([
      accessFetch("/api/auth/me"),
      accessFetch("/api/auth/me"),
    ]);
    assert.equal(requests, 1);
    assert.ok(results.every((result) => result.status === "rejected"));
    assert.equal(currentAccountAuthority(), null);
    assert.deepEqual(
      (await (await accessFetch("/api/auth/me")).json()).user.access
        .effectiveModulesByBrand,
      {},
    );
    assert.equal(requests, 2);
  } finally {
    globalThis.window = original;
  }
});

test("a fresh auth failure clears retained navigation and account-switch authority", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  let retained: { user?: { role?: string } } = {};
  let broadcasts = 0;
  globalThis.window.dispatchEvent = (event: Event) => {
    if (event.type === AUTH_ME_EVENT) {
      retained = (event as CustomEvent).detail;
      broadcasts++;
    }
    return true;
  };
  let result: Response | Error;
  t.mock.method(globalThis, "fetch", async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  const admin = {
    user: {
      id: 42,
      role: "admin",
      canSwitchAccounts: true,
      impersonation: metadata(),
      access: {
        version: 2,
        contexts: [],
        selectedContext: "account",
        canManagePlatform: true,
        canManageTeam: true,
        effectiveModulesByBrand: {
          dunn_brothers: ["daily-sales", "data-validation"],
        },
      },
    },
  };
  try {
    storeActAsUser(42);
    for (const failure of [
      Response.json({ error: "unauthorized" }, { status: 401 }),
      Response.json({ error: "unavailable" }, { status: 503 }),
      Response.json({ user: { ...admin.user, access: { version: 2 } } }),
      new TypeError("Network unavailable"),
    ]) {
      result = Response.json(admin);
      await accessFetch("/api/auth/me");
      assert.equal(retained.user?.role, "admin");
      assert.equal(currentAccountAuthority()?.canSwitchAccounts, true);
      const before = broadcasts;
      result = failure;
      await Promise.allSettled([accessFetch("/api/auth/me")]);
      assert.deepEqual(retained, {});
      assert.equal(broadcasts, before + 1);
      assert.equal(currentAccountAuthority(), null);
    }
  } finally {
    globalThis.window = original;
  }
});

test("obsolete auth HTTP and network failures never clear the new target's navigation", async (t) => {
  const original = globalThis.window;
  globalThis.window = fakeWindow();
  const broadcasts: unknown[] = [];
  globalThis.window.dispatchEvent = (event: Event) => {
    if (event.type === AUTH_ME_EVENT)
      broadcasts.push((event as CustomEvent).detail);
    return true;
  };
  let finish!: (response: Response) => void;
  let fail!: (error: Error) => void;
  let hold = true;
  t.mock.method(globalThis, "fetch", async () =>
    hold
      ? new Promise<Response>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        })
      : Response.json({ user: { id: 43, impersonation: metadata(43) } }),
  );
  try {
    for (const networkFailure of [false, true]) {
      hold = true;
      storeActAsUser(42);
      const obsolete = accessFetch("/api/auth/me");
      storeActAsUser(43);
      hold = false;
      await accessFetch("/api/auth/me");
      const before = broadcasts.length;
      const rejected = assert.rejects(obsolete);
      if (networkFailure) fail(new TypeError("Old request failed"));
      else finish(Response.json({ error: "unauthorized" }, { status: 401 }));
      await rejected;
      assert.equal(broadcasts.length, before);
      assert.equal(currentAccountAuthority()?.impersonation?.targetUserId, 43);
    }
  } finally {
    globalThis.window = original;
  }
});
