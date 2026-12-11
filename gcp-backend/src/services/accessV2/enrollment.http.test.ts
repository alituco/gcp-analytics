import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import { createEnrollmentRoutes } from "../../routes/enrollment.routes";
import { env } from "../../config/env";
import { AuthError } from "../auth/cognito/errors";
import { randomToken } from "../auth/cognito/crypto";

async function fixture(
  run: (input: {
    post: (
      path: string,
      body: object,
      options?: { origin?: string | null; cookie?: string },
    ) => Promise<Response>;
    calls: unknown[];
    binding: string;
  }) => Promise<void>,
) {
  const settings = {
    AUTH_MODE: "hybrid",
    COGNITO_REGION: "us-west-2",
    COGNITO_USER_POOL_ID: "us-west-2_test",
    COGNITO_CLIENT_ID: "synthetic",
    COGNITO_CLIENT_SECRET: "synthetic",
    COGNITO_DOMAIN: "https://pool.example.invalid",
    COGNITO_CALLBACK_URL: "http://localhost:3040/api/auth/cognito/callback",
    COGNITO_LOGOUT_URL: "http://localhost:3040/",
    AUTH_PUBLIC_ORIGIN: "http://localhost:3040",
    AUTH_SESSION_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const before = Object.fromEntries(
    Object.keys(settings).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, settings);
  const calls: unknown[] = [];
  const binding = randomToken();
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + 600_000);
  const app = express();
  app.use(express.json(), cookieParser());
  app.use(
    "/api",
    createEnrollmentRoutes(() => ({
      inspect: async (token, sessionToken = "") => {
        calls.push({ invitationToken: token, sessionToken });
        if (token === "error") throw new Error("private-provider-detail");
        if (sessionToken === "service-outage")
          throw new AuthError("AUTH_UNAVAILABLE", 503);
        return {
          emailHint: "n***@example.invalid",
          existingAccount: false,
          currentAccount: sessionToken
            ? { email: "nancy@example.invalid", matchesInvitation: false }
            : null,
        };
      },
      state: async (input) => {
        calls.push(input);
        if (input.bindingToken !== binding)
          throw new AuthError("INVALID_TRANSACTION", 400);
        return {
          status: "password_and_mfa_required",
          enrollmentId: id,
          purpose: "native_signup",
          expiresAt,
        };
      },
      start: async (input) => {
        calls.push(input);
        return input.method === "google"
          ? {
              status: "redirect",
              resumed: false,
              enrollmentId: id,
              bindingToken: binding,
              expiresAt,
              redirectUrl: "https://pool.example.invalid/oauth2/authorize",
            }
          : {
              status: "confirmation_required",
              resumed: false,
              enrollmentId: id,
              bindingToken: binding,
              expiresAt,
            };
      },
      confirm: async (input) => {
        calls.push(input);
        if (!input.bindingToken)
          throw new AuthError("INVALID_TRANSACTION", 400);
        return { status: "password_and_mfa_required", enrollmentId: id };
      },
      beginPassword: async (input) => {
        calls.push(input);
        return {
          type: "challenge",
          challenge: "EMAIL_OTP",
          transactionId: randomToken(),
          bindingToken: binding,
          expiresAt,
        };
      },
      nativeLink: async (input) => {
        calls.push(input);
        return {
          status: "confirmation_required",
          resumed: false,
          enrollmentId: id,
          bindingToken: binding,
          expiresAt,
        };
      },
      accept: async (input) => {
        calls.push(input);
        if (!input.sessionToken) throw new AuthError("REAUTH_REQUIRED", 403);
      },
    })),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    await run({
      calls,
      binding,
      post: (path, body, options = {}) =>
        fetch(`${base}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(options.origin === null
              ? {}
              : { Origin: options.origin ?? settings.AUTH_PUBLIC_ORIGIN }),
            ...(options.cookie ? { Cookie: options.cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("enrollment requires exact origin and keeps denied requests private", () =>
  fixture(async (h) => {
    for (const origin of [
      null,
      "https://attacker.invalid",
      "http://localhost:3010",
    ]) {
      const response = await h.post(
        "/access/invitations/inspect",
        { invitationToken: "synthetic" },
        { origin },
      );
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    }
    assert.equal(h.calls.length, 0);
  }));

test("signup returns no browser proof or app session cookie and rejects forged role/org fields", () =>
  fixture(async (h) => {
    const rejected = await h.post("/access/enrollment/start", {
      invitationToken: "synthetic",
      method: "native",
      password: "synthetic",
      role: "owner",
      organizationId: randomUUID(),
    });
    assert.equal(rejected.status, 400);
    assert.equal(h.calls.length, 0);
    const response = await h.post("/access/enrollment/start", {
      invitationToken: "synthetic",
      method: "native",
      password: "synthetic",
    });
    const result = await response.json();
    assert.equal(result.status, "confirmation_required");
    assert.equal(result.bindingToken, undefined);
    const cookie = response.headers.get("set-cookie")!;
    assert.match(cookie, new RegExp(`^${env.COOKIE_NAME}_enrollment=`));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.ok(!cookie.includes(`${env.COOKIE_NAME}=`));
    assert.ok(!JSON.stringify(result).includes(h.binding));
  }));

test("confirmation and acceptance use only server cookies, never caller-submitted bindings or identities", () =>
  fixture(async (h) => {
    assert.equal(
      (
        await h.post("/access/enrollment/confirm", {
          enrollmentId: randomUUID(),
          code: "123456",
          bindingToken: h.binding,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await h.post("/access/enrollment/confirm", {
          enrollmentId: randomUUID(),
          code: "123456",
        })
      ).status,
      400,
    );
    const response = await h.post(
      "/access/enrollment/confirm",
      { enrollmentId: randomUUID(), code: "123456" },
      { cookie: `${env.COOKIE_NAME}_enrollment=${h.binding}` },
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "password_and_mfa_required");
    assert.equal(
      (
        await h.post("/access/invitations/accept", {
          invitationToken: "synthetic",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await h.post("/access/invitations/accept", {
          invitationToken: "synthetic",
          userId: 1,
        })
      ).status,
      400,
    );
  }));

test("unexpected errors are redacted and brute-force attempts hit a bounded rate limit", () =>
  fixture(async (h) => {
    const response = await h.post("/access/invitations/inspect", {
      invitationToken: "error",
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "AUTH_UNAVAILABLE" });
    for (let i = 0; i < 9; i++)
      await h.post("/access/invitations/inspect", {
        invitationToken: "synthetic",
      });
    assert.equal(
      (
        await h.post("/access/invitations/inspect", {
          invitationToken: "synthetic",
        })
      ).status,
      429,
    );
    assert.equal(h.calls.length, 10);
  }));

test("state and retry use only the enrollment cookie and never expose its binding", () =>
  fixture(async (h) => {
    const enrollmentId = randomUUID();
    assert.equal(
      (
        await h.post("/access/enrollment/state", {
          enrollmentId,
          bindingToken: h.binding,
        })
      ).status,
      400,
    );
    assert.equal(
      (await h.post("/access/enrollment/state", { enrollmentId })).status,
      400,
    );
    const response = await h.post(
      "/access/enrollment/state",
      { enrollmentId },
      { cookie: `${env.COOKIE_NAME}_enrollment=${h.binding}` },
    );
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.status, "password_and_mfa_required");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok(!JSON.stringify(value).includes(h.binding));
    await h.post(
      "/access/enrollment/start",
      { invitationToken: "synthetic", method: "native", password: "synthetic" },
      { cookie: `${env.COOKIE_NAME}_enrollment=${h.binding}` },
    );
    assert.equal(
      (h.calls.at(-1) as { bindingToken: string }).bindingToken,
      h.binding,
    );
  }));

test("invitation inspect receives only the configured session cookie and returns private account guidance", () =>
  fixture(async (h) => {
    const anonymous = await h.post(
      "/access/invitations/inspect",
      { invitationToken: "synthetic" },
      { cookie: `${env.COOKIE_NAME}_enrollment=${h.binding}` },
    );
    assert.equal(anonymous.status, 200);
    assert.deepEqual(await anonymous.json(), {
      emailHint: "n***@example.invalid",
      existingAccount: false,
      currentAccount: null,
    });
    assert.deepEqual(h.calls[0], {
      invitationToken: "synthetic",
      sessionToken: "",
    });
    const session = `s1.${randomToken()}`;
    const signedIn = await h.post(
      "/access/invitations/inspect",
      { invitationToken: "synthetic" },
      {
        cookie: `${env.COOKIE_NAME}=${session}; ${env.COOKIE_NAME}_enrollment=${h.binding}`,
      },
    );
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.headers.get("cache-control"), "no-store");
    assert.equal(signedIn.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(h.calls[1], {
      invitationToken: "synthetic",
      sessionToken: session,
    });
    assert.deepEqual(await signedIn.json(), {
      emailHint: "n***@example.invalid",
      existingAccount: false,
      currentAccount: {
        email: "nancy@example.invalid",
        matchesInvitation: false,
      },
    });
    for (const spoof of [
      { email: "new@example.invalid" },
      { sessionToken: session },
      {
        currentAccount: {
          email: "new@example.invalid",
          matchesInvitation: true,
        },
      },
      { matchesInvitation: true },
    ]) {
      const denied = await h.post("/access/invitations/inspect", {
        invitationToken: "synthetic",
        ...spoof,
      });
      assert.equal(denied.status, 400);
    }
    assert.equal(h.calls.length, 2);
  }));

test("invitation account inspection preserves authentication outages instead of claiming a matching session", () =>
  fixture(async (h) => {
    const response = await h.post(
      "/access/invitations/inspect",
      { invitationToken: "synthetic" },
      { cookie: `${env.COOKIE_NAME}=service-outage` },
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "AUTH_UNAVAILABLE" });
  }));
