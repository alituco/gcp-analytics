import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import test, { type TestContext } from "node:test";
import type { NextFunction, Request, Response } from "express";

type Call = { name: string; args: unknown[] };
type RequestOptions = {
  method?: string;
  body?: Record<string, unknown>;
  origin?: string | null;
  connectionHeader?: string | null;
  contentType?: string | null;
};

/** Run the real Express router and mocked middleware/services without a socket. */
function harness(t: TestContext) {
  const accounts = [
    { key: "rusty_taco", label: "Rusty Taco", brandKey: "rusty_taco" },
    { key: "dunn_brothers", label: "Dunn Brothers", brandKey: "dunn_brothers" },
  ];
  const calls: Call[] = [];
  const queries: { sql: string; params: unknown[] }[] = [];
  const state = {
    authenticated: true,
    role: "admin",
    featureEnabled: true,
    wakeEnabled: false,
    wakeError: false,
    portalResult: { status: "connected" } as { status: string; error?: string },
    portalError: null as Error | null,
    runs: [
      {
        id: "rusty-paused",
        accountKey: "rusty_taco",
        status: "needs_verification",
      },
      {
        id: "dunn-paused",
        accountKey: "dunn_brothers",
        status: "needs_verification",
      },
      { id: "dunn-failed", accountKey: "dunn_brothers", status: "failed" },
    ],
  };
  const record =
    (name: string, result: unknown = { ok: true }) =>
    async (...args: unknown[]) => {
      calls.push({ name, args });
      return result;
    };
  const replacements: [string, unknown][] = [
    [
      "../jobs/workerWake.service",
      {
        beginWorkerWake: async (account: string) => {
          if (!state.wakeEnabled) return async () => {};
          calls.push({ name: "wake-start", args: [account] });
          if (state.wakeError)
            throw new Error("Please wait: worker wake storage unavailable.");
          return async () => {
            calls.push({ name: "wake-finish", args: [account] });
          };
        },
      },
    ],
    [
      "../../../middleware/requireAuth",
      {
        requireAuth: (_req: Request, res: Response, next: NextFunction) => {
          if (!state.authenticated)
            return res.status(401).json({ error: "unauthorized" });
          next();
        },
      },
    ],
    [
      "../../auth/authorization.service",
      {
        requireRequestAuthContext: async () => ({
          role: state.role,
          user: { id: 17 },
        }),
      },
    ],
    [
      "../auth/portalConnection.service",
      { enabled: () => state.featureEnabled },
    ],
    [
      "../config/accounts",
      {
        getPortalAccount: (key: string) => {
          const account = accounts.find((candidate) => candidate.key === key);
          if (!account) throw new Error("Choose a configured ezCater account.");
          return account;
        },
        listPortalAccounts: () => {
          calls.push({ name: "listAccounts", args: [] });
          return accounts.map((account) => ({
            ...account,
            credentialPrefix: "synthetic-private-prefix",
            expectedPortalAccountId: "123",
          }));
        },
      },
    ],
    [
      "../jobs/portalOperations.service",
      {
        dashboard: record("dashboard", { account: accounts[0] }),
        saveSettings: record("settings"),
        enqueueRun: record("runs", { runId: "queued-test-run" }),
        resumeRun: record("resume"),
        acknowledgeAlert: record("acknowledge"),
        cancelDryRun: record("cancel-dry-run"),
        portalAction: async (...args: unknown[]) => {
          calls.push({ name: "portal", args });
          if (state.portalError) throw state.portalError;
          return state.portalResult;
        },
      },
    ],
    [
      "../jobs/notifications.service",
      {
        saveNotificationSettings: record("notifications"),
        queueTestEmail: record("test-email"),
        createNotification: record("createNotification"),
        recordConnectionStatus: record("recordConnectionStatus"),
      },
    ],
    [
      "../../../config/db",
      {
        pool: {
          query: async (sql: string, params: unknown[]) => {
            queries.push({ sql, params });
            assert.match(
              sql,
              /WHERE account_key=\$1 AND status='needs_verification'/,
            );
            assert.deepEqual(params, ["dunn_brothers"]);
            for (const run of state.runs)
              if (
                run.accountKey === params[0] &&
                run.status === "needs_verification"
              )
                run.status = "queued";
            return { rows: [], rowCount: 1 };
          },
        },
      },
    ],
  ];
  const routeId = require.resolve("../../../routes/ezcaterPortal.routes");
  const ids = [...replacements.map(([name]) => require.resolve(name)), routeId];
  const originalModules = ids.map((id) => [id, require.cache[id]] as const);
  const originalOrigin = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = "http://localhost:3000";
  t.after(() => {
    if (originalOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalOrigin;
    for (const [id, original] of originalModules) {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    }
  });
  delete require.cache[routeId];
  for (const [name, value] of replacements) {
    const id = require.resolve(name);
    const replacement = new Module(id);
    replacement.exports = value;
    replacement.loaded = true;
    require.cache[id] = replacement;
  }
  const { ezcaterPortalRoutes } = createRequire(__filename)(
    routeId,
  ) as typeof import("../../../routes/ezcaterPortal.routes");

  async function request(url: string, options: RequestOptions = {}) {
    const headers: Record<string, string> = {};
    for (const [name, value] of [
      [
        "origin",
        options.origin === undefined ? "http://localhost:3000" : options.origin,
      ],
      [
        "x-ezcater-connection",
        options.connectionHeader === undefined ? "1" : options.connectionHeader,
      ],
      [
        "content-type",
        options.contentType === undefined
          ? "application/json"
          : options.contentType,
      ],
    ])
      if (value !== null) headers[name!] = value!;
    return new Promise<{
      status: number;
      body: unknown;
      headers: Record<string, unknown>;
    }>((resolve, reject) => {
      let status = 200;
      const responseHeaders: Record<string, unknown> = {};
      const req = {
        url,
        method: options.method || "GET",
        headers,
        body: options.body || {},
        get: (name: string) => headers[name.toLowerCase()],
        is: (type: string) => headers["content-type"] === type,
      } as unknown as Request;
      const res = {
        setHeader(name: string, value: unknown) {
          responseHeaders[name] = value;
          return this;
        },
        status(code: number) {
          status = code;
          return this;
        },
        json(body: unknown) {
          resolve({ status, body, headers: responseHeaders });
          return this;
        },
      } as unknown as Response;
      ezcaterPortalRoutes(req, res, (error?: unknown) => {
        if (error) reject(error);
        else
          resolve({
            status: 404,
            body: { error: "unmatched" },
            headers: responseHeaders,
          });
      });
    });
  }
  return { accounts, calls, queries, state, request };
}

test("account discovery exposes only metadata and requires an authenticated staging administrator", async (t) => {
  const h = harness(t);
  const result = await h.request("/admin/ezcater-portal/accounts");
  assert.equal(result.status, 200);
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.deepEqual(result.body, { accounts: h.accounts });
  h.state.authenticated = false;
  assert.equal((await h.request("/admin/ezcater-portal/accounts")).status, 401);
  h.state.authenticated = true;
  h.state.role = "viewer";
  assert.equal((await h.request("/admin/ezcater-portal/accounts")).status, 403);
  h.state.role = "admin";
  h.state.featureEnabled = false;
  assert.equal((await h.request("/admin/ezcater-portal/accounts")).status, 404);
  h.state.featureEnabled = true;
  assert.equal(
    (await h.request("/admin/ezcater-portal/accounts", { method: "POST" }))
      .status,
    405,
  );
  assert.deepEqual(h.calls, [{ name: "listAccounts", args: [] }]);
  assert.equal(h.queries.length, 0);
});

test("legacy routes stay Rusty and unknown accounts cannot dispatch operations", async (t) => {
  const h = harness(t);
  assert.equal(
    (await h.request("/admin/ezcater-portal/dashboard?account=dunn_brothers"))
      .status,
    200,
  );
  assert.deepEqual(h.calls[0], { name: "dashboard", args: ["rusty_taco", 17] });
  const body = { accountKey: "dunn_brothers", enabled: false };
  await h.request("/admin/ezcater-portal/settings?account=dunn_brothers", {
    method: "POST",
    body,
  });
  assert.deepEqual(h.calls[1], {
    name: "settings",
    args: ["rusty_taco", 17, body],
  });
  await h.request("/admin/ezcater-portal/dunn_brothers/dashboard");
  assert.deepEqual(h.calls[2], {
    name: "dashboard",
    args: ["dunn_brothers", 17],
  });
  const unknown = await h.request(
    "/admin/ezcater-portal/future_unconfigured/runs",
    { method: "POST" },
  );
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { error: "Unknown ezCater account." });
  assert.equal(h.calls.length, 3);
  assert.equal(h.queries.length, 0);
});

