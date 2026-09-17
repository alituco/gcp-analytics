import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  fetchAccounts,
  fetchDashboard,
  fetchPaymentDetail,
  postAction,
} from "./ezcaterPortalApi";

const originalFetch = globalThis.fetch;
const rusty = {
  key: "rusty_taco",
  label: "Rusty Taco",
  brandKey: "rusty_taco",
};
const dunn = {
  key: "dunn_brothers",
  label: "Dunn Brothers",
  brandKey: "dunn_brothers",
};
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("account discovery preserves session, no-cache and abort options", async () => {
  const controller = new AbortController();
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/admin/ezcater-portal/accounts");
    assert.equal(options?.credentials, "include");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.signal, controller.signal);
    return Response.json({ accounts: [rusty, dunn] });
  };
  assert.deepEqual(await fetchAccounts(controller.signal), [rusty, dunn]);
});

test("account discovery rejects errors, malformed entries, and duplicate keys", async () => {
  for (const payload of [
    {},
    { accounts: [rusty, rusty] },
    { accounts: [{ key: "future" }] },
    { accounts: [null] },
  ]) {
    globalThis.fetch = async () => Response.json(payload);
    await assert.rejects(
      fetchAccounts(new AbortController().signal),
      /account list is invalid/,
    );
  }
  globalThis.fetch = async () =>
    Response.json({ error: "admin_required" }, { status: 403 });
  await assert.rejects(
    fetchAccounts(new AbortController().signal),
    /admin_required/,
  );
});

test("dashboard polling scopes the account and preserves session, no-cache and abort options", async () => {
  const controller = new AbortController();
  const payload = {
    account: dunn,
    connection: { status: "connected", checkedAt: null },
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/admin/ezcater-portal/dunn_brothers/dashboard");
    assert.equal(options?.credentials, "include");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.signal, controller.signal);
    return Response.json(payload);
  };
  assert.deepEqual(await fetchDashboard(dunn.key, controller.signal), payload);
});

test("payment detail is account-scoped, encoded, uncached and validated", async () => {
  const controller = new AbortController();
  const detail = {
    payment: { paymentId: "17/20" },
    orders: [],
    adSpend: [],
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(
      url,
      "/api/admin/ezcater-portal/mooyah/payment?paymentId=17%2F20",
    );
    assert.equal(options?.credentials, "include");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.signal, controller.signal);
    return Response.json(detail);
  };
  assert.deepEqual(
    await fetchPaymentDetail("mooyah", "17/20", controller.signal),
    detail,
  );
  await assert.rejects(
    fetchPaymentDetail("mooyah", " ", controller.signal),
    /Choose a payment/,
  );
});

test("dashboard surfaces backend and HTTP errors instead of accepting stale data", async () => {
  globalThis.fetch = async () => Response.json({ error: "admin_required" });
  await assert.rejects(
    fetchDashboard(rusty.key, new AbortController().signal),
    /admin_required/,
  );
  globalThis.fetch = async () => Response.json({}, { status: 503 });
  await assert.rejects(
    fetchDashboard(rusty.key, new AbortController().signal),
    /Unable to refresh/,
  );
});

test("dashboard rejects data for a different account or without account metadata", async () => {
  for (const payload of [{ account: rusty }, {}]) {
    globalThis.fetch = async () => Response.json(payload);
    await assert.rejects(
      fetchDashboard(dunn.key, new AbortController().signal),
      /does not match/,
    );
  }
});

test("mutations preserve session and verification header with unchanged payload", async () => {
  const payload = { code: "123456", remember: true };
  const controller = new AbortController();
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/admin/ezcater-portal/dunn_brothers/verify");
    assert.equal(options?.method, "POST");
    assert.equal(options?.credentials, "include");
    assert.equal(options?.signal, controller.signal);
    assert.deepEqual(options?.headers, {
      "Content-Type": "application/json",
      "X-Ezcater-Connection": "1",
    });
    assert.deepEqual(JSON.parse(String(options?.body)), payload);
    return Response.json({ status: "connected" });
  };
  assert.deepEqual(
    await postAction(dunn.key, "verify", payload, controller.signal),
    {
      ok: true,
      result: { status: "connected" },
    },
  );
});

test("failed connections retain returned state so the hook can display verification requirements", async () => {
  const result = { status: "verification_required", error: "code_required" };
  globalThis.fetch = async () => Response.json(result, { status: 400 });
  assert.deepEqual(await postAction(rusty.key, "start"), { ok: false, result });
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
    assert.equal(url, "/api/admin/ezcater-portal/dunn_brothers/runs");
    assert.deepEqual(JSON.parse(String(options?.body)), input);
    return Response.json({ runId: "test-run" });
  };
  assert.equal(
    (await postAction(dunn.key, "runs", input)).result.runId,
    "test-run",
  );
});

test("every action keeps its explicit account and encodes path segments", async () => {
  const actions = [
    "start",
    "verify",
    "disconnect",
    "settings",
    "notifications",
    "test-email",
    "runs",
    "resume",
    "acknowledge",
    "cancel-dry-run",
    "local-import",
  ];
  for (const account of [rusty, dunn]) {
    for (const action of actions) {
      globalThis.fetch = async (url) => {
        assert.equal(url, `/api/admin/ezcater-portal/${account.key}/${action}`);
        return Response.json({});
      };
      await postAction(account.key, action);
    }
  }
  globalThis.fetch = async (url) => {
    assert.equal(
      url,
      "/api/admin/ezcater-portal/future%2Fbrand%3Fmode%3D1/resume%2Fother%3F",
    );
    return Response.json({});
  };
  await postAction("future/brand?mode=1", "resume/other?");
});

test("an absent or relative account cannot fall back to the old singleton endpoint", async () => {
  globalThis.fetch = async () => {
    throw new Error("fetch must not run");
  };
  for (const key of ["", ".", ".."]) {
    await assert.rejects(postAction(key, "start"), /Choose an ezCater account/);
    await assert.rejects(
      fetchDashboard(key, new AbortController().signal),
      /Choose an ezCater account/,
    );
  }
});

test("transport and malformed JSON failures propagate to the hook", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await assert.rejects(postAction(rusty.key, "disconnect"), /offline/);
  globalThis.fetch = async () => new Response("not json");
  await assert.rejects(
    fetchDashboard(rusty.key, new AbortController().signal),
    SyntaxError,
  );
});
