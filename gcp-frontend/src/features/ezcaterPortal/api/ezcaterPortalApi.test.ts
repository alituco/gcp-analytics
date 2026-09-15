import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { fetchDashboard, postAction } from "./ezcaterPortalApi";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("dashboard polling preserves session, no-cache and abort options", async () => {
  const controller = new AbortController();
  const payload = { connection: { status: "connected", checkedAt: null } };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/admin/ezcater-portal/dashboard");
    assert.equal(options?.credentials, "include");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.signal, controller.signal);
    return Response.json(payload);
  };
  assert.deepEqual(await fetchDashboard(controller.signal), payload);
});

test("dashboard surfaces backend and HTTP errors instead of accepting stale data", async () => {
  globalThis.fetch = async () => Response.json({ error: "admin_required" });
  await assert.rejects(
    fetchDashboard(new AbortController().signal),
    /admin_required/,
  );
  globalThis.fetch = async () => Response.json({}, { status: 503 });
  await assert.rejects(
    fetchDashboard(new AbortController().signal),
    /Unable to refresh/,
  );
});

test("mutations preserve session and verification header with unchanged payload", async () => {
  const payload = { code: "123456", remember: true };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/admin/ezcater-portal/verify");
    assert.equal(options?.method, "POST");
    assert.equal(options?.credentials, "include");
    assert.deepEqual(options?.headers, {
      "Content-Type": "application/json",
      "X-Ezcater-Connection": "1",
    });
    assert.deepEqual(JSON.parse(String(options?.body)), payload);
    return Response.json({ status: "connected" });
  };
  assert.deepEqual(await postAction("verify", payload), {
    ok: true,
    result: { status: "connected" },
  });
});

test("failed connections retain returned state so the hook can display verification requirements", async () => {
  const result = { status: "verification_required", error: "code_required" };
  globalThis.fetch = async () => Response.json(result, { status: 400 });
  assert.deepEqual(await postAction("start"), { ok: false, result });
});

test("scheduled dry-run payload remains separate from the weekly schedule", async () => {
  const input = {
    startDate: "2026-09-07",
    endDate: "2026-09-13",
    dryRun: true,
    runDate: "2026-09-18",
    runTime: "10:00",
    timezone: "America/Phoenix",
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/admin/ezcater-portal/runs");
    assert.deepEqual(JSON.parse(String(options?.body)), input);
    return Response.json({ runId: "test-run" });
  };
  assert.equal((await postAction("runs", input)).result.runId, "test-run");
});

test("transport and malformed JSON failures propagate to the hook", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await assert.rejects(postAction("disconnect"), /offline/);
  globalThis.fetch = async () => new Response("not json");
  await assert.rejects(
    fetchDashboard(new AbortController().signal),
    SyntaxError,
  );
});