test("Dunn run requests forward immutable route ownership and scheduling input", async (t) => {
  const h = harness(t);
  const body = {
    accountKey: "rusty_taco",
    startDate: "2026-09-07",
    endDate: "2026-09-13",
    dryRun: true,
    runDate: "2026-09-18",
    runTime: "10:00",
    timezone: "America/Phoenix",
  };
  const result = await h.request("/admin/ezcater-portal/dunn_brothers/runs", {
    method: "POST",
    body,
  });
  assert.equal(result.status, 202);
  assert.deepEqual(result.body, { runId: "queued-test-run" });
  assert.deepEqual(h.calls, [
    {
      name: "runs",
      args: [
        "dunn_brothers",
        17,
        body.startDate,
        body.endDate,
        "manual",
        {
          dryRun: true,
          runDate: body.runDate,
          runTime: body.runTime,
          timezone: body.timezone,
        },
      ],
    },
  ]);
  assert.equal(h.queries.length, 0);
});

test("successful Dunn start and verification requeue only Dunn runs awaiting verification", async (t) => {
  const h = harness(t);
  for (const action of ["start", "verify"]) {
    h.state.runs[1].status = "needs_verification";
    const body = { code: "123456", remember: true, accountKey: "rusty_taco" };
    const result = await h.request(
      `/admin/ezcater-portal/dunn_brothers/${action}`,
      { method: "POST", body },
    );
    assert.equal(result.status, 200);
    assert.deepEqual(h.calls.at(-2), {
      name: "portal",
      args: ["dunn_brothers", 17, action, body],
    });
    assert.deepEqual(h.calls.at(-1), {
      name: "recordConnectionStatus",
      args: ["dunn_brothers"],
    });
    assert.deepEqual(
      h.state.runs.map((run) => run.status),
      ["needs_verification", "queued", "failed"],
    );
  }
  assert.equal(h.queries.length, 2);
});

