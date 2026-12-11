import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { AuthError } from "./cognito/errors";
import { isOpaqueSession } from "./cognito/crypto";

test("Cognito HTTP boundaries preserve grants, reject CSRF and stale legacy credentials, and fail safely", async (t) => {
  const priorRequireV2 = process.env.ACCESS_REQUIRE_V2;
  process.env.ACCESS_REQUIRE_V2 = "false"; // Exercise the explicit legacy-authorization compatibility mode.
  t.after(() => {
    if (priorRequireV2 === undefined) delete process.env.ACCESS_REQUIRE_V2;
    else process.env.ACCESS_REQUIRE_V2 = priorRequireV2;
  });

  const require = createRequire(__filename);
  let mode = "hybrid";
  let upstreamFailure = false;
  let databaseFailure = false;
  let organizationFailure = false;
  let linkNeedsReauth = false;
  let revoked = false;
  let remembered = false;
  let nativeRemembered = false;
  let nativeCalls = 0;
  let nativeCancelled = false;
  const token = `s1.${"a".repeat(43)}`;
  const user = {
    id: 2,
    email: "approved@example.test",
    password_hash: null,
    role: "viewer",
    franchisee_id: null as number | null,
    is_active: true,
    authorization_version: 1,
    auth_policy: "cognito",
    legacy_auth_valid_after: null as Date | null,
    access_profile: "standard",
  };
  const start = {
    authorizationUrl:
      "https://example.auth.us-west-2.amazoncognito.com/oauth2/authorize?state=opaque",
    bindingToken: "binding",
    state: "opaque",
  };
  const service = {
    AuthError,
    isOpaqueSession,
    getAuthMode: () => mode,
    getCognitoConfig: () => ({ publicOrigin: "http://localhost:3010" }),
    startLogin: async (input: { rememberMe?: boolean }) => {
      remembered = input.rememberMe === true;
      return start;
    },
    beginReauthentication: async () => start,
    beginNativeLogin: async (input: { rememberMe?: boolean }) => {
      nativeCalls++;
      nativeRemembered = input.rememberMe === true;
      return {
        type: "challenge",
        transactionId: "native-transaction",
        bindingToken: "native-binding",
        challenge: "EMAIL_OTP",
        deliveryDestination: "a***@example.test",
        expiresAt: new Date(Date.now() + 300_000),
        session: "private-provider-session",
        username: "private-provider-username",
      };
    },
    continueNativeLogin: async (input: {
      bindingToken: string;
      code?: string;
    }) => {
      if (input.bindingToken !== "native-binding")
        throw new AuthError("INVALID_TRANSACTION", 400);
      if (input.code !== "123456") throw new AuthError("INVALID_CODE", 400);
      return {
        type: "authenticated",
        sessionToken: token,
        expiresAt: new Date(Date.now() + 300_000),
        returnTo: "/app",
        userId: 2,
        provider: "cognito",
        rememberMe: nativeRemembered,
      };
    },
    cancelNativeLogin: async () => {
      nativeCancelled = true;
    },
    completeLogin: async (input: { state: string; bindingToken: string }) => {
      if (input.state !== "valid" || input.bindingToken !== "binding")
        throw new AuthError("INVALID_TRANSACTION", 400);
      return {
        sessionToken: token,
        expiresAt: new Date(Date.now() + 60_000),
        returnTo: "/app",
        userId: 2,
        provider: "cognito",
        rememberMe: remembered,
      };
    },
    authenticateSession: async () => {
      if (upstreamFailure) throw new AuthError("AUTH_UNAVAILABLE", 503);
      if (revoked) return null;
      return {
        userId: 2,
        provider: "cognito",
        googleLinked: false,
        sessionId: "session",
      };
    },
    beginGoogleLink: async () => {
      if (linkNeedsReauth) throw new AuthError("REAUTH_REQUIRED", 403);
      return start;
    },
    revokeSession: async () => {
      revoked = true;
      return {
        logoutUrl: "https://example.auth.us-west-2.amazoncognito.com/logout",
      };
    },
  };
  const id = require.resolve("./cognito");
  const previous = require.cache[id];
  require.cache[id] = Object.assign(new Module(id), {
    loaded: true,
    exports: service,
  });
  t.after(() => {
    if (previous) require.cache[id] = previous;
    else delete require.cache[id];
  });
  t.mock.method(pool, "query", async (sql: string) => {
    if (databaseFailure)
      throw new Error("private database details must not reach the browser");
    if (/FROM public\.platform_admin_assignments/i.test(sql))
      return { rows: [] };
    if (/FROM\s+users\b/i.test(sql)) return { rows: [user] };
    if (/dbac_access_grants/i.test(sql)) return { rows: [] };
    if (/ORDER BY brand_key/i.test(sql)) return { rows: [] };
    if (/FROM franchisees/i.test(sql)) {
      if (organizationFailure)
        throw new Error("private organization database details");
      return { rows: [{ name: "Approved organization" }] };
    }
    throw new Error("Unexpected test database query");
  });
  const { env } =
    require("../../config/env") as typeof import("../../config/env");
  const { authRoutes } =
    require("../../routes/auth.routes") as typeof import("../../routes/auth.routes");
  const { requireAuth } =
    require("../../middleware/requireAuth") as typeof import("../../middleware/requireAuth");
  const app = express();
  app.use(cookieParser(), express.json());
  app.use("/api", authRoutes);
  app.post("/api/protected", requireAuth, (_req, res) =>
    res.json({ ok: true }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (
    path: string,
    options: {
      method?: string;
      cookie?: string;
      origin?: string;
      body?: unknown;
    } = {},
  ) =>
    fetch(base + path, {
      method: options.method ?? "GET",
      redirect: "manual",
      headers: {
        Cookie: options.cookie ?? `${env.COOKIE_NAME}=${token}`,
        ...(options.origin ? { Origin: options.origin } : {}),
        ...(options.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
      },
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
  assert.deepEqual(await (await call("/auth/config")).json(), {
    mode: "hybrid",
    cognitoEnabled: true,
    googleEnabled: true,
    nativePasswordEnabled: true,
  });
  const me = await call("/auth/me");
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.equal(body.user.id, 2);
  assert.equal(body.user.role, "viewer");
  assert.deepEqual(body.user.accessibleBrands, []);
  assert.equal(body.user.authProvider, "cognito");
  assert.equal(me.headers.get("cache-control"), "no-store");

  for (const origin of [undefined, "https://attacker.example"]) {
    assert.equal(
      (await call("/protected", { method: "POST", origin })).status,
      403,
    );
    assert.equal(
      (await call("/auth/logout", { method: "POST", origin })).status,
      403,
    );
    assert.equal(
      (await call("/auth/google/link", { method: "POST", origin })).status,
      403,
    );
  }
  assert.equal(revoked, false);
  assert.equal(
    (
      await call("/protected", {
        method: "POST",
        origin: "http://localhost:3010",
      })
    ).status,
    200,
  );
  const login = await call("/auth/cognito/login?returnTo=%2Fapp");
  assert.equal(login.status, 302);
  assert.match(login.headers.get("set-cookie") ?? "", /HttpOnly/);
  assert.match(login.headers.get("set-cookie") ?? "", /SameSite=Lax/);
  assert.match(
    login.headers.get("set-cookie") ?? "",
    /Path=\/api\/auth\/cognito\/callback/,
  );
  assert.equal(
    (
      await call("/auth/cognito/callback?code=private&state=invalid")
    ).headers.get("location"),
    "/?auth_error=INVALID_TRANSACTION",
  );
  const callback = await call(
    "/auth/cognito/callback?code=private&state=valid&remember=1",
    { cookie: `${env.COOKIE_NAME}_oauth=binding` },
  );
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("location"), "/app");
  assert.equal(callback.headers.get("referrer-policy"), "no-referrer");
  assert.match(callback.headers.get("set-cookie") ?? "", /s1\./);
  const sessionCookie =
    callback.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${env.COOKIE_NAME}=`)) ?? "";
  assert.doesNotMatch(
    sessionCookie,
    /Max-Age|Expires/,
    "callback query cannot promote a non-remembered session",
  );
  await call("/auth/cognito/login?remember=1");
  const rememberedCallback = await call(
    "/auth/cognito/callback?code=private&state=valid",
    { cookie: `${env.COOKIE_NAME}_oauth=binding` },
  );
  const rememberedCookie =
    rememberedCallback.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${env.COOKIE_NAME}=`)) ?? "";
  assert.match(
    rememberedCookie,
    /Max-Age=/,
    "the server-bound choice determines cookie persistence",
  );

  for (const path of [
    "/auth/cognito/password",
    "/auth/cognito/challenge",
    "/auth/cognito/cancel",
  ]) {
    for (const origin of [undefined, "https://attacker.example"])
      assert.equal(
        (await call(path, { method: "POST", origin, body: {} })).status,
        403,
      );
  }
  assert.equal(nativeCalls, 0);
  const nativeStart = await call("/auth/cognito/password", {
    method: "POST",
    origin: "http://localhost:3010",
    body: {
      email: "approved@example.test",
      password: "private-password",
      rememberMe: true,
    },
  });
  assert.equal(nativeStart.status, 200);
  const started = await nativeStart.json();
  assert.equal(started.status, "challenge");
  assert.equal(started.challenge, "EMAIL_OTP");
  assert.doesNotMatch(JSON.stringify(started), /private|binding|sessionToken/);
  assert.match(nativeStart.headers.get("set-cookie") ?? "", /HttpOnly/);
  assert.match(
    nativeStart.headers.get("set-cookie") ?? "",
    /Path=\/api\/auth\/cognito/,
  );
  assert.equal(nativeStart.headers.get("cache-control"), "no-store");
  const unbound = await call("/auth/cognito/challenge", {
    method: "POST",
    origin: "http://localhost:3010",
    body: { transactionId: started.transactionId, code: "123456" },
  });
  assert.equal(unbound.status, 400);
  const wrongCode = await call("/auth/cognito/challenge", {
    method: "POST",
    origin: "http://localhost:3010",
    cookie: `${env.COOKIE_NAME}_native=native-binding`,
    body: { transactionId: started.transactionId, code: "000000" },
  });
  assert.deepEqual(await wrongCode.json(), { code: "INVALID_CODE" });
  assert.equal(
    wrongCode.headers.get("set-cookie"),
    null,
    "a wrong code preserves its challenge binding",
  );
  const nativeComplete = await call("/auth/cognito/challenge", {
    method: "POST",
    origin: "http://localhost:3010",
    cookie: `${env.COOKIE_NAME}_native=native-binding`,
    body: {
      transactionId: started.transactionId,
      code: "123456",
      rememberMe: false,
    },
  });
  assert.deepEqual(await nativeComplete.json(), {
    status: "authenticated",
    returnTo: "/app",
  });
  assert.match(
    nativeComplete.headers
      .getSetCookie()
      .find((v) => v.startsWith(`${env.COOKIE_NAME}=`)) ?? "",
    /Max-Age=/,
  );
  const cancelled = await call("/auth/cognito/cancel", {
    method: "POST",
    origin: "http://localhost:3010",
    cookie: `${env.COOKIE_NAME}_native=native-binding`,
    body: { transactionId: started.transactionId },
  });
  assert.equal(cancelled.status, 204);
  assert.equal(nativeCancelled, true);

  linkNeedsReauth = true;
  const link = await call("/auth/google/link", {
    method: "POST",
    origin: "http://localhost:3010",
  });
  assert.equal(link.status, 403);
  assert.equal((await link.json()).reauthUrl, "/?reauth=1");
  user.access_profile = "dbac_reporting";
  assert.equal(
    (
      await call("/auth/google/link", {
        method: "POST",
        origin: "http://localhost:3010",
      })
    ).status,
    403,
  ); // Fresh-auth required, not a broad DBAC bypass.
  assert.equal(
    (
      await call("/protected", {
        method: "POST",
        origin: "http://localhost:3010",
      })
    ).status,
    403,
  );
  user.access_profile = "standard";

  const legacy = `${env.COOKIE_NAME}=${jwt.sign({ sub: "2", iat: 1000 }, env.JWT_SECRET)}`;
  assert.equal((await call("/auth/me", { cookie: legacy })).status, 401);
  user.auth_policy = "legacy";
  user.legacy_auth_valid_after = new Date(1_001_000);
  assert.equal((await call("/auth/me", { cookie: legacy })).status, 401);
  user.legacy_auth_valid_after = null;
  assert.equal((await call("/auth/me", { cookie: legacy })).status, 200);
  mode = "cognito";
  assert.equal((await call("/auth/me", { cookie: legacy })).status, 401);
  mode = "hybrid";
  user.auth_policy = "cognito";
  upstreamFailure = true;
  const unavailable = await call("/auth/me");
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("set-cookie"), null);
  upstreamFailure = false;
  databaseFailure = true;
  const dbFailure = await call("/auth/me");
  assert.equal(dbFailure.status, 503);
  assert.equal((await dbFailure.text()).includes("private"), false);
  databaseFailure = false;
  user.franchisee_id = 1;
  organizationFailure = true;
  const organizationUnavailable = await call("/auth/me");
  assert.equal(organizationUnavailable.status, 503);
  assert.equal(
    (await organizationUnavailable.text()).includes("private"),
    false,
  );
  user.franchisee_id = null;
  organizationFailure = false;
  user.is_active = false;
  assert.equal((await call("/auth/me")).status, 403);
  user.is_active = true;
  const logout = await call("/auth/logout", {
    method: "POST",
    origin: "http://localhost:3010",
  });
  assert.equal(logout.status, 200);
  assert.match((await logout.json()).logoutUrl, /\/logout$/);
  assert.equal((await call("/auth/me")).status, 401);
});
