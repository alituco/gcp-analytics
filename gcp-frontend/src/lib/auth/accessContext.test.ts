import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessFetch,
  parseAccessView,
  readAccessContext,
  readSelectedBrand,
  storeAccessContext,
  storeSelectedBrand,
} from "../access/client";
import { proxyAuthHeaders } from "../api/proxyAuthHeaders";
import { getAnalyticsModuleAccess } from "./moduleAccess";

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

test("context and brand selections stay inside the tab and workspace", () => {
  const previous = globalThis.window;
  const shared = storage();
  const first = {
    sessionStorage: storage(),
    localStorage: shared,
    location: { origin: "https://dashboard.example" },
  };
  const second = {
    sessionStorage: storage(),
    localStorage: shared,
    location: { origin: "https://dashboard.example" },
  };
  try {
    globalThis.window = first as unknown as Window & typeof globalThis;
    storeAccessContext("staff");
    storeSelectedBrand("rusty_taco");
    storeAccessContext("dbac");
    assert.equal(readSelectedBrand(), null);
    storeAccessContext("staff");
    assert.equal(readSelectedBrand(), "rusty_taco");
    globalThis.window = second as unknown as Window & typeof globalThis;
    assert.equal(readAccessContext(), null);
    storeAccessContext("platform");
    storeSelectedBrand("dunn_brothers");
    globalThis.window = first as unknown as Window & typeof globalThis;
    assert.equal(readAccessContext(), "staff");
    assert.equal(readSelectedBrand(), "rusty_taco");
  } finally {
    globalThis.window = previous;
  }
});

test("only same-origin API requests receive context, and late old-context responses are discarded", async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const requests: Array<{ url: string; headers: Headers }> = [];
  try {
    globalThis.window = {
      sessionStorage: storage(),
      localStorage: storage(),
      location: { origin: "https://dashboard.example" },
    } as unknown as Window & typeof globalThis;
    globalThis.fetch = async (input, init) => {
      requests.push({
        url: String(input),
        headers: new Headers(init?.headers),
      });
      return new Response("{}");
    };
    storeAccessContext("staff");
    await accessFetch("/api/stores?brand=rusty_taco");
    await accessFetch("https://files.example/report.pdf");
    await accessFetch("/assets/logo.png");
    assert.equal(requests[0].headers.get("x-access-context"), "staff");
    assert.equal(requests[1].headers.get("x-access-context"), null);
    assert.equal(requests[2].headers.get("x-access-context"), null);
    let finish!: (r: Response) => void;
    globalThis.fetch = async () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    const pending = accessFetch("/api/stores?brand=rusty_taco");
    storeAccessContext("dbac");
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
    selectedContext: "staff",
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
    getAnalyticsModuleAccess("dunn-hot-cold-analysis", context).activeBrand,
    "dunn_brothers",
  );
  assert.equal(
    getAnalyticsModuleAccess("dunn-hot-cold-analysis", {
      ...context,
      brandOverride: "rusty_taco",
    }).allowed,
    false,
  );
});
