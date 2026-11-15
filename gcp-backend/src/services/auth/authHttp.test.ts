import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import {
  createAuthRateLimit,
  legacyCredentialsAllowed,
  privateAuthResponse,
} from "./authHttp";

test("legacy cutoff and per-account policy block old credentials during hybrid rollout and rollback", () => {
  const prior = process.env.AUTH_MODE;
  try {
    process.env.AUTH_MODE = "hybrid";
    assert.equal(legacyCredentialsAllowed({ auth_policy: "cognito" }), false);
    const user = {
      auth_policy: "legacy",
      legacy_auth_valid_after: new Date(1_000_000),
    };
    assert.equal(legacyCredentialsAllowed(user, 999), false);
    assert.equal(legacyCredentialsAllowed(user, 1000), false);
    assert.equal(legacyCredentialsAllowed(user, NaN), false);
    assert.equal(legacyCredentialsAllowed(user, 1001), true);
    process.env.AUTH_MODE = "legacy";
    assert.equal(
      legacyCredentialsAllowed({ auth_policy: "cognito" }, 2000),
      false,
    );
    assert.equal(legacyCredentialsAllowed(user, 999), false);
    process.env.AUTH_MODE = "cognito";
    assert.equal(legacyCredentialsAllowed({}, 2000), false);
  } finally {
    if (prior === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = prior;
  }
});

test("auth response headers and rate limits cover unsuccessful requests too", async (t) => {
  const app = express();
  app.get(
    "/login",
    privateAuthResponse,
    createAuthRateLimit(2, 60_000),
    (_req, res) => res.status(401).json({ error: "unauthorized" }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/login`;
  const first = await fetch(url);
  assert.equal(first.status, 401);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await fetch(url)).status, 401);
  const blocked = await fetch(url);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
});
