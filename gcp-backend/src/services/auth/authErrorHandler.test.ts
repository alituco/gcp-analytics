import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { authErrorHandler } from "../../middleware/errorHandler";

test("auth parser and unexpected errors never expose credentials in HTTP responses or logs", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const secret = "PASSWORD_OTP_AND_TOKEN_MUST_STAY_PRIVATE";
  const app = express();
  app.use(express.json({ limit: "1kb" }));
  app.post("/api/auth/cognito/password", (_req, res) => res.sendStatus(204));
  app.post("/api/auth/cognito/challenge", (_req, _res, next) => {
    next(
      Object.assign(new Error(`Provider rejected ${secret}`), { body: secret }),
    );
  });
  app.use(authErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const [path, body, status, code] of [
    [
      "/api/auth/cognito/password",
      `{"password":"${secret}", broken}`,
      400,
      "INVALID_AUTH_REQUEST",
    ],
    [
      "/API/AUTH/cognito/password",
      `{"password":"${secret}", broken}`,
      400,
      "INVALID_AUTH_REQUEST",
    ],
    [
      "/api/auth/login?returnTo=/dashboard",
      `{"password":"${secret}", broken}`,
      400,
      "INVALID_AUTH_REQUEST",
    ],
    ...[
      "/api/access/enrollment/start",
      "/api/access/enrollment/confirm",
      "/api/access/enrollment/password",
      "/api/access/enrollment/native-link",
      "/api/access/invitations/inspect",
      "/api/access/invitations/accept",
      "/api/access/admin/invitations",
      "/API/ACCESS/enrollment/start",
    ].map(
      (path) =>
        [
          path,
          `{"password":"${secret}","invitationToken":"${secret}", broken}`,
          400,
          "INVALID_AUTH_REQUEST",
        ] as const,
    ),
    [
      "/api/auth/cognito/password",
      JSON.stringify({ password: secret.repeat(100) }),
      413,
      "AUTH_REQUEST_TOO_LARGE",
    ],
    [
      "/api/auth/cognito/challenge",
      JSON.stringify({ code: secret }),
      503,
      "AUTH_REQUEST_FAILED",
    ],
  ] as const) {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Pragma"), "no-cache");
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    const text = await response.text();
    assert.equal(JSON.parse(text).code, code);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes("SyntaxError"), false);
    assert.equal(text.includes("Provider rejected"), false);
  }
  const applicationLogs = logs.filter(
    (args) =>
      !(
        args.length === 1 &&
        typeof args[0] === "string" &&
        args[0].startsWith(
          `(node:${process.pid}) [DEP0205] DeprecationWarning:`,
        )
      ),
  );
  assert.deepEqual(applicationLogs, [["AUTH_REQUEST_FAILED"]]);

  const valid = await fetch(`${origin}/api/auth/cognito/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: secret }),
  });
  assert.equal(valid.status, 204);
});

test("errors after an auth response starts reach downstream handling only as sanitized errors", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const app = express();
  const secret = "PRIVATE_CREDENTIAL_AFTER_HEADERS";
  const originalError = Object.assign(new Error(secret), { body: secret });
  let receivedError: unknown;
  app.get("/api/auth/cognito/stream", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.write("started");
    next(originalError);
  });
  app.use(authErrorHandler);
  const downstream: ErrorRequestHandler = (err, _req, res, _next) => {
    void _next; // Express identifies error handlers by their four arguments.
    receivedError = err;
    res.end();
  };
  app.use(downstream);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/cognito/stream`,
  );
  assert.equal(await response.text(), "started");
  assert.notEqual(receivedError, originalError);
  assert.ok(receivedError instanceof Error);
  assert.equal(receivedError.message, "AUTH_REQUEST_FAILED");
  assert.equal(receivedError.stack?.includes(secret), false);
  assert.equal("body" in receivedError, false);
  assert.deepEqual(logs, [["AUTH_REQUEST_FAILED"]]);
});

test("non-authentication errors continue to the existing downstream handler unchanged", async (t) => {
  const app = express();
  const originalError = new Error("non-auth failure");
  let receivedError: unknown;
  app.get("/api/authentication-report", (_req, _res, next) =>
    next(originalError),
  );
  app.use(authErrorHandler);
  const downstream: ErrorRequestHandler = (err, _req, res, _next) => {
    void _next;
    receivedError = err;
    res.status(500).json({ error: "Existing endpoint behavior" });
  };
  app.use(downstream);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/authentication-report`,
  );
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: "Existing endpoint behavior",
  });
  assert.equal(receivedError, originalError);
  assert.equal(response.headers.get("Cache-Control"), null);
});
