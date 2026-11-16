import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessFetch,
  enterAccountAccess,
  parseAccessView,
  readAccessContext,
  readSelectedBrand,
  storeAccessContext,
  storeSelectedBrand,
} from "../access/client";
import {
  fetchAccessibleAnalyticsBrands,
  fetchAccessibleBrandsForModule,
} from "../api/analyticsBrands";
import { proxyAuthHeaders } from "../api/proxyAuthHeaders";
import { getAnalyticsModuleAccess } from "./moduleAccess";

function storage() {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

test("account access clears stale business preferences and preserves the current brand within the tab", () => {
  const previous = globalThis.window;
  const first = {
    sessionStorage: storage(),
    localStorage: storage(),
    location: { origin: "https://dashboard.example" },
  };
  try {
    globalThis.window = first as unknown as Window & typeof globalThis;
    first.sessionStorage.setItem("dashboard-access-context-v2", "staff");
    first.sessionStorage.setItem("dashboard-access-brand:staff", "rusty_taco");
    first.sessionStorage.setItem(
      "dashboard-access-brand:dbac",
      "dunn_brothers",
    );
    first.sessionStorage.setItem("dashboard-pending-invitation", "pending");
    enterAccountAccess();
    assert.equal(readAccessContext(), "account");
    assert.equal(readSelectedBrand(), "rusty_taco");
    assert.equal(
      first.sessionStorage.getItem("dashboard-access-brand:staff"),
      null,
    );
    assert.equal(
      first.sessionStorage.getItem("dashboard-access-brand:dbac"),
      null,
    );
    assert.equal(
      first.sessionStorage.getItem("dashboard-pending-invitation"),
      "pending",
    );
    storeSelectedBrand("dunn_brothers");
    assert.equal(readSelectedBrand(), "dunn_brothers");
    const second = { ...first, sessionStorage: storage() };
    globalThis.window = second as unknown as Window & typeof globalThis;
    assert.equal(readAccessContext(), null);
    assert.equal(readSelectedBrand(), null);
  } finally {
    globalThis.window = previous;
  }
});

test("account requests discard stale workspace headers and responses after logout", async () => {
  const previousWindow = globalThis.window,
    previousFetch = globalThis.fetch;
  const requests: Headers[] = [];
  try {
    globalThis.window = {
      sessionStorage: storage(),
      localStorage: storage(),
      location: { origin: "https://dashboard.example" },
    } as unknown as Window & typeof globalThis;
    window.sessionStorage.setItem("dashboard-access-context-v2", "staff");
    globalThis.fetch = async (_input, init) => {
      requests.push(new Headers(init?.headers));
      return new Response("{}");
    };
    await accessFetch("/api/stores?brand=rusty_taco", {
      headers: { "X-Access-Context": "platform" },
    });
    assert.equal(requests[0].get("x-access-context"), null);
    enterAccountAccess();
    let finish!: (response: Response) => void;
    globalThis.fetch = async () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    const pending = accessFetch("/api/stores?brand=rusty_taco");
    storeAccessContext(null);
    finish(new Response("{}"));
    await assert.rejects(
      pending,
      (e: unknown) => e instanceof DOMException && e.name === "AbortError",
    );
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
  }
});

test("custom Next proxies preserve context and actual Origin without manufacturing either", () => {
  assert.deepEqual(
    proxyAuthHeaders({
      cookie: "session=test",
      origin: "https://dashboard.example",
      "x-access-context": "staff",
    }),
    {
      Cookie: "session=test",
      Origin: "https://dashboard.example",
      "X-Access-Context": "staff",
    },
  );
  assert.deepEqual(
    proxyAuthHeaders({ "x-access-context": ["staff", "platform"] }),
    {},
  );
});

test("v2 module navigation uses the explicit approved module list even for an old admin role", () => {
  const access = parseAccessView({
    version: 2,
    contexts: [],
    selectedContext: "account",
    canManagePlatform: false,
    canManageTeam: false,
    effectiveModulesByBrand: {
      rusty_taco: ["daily-sales", "royalty"],
      dunn_brothers: ["dunn-hot-cold-analysis"],
    },
  });
  const context = {
    role: "admin",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: ["analytics.read"],
    selectedBrand: "rusty_taco",
    access,
  };
  assert.equal(getAnalyticsModuleAccess("royalty", context).allowed, true);
  assert.equal(
    getAnalyticsModuleAccess("data-validation", context).allowed,
    false,
  );
  assert.equal(
    getAnalyticsModuleAccess("weekly-sales", context).allowed,
    false,
  );
  assert.equal(
    getAnalyticsModuleAccess("dunn-hot-cold-analysis", context).allowed,
    false,
  );
  assert.equal(
    getAnalyticsModuleAccess("dunn-hot-cold-analysis", {
      ...context,
      brandOverride: "rusty_taco",
    }).allowed,
    false,
  );
});

test("report brand pickers use exact module grants and preserve legacy brand scope", async () => {
  const originalFetch = globalThis.fetch;
  let user: { accessibleBrands: string[]; access?: unknown } = {
    accessibleBrands: ["rusty_taco", "dunn_brothers", "future_brand"],
    access: {
      version: 2,
      contexts: [],
      selectedContext: "account",
      canManagePlatform: false,
      canManageTeam: false,
      effectiveModulesByBrand: {
        rusty_taco: ["daily-sales"],
        dunn_brothers: ["weekly-sales"],
        future_brand: ["store-profiles"],
      },
    },
  };
  try {
    globalThis.fetch = async () => Response.json({ user });
    assert.deepEqual(await fetchAccessibleAnalyticsBrands("daily-sales"), [
      "rusty_taco",
    ]);
    assert.deepEqual(await fetchAccessibleAnalyticsBrands("weekly-sales"), [
      "dunn_brothers",
    ]);
    assert.deepEqual(await fetchAccessibleAnalyticsBrands("hourly-sales"), []);
    assert.deepEqual(await fetchAccessibleBrandsForModule("store-profiles"), [
      "future_brand",
    ]);
    user = {
      accessibleBrands: ["rusty_taco", "dunn_brothers", "future_brand"],
    };
    assert.deepEqual(await fetchAccessibleAnalyticsBrands("daily-sales"), [
      "rusty_taco",
      "dunn_brothers",
    ]);
    assert.deepEqual(
      await fetchAccessibleBrandsForModule("store-profiles"),
      user.accessibleBrands,
    );
    user.access = { version: 2 };
    await assert.rejects(
      fetchAccessibleAnalyticsBrands("daily-sales"),
      /Invalid access response/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