test("failed or pending verification never requeues and failures notify only Dunn", async (t) => {
  const h = harness(t);
  h.state.portalResult = { status: "verification_required" };
  await h.request("/admin/ezcater-portal/dunn_brothers/start", {
    method: "POST",
  });
  h.state.portalResult = {
    status: "connected",
    error: "Synthetic identity failure",
  };
  await h.request("/admin/ezcater-portal/dunn_brothers/verify", {
    method: "POST",
    body: { code: "123456" },
  });
  assert.equal(h.queries.length, 0);
  const notifications = h.calls.filter(
    (call) => call.name === "createNotification",
  );
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].args[0], "dunn_brothers");
  assert.equal(notifications[0].args[1], "connection_failed");
  assert.deepEqual(
    h.state.runs.map((run) => run.status),
    ["needs_verification", "needs_verification", "failed"],
  );
});

test("mutation origin, JSON type, and connection header are checked before services run", async (t) => {
  const h = harness(t);
  h.state.wakeEnabled = true;
  for (const invalid of [
    { origin: null },
    { origin: "https://unexpected.example" },
    { connectionHeader: null },
    { connectionHeader: "0" },
    { contentType: null },
    { contentType: "text/plain" },
  ]) {
    const result = await h.request(
      "/admin/ezcater-portal/dunn_brothers/start",
      { method: "POST", ...invalid },
    );
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, { error: "Request origin rejected." });
  }
  assert.equal(
    (await h.request("/admin/ezcater-portal/dunn_brothers/verify")).status,
    405,
  );
  assert.equal(
    (
      await h.request("/admin/ezcater-portal/dunn_brothers/inspect", {
        method: "POST",
      })
    ).status,
    404,
  );
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.queries, []);
});

test("connection exceptions are sanitized and retain the selected notification account", async (t) => {
  const h = harness(t);
  h.state.wakeEnabled = true;
  h.state.portalError = new Error(
    "Synthetic internal path and private cookie must stay private",
  );
  const result = await h.request("/admin/ezcater-portal/dunn_brothers/verify", {
    method: "POST",
  });
  assert.equal(result.status, 400);
  assert.deepEqual(
    h.calls.map((call) => call.name),
    ["wake-start", "portal", "createNotification", "wake-finish"],
  );
  assert.deepEqual(result.body, {
    error: "Connection request failed. Check the local configuration.",
  });
  assert.equal(h.calls.at(-2)?.name, "createNotification");
  assert.equal(h.calls.at(-2)?.args[0], "dunn_brothers");
  assert.equal(h.calls.at(-1)?.args[0], "dunn_brothers");
  assert.equal(h.queries.length, 0);
});

test("accepted mutations publish a wake before work and finish it after saved state", async (t) => {
  const h = harness(t);
  h.state.wakeEnabled = true;
  const response = await h.request("/admin/ezcater-portal/dunn_brothers/runs", {
    method: "POST",
    body: { startDate: "2026-10-26", endDate: "2026-11-01" },
  });
  assert.equal(response.status, 202);
  assert.deepEqual(
    h.calls.map((c) => c.name),
    ["wake-start", "runs", "wake-finish"],
  );
  assert.deepEqual(h.calls[0].args, ["dunn_brothers"]);
});

test("a failed wake rejects the action, and reads/unauthorized calls never wake the worker", async (t) => {
  const h = harness(t);
  h.state.wakeEnabled = true;
  h.state.wakeError = true;
  assert.equal(
    (
      await h.request("/admin/ezcater-portal/dunn_brothers/runs", {
        method: "POST",
      })
    ).status,
    400,
  );
  assert.deepEqual(
    h.calls.map((c) => c.name),
    ["wake-start"],
  );
  h.calls.length = 0;
  await h.request("/admin/ezcater-portal/dunn_brothers/dashboard");
  assert.deepEqual(
    h.calls.map((c) => c.name),
    ["dashboard"],
  );
  h.calls.length = 0;
  h.state.authenticated = false;
  await h.request("/admin/ezcater-portal/dunn_brothers/start", {
    method: "POST",
  });
  assert.deepEqual(h.calls, []);
});
