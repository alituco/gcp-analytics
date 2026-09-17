import assert from "node:assert/strict";
import { test } from "node:test";
import { browserHostStep } from "../auth/browserHostClient.service";
import {
  browserLoginStep,
  closeLoginBrowser,
} from "../auth/browserLogin.service";

test("production browser login uses the host and refuses local fallback", async (t) => {
  const previous = { ...process.env };
  t.after(() => {
    process.env = previous;
  });
  process.env.NODE_ENV = "production";
  delete process.env.EZCATER_BROWSER_HOST_URL;
  await assert.rejects(
    browserLoginStep("dunn_brothers", "session", { action: "start" }),
    /Configure EZCATER_BROWSER_HOST_URL/,
  );
  process.env.EZCATER_BROWSER_HOST_URL =
    "http://127.0.0.1:8787/ezcater_browser_login";
  process.env.EZCATER_BROWSER_HOST_TOKEN = "x".repeat(32);
  const actions: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.accountKey, "dunn_brothers");
      actions.push(body.input.action);
      return new Response(JSON.stringify({ status: "verification_required" }));
    },
  );
  await browserLoginStep("dunn_brothers", "session", { action: "start" });
  closeLoginBrowser("dunn_brothers");
  assert.deepEqual(actions, ["start", "close"]);
});

test("host browser transport forwards account/code privately without retries or redirects", async (t) => {
  const previous = { ...process.env };
  t.after(() => {
    process.env = previous;
  });
  process.env.EZCATER_BROWSER_HOST_URL =
    "http://127.0.0.1:8787/ezcater_browser_login";
  process.env.EZCATER_BROWSER_HOST_TOKEN = "x".repeat(32);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, process.env.EZCATER_BROWSER_HOST_URL);
    assert.equal(init.redirect, "error");
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      `Bearer ${"x".repeat(32)}`,
    );
    assert.deepEqual(JSON.parse(String(init.body)), {
      accountKey: "mooyah",
      id: "session",
      input: { action: "verify", code: "123456" },
    });
    return new Response(JSON.stringify({ status: "verification_required" }));
  });
  assert.deepEqual(
    await browserHostStep("mooyah", "session", {
      action: "verify",
      code: "123456",
    }),
    { status: "verification_required" },
  );
  assert.equal(calls, 1);
});

test("host configuration fails closed and errors never expose response secrets", async (t) => {
  const previous = { ...process.env };
  t.after(() => {
    process.env = previous;
  });
  process.env.EZCATER_BROWSER_HOST_URL =
    "http://127.0.0.1:8787/ezcater_browser_login";
  delete process.env.EZCATER_BROWSER_HOST_TOKEN;
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("sensitive cookie", { status: 403 }),
  );
  await assert.rejects(browserHostStep("rusty_taco", "id", {}), /Configure/);
  assert.equal(fetch.mock.callCount(), 0);
  process.env.EZCATER_BROWSER_HOST_TOKEN = "x".repeat(32);
  await assert.rejects(
    browserHostStep("rusty_taco", "id", {}),
    /Host browser unavailable/,
  );
  assert.equal(fetch.mock.callCount(), 1);
});
