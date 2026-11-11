import assert from "node:assert/strict";
import test from "node:test";
import {
  authErrorMessage,
  cognitoLoginPath,
  loadAuthConfiguration,
  logoutRedirect,
  safeAuthRedirect,
  shouldRedirectExistingSession,
  shouldRedirectToSignIn,
} from "./authClient";
import { proxyAuthHeaders } from "../api/proxyAuthHeaders";
import { isAuthUnavailable, setAuthUnavailable } from "./authAvailability";

test("native and Google sign-in request remembered sessions only after opting in", () => {
  assert.equal(cognitoLoginPath(), "/api/auth/cognito/login");
  assert.equal(cognitoLoginPath(undefined, false), "/api/auth/cognito/login");
  assert.equal(
    cognitoLoginPath(undefined, true),
    "/api/auth/cognito/login?remember=1",
  );
  assert.equal(
    cognitoLoginPath("Google"),
    "/api/auth/cognito/login?provider=Google",
  );
  assert.equal(
    cognitoLoginPath("Google", false),
    "/api/auth/cognito/login?provider=Google",
  );
  assert.equal(
    cognitoLoginPath("Google", true),
    "/api/auth/cognito/login?provider=Google&remember=1",
  );
});

test("only authentication denials send a user back to sign in", () => {
  assert.equal(shouldRedirectToSignIn(401), true);
  assert.equal(shouldRedirectToSignIn(403), true);
  for (const status of [429, 500, 502, 503, 504]) {
    assert.equal(shouldRedirectToSignIn(status), false);
  }
});

test("auth configuration fails closed when unavailable or malformed", async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("{}", { status: 503 }),
  );
  await assert.rejects(
    loadAuthConfiguration(),
    /Unable to load sign-in options/,
  );
  fetchMock.mock.mockImplementation(
    async () => new Response(JSON.stringify({ mode: "cognito" })),
  );
  await assert.rejects(
    loadAuthConfiguration(),
    /Unable to load sign-in options/,
  );
  const config = { mode: "hybrid", cognitoEnabled: true, googleEnabled: true };
  fetchMock.mock.mockImplementation(
    async () => new Response(JSON.stringify(config)),
  );
  assert.deepEqual(await loadAuthConfiguration(), config);
});

test("logout requires confirmed server revocation and follows Cognito logout", async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("{}", { status: 503 }),
  );
  await assert.rejects(
    logoutRedirect("http://localhost:3010"),
    /Unable to sign out/,
  );
  const logoutUrl =
    "https://dashboard360-test-377790490017.auth.us-west-2.amazoncognito.com/logout?client_id=test&logout_uri=http%3A%2F%2Flocalhost%3A3010%2F";
  fetchMock.mock.mockImplementation(
    async () => new Response(JSON.stringify({ logoutUrl })),
  );
  assert.equal(await logoutRedirect("http://localhost:3010"), logoutUrl);
  fetchMock.mock.mockImplementation(async () => new Response("{}"));
  assert.equal(
    await logoutRedirect("http://localhost:3010"),
    "http://localhost:3010/",
  );
});

test("redirects reject script schemes, external hosts and lookalike Cognito hosts", () => {
  const origin = "http://localhost:3010";
  for (const target of [
    "javascript:alert(1)",
    "data:text/html,test",
    "//example.com/",
    "https://example.com/",
    "https://x.auth.us-west-2.amazoncognito.com.evil.test/",
    "http://x.auth.us-west-2.amazoncognito.com/",
    "https://user:password@x.auth.us-west-2.amazoncognito.com/",
  ])
    assert.throws(() => safeAuthRedirect(target, origin));
  assert.equal(
    safeAuthRedirect("/api/auth/cognito/login?reauth=1", origin),
    `${origin}/api/auth/cognito/login?reauth=1`,
  );
});

test("provider details and unknown callback text never reach the rendered error", () => {
  assert.equal(authErrorMessage(undefined), "");
  assert.match(authErrorMessage("NOT_APPROVED"), /does not have access/);
  assert.match(
    authErrorMessage("TEMPORARILY_UNAVAILABLE"),
    /temporarily unavailable/,
  );
  assert.match(authErrorMessage("ACCOUNT_MISMATCH"), /approved email address/);
  assert.equal(
    authErrorMessage("secret token or provider detail"),
    "We couldn't complete sign-in. Please try again.",
  );
});

test("Google ownership verification guides users to the password and email-code fallback", () => {
  const expected =
    "Sign in with your password and email code, then connect Google from your Account page.";
  assert.equal(authErrorMessage("GOOGLE_VERIFICATION_REQUIRED"), expected);
  assert.equal(authErrorMessage("google_verification_required"), expected);
  assert.notEqual(
    authErrorMessage("GOOGLE_VERIFICATION_REQUIRED"),
    authErrorMessage("NOT_APPROVED"),
  );
});

test("failed linking and reauthentication stay visible when the old session remains valid", () => {
  assert.equal(shouldRedirectExistingSession(200, undefined), true);
  assert.equal(shouldRedirectExistingSession(200, undefined, true), false);
  assert.equal(shouldRedirectExistingSession(200, "", true), false);
  assert.equal(shouldRedirectExistingSession(200, ""), true);
  for (const callbackError of [
    "GOOGLE_VERIFICATION_REQUIRED",
    "ACCOUNT_MISMATCH",
    "INVALID_TRANSACTION",
    "unknown-error",
    ["AUTH_FAILED", "ACCOUNT_MISMATCH"],
  ]) {
    assert.equal(shouldRedirectExistingSession(200, callbackError), false);
    assert.notEqual(authErrorMessage(callbackError), "");
  }
  for (const status of [401, 403, 429, 503]) {
    assert.equal(shouldRedirectExistingSession(status, undefined), false);
  }
});

test("manual API proxies forward actual browser Origin and never invent one", () => {
  assert.deepEqual(proxyAuthHeaders({ cookie: "session=opaque" }), {
    Cookie: "session=opaque",
  });
  assert.deepEqual(
    proxyAuthHeaders({ cookie: "session=opaque", origin: "https://evil.test" }),
    {
      Cookie: "session=opaque",
      Origin: "https://evil.test",
    },
  );
});

test("one successful auth check cannot hide another check's transient error", () => {
  const first = Symbol("first"),
    second = Symbol("second");
  setAuthUnavailable(first, true);
  setAuthUnavailable(second, true);
  setAuthUnavailable(first, false);
  assert.equal(isAuthUnavailable(), true);
  setAuthUnavailable(second, false);
  assert.equal(isAuthUnavailable(), false);
});
