import assert from "node:assert/strict";
import test from "node:test";
import {
  answerPasswordChallenge,
  cancelPasswordChallenge,
  isEmailVerificationCode,
  newPasswordError,
  newPasswordRequirements,
  parsePasswordAuthResult,
  PasswordAuthError,
  passwordAuthError,
  startPasswordSignIn,
} from "./cognitoPassword";

const emailChallenge = {
  status: "challenge",
  challenge: "EMAIL_OTP",
  transactionId: "opaque-server-transaction",
  deliveryDestination: "a***@example.com",
  expiresAt: "2030-01-01T00:00:00.000Z",
};

test("password initiation uses a same-origin POST and binds remember and reauthentication explicitly", async (t) => {
  const calls: Array<{ url: unknown; options?: RequestInit }> = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, options?: RequestInit) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(emailChallenge));
    },
  );
  assert.deepEqual(
    await startPasswordSignIn({
      email: " USER@Example.com ",
      password: "private-test-password",
      rememberMe: true,
    }),
    emailChallenge,
  );
  assert.equal(calls[0].url, "/api/auth/cognito/password");
  assert.equal(calls[0].options?.method, "POST");
  assert.equal(calls[0].options?.credentials, "include");
  assert.equal(calls[0].options?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[0].options?.body)), {
    email: "user@example.com",
    password: "private-test-password",
    rememberMe: true,
  });
  await startPasswordSignIn({
    email: "user@example.com",
    password: "private-test-password",
    rememberMe: false,
    reauth: true,
  });
  assert.deepEqual(JSON.parse(String(calls[1].options?.body)), {
    email: "user@example.com",
    password: "private-test-password",
    rememberMe: false,
    reauth: true,
  });
});

test("challenge requests send only the transaction and current answer, never retain the original password", async (t) => {
  const bodies: unknown[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, options?: RequestInit) => {
      assert.equal(url, "/api/auth/cognito/challenge");
      assert.equal(options?.method, "POST");
      assert.equal(options?.credentials, "include");
      bodies.push(JSON.parse(String(options?.body)));
      return new Response(
        JSON.stringify({ status: "authenticated", returnTo: "/app/account" }),
      );
    },
  );
  assert.deepEqual(
    await answerPasswordChallenge({ transactionId: "tx", code: " 123456 " }),
    { status: "authenticated", returnTo: "/app/account" },
  );
  await answerPasswordChallenge({
    transactionId: "tx2",
    newPassword: "A-test-password-2!",
  });
  assert.deepEqual(bodies, [
    { transactionId: "tx", code: "123456" },
    { transactionId: "tx2", newPassword: "A-test-password-2!" },
  ]);
});

test("only supported challenges and internal success destinations are accepted", () => {
  assert.equal(
    parsePasswordAuthResult({
      ...emailChallenge,
      challenge: "NEW_PASSWORD_REQUIRED",
    }).status,
    "challenge",
  );
  for (const invalid of [
    null,
    {},
    { ...emailChallenge, challenge: "SOFTWARE_TOKEN_MFA" },
    { ...emailChallenge, challenge: ["EMAIL_OTP"] },
    { ...emailChallenge, expiresAt: "never" },
    { ...emailChallenge, transactionId: "" },
    { status: "authenticated", returnTo: "//evil.test" },
    { status: "authenticated", returnTo: "/app/../admin" },
    { status: "authenticated", returnTo: "https://example.com" },
  ]) {
    assert.throws(() => parsePasswordAuthResult(invalid), {
      code: "TEMPORARILY_UNAVAILABLE",
    });
  }
});

test("challenge errors give safe actionable messages without provider text or request credentials", async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          code: "INVALID_CODE",
          error: "private provider details",
        }),
        { status: 400 },
      ),
  );
  for (const code of [
    "INVALID_AUTH",
    "INVALID_CODE",
    "PASSWORD_POLICY",
    "CHALLENGE_EXPIRED",
    "RATE_LIMITED",
    "REAUTH_REQUIRED",
    "NOT_APPROVED",
    "TEMPORARILY_UNAVAILABLE",
  ]) {
    fetchMock.mock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ code, error: "private provider details" }),
          { status: 400 },
        ),
    );
    await assert.rejects(
      answerPasswordChallenge({ transactionId: "tx", code: "123456" }),
      (error: unknown) => {
        assert.ok(error instanceof PasswordAuthError);
        assert.equal(error.code, code);
        assert.ok(error.message.length > 0);
        assert.ok(!error.message.includes("private provider details"));
        return true;
      },
    );
  }
  fetchMock.mock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ code: "unknown-secret-value" }), {
        status: 500,
      }),
  );
  await assert.rejects(
    answerPasswordChallenge({ transactionId: "tx", code: "123456" }),
    { code: "TEMPORARILY_UNAVAILABLE" },
  );
  fetchMock.mock.mockImplementation(
    async () => new Response("rate limited", { status: 429 }),
  );
  await assert.rejects(
    answerPasswordChallenge({ transactionId: "tx", code: "123456" }),
    { code: "RATE_LIMITED" },
  );
  assert.equal(
    passwordAuthError(new Error("private transport detail")).message.includes(
      "private transport detail",
    ),
    false,
  );
});

test("password confirmation and six-digit email code validation reject incomplete input", () => {
  for (const weak of [
    "Short1!",
    "no-uppercase-123!",
    "NO-LOWERCASE-123!",
    "No-Numbers-Here!",
    "NoSymbolsHere123",
  ]) {
    assert.match(newPasswordError(weak, weak) ?? "", /12 characters/);
    assert.ok(newPasswordError(weak));
  }
  assert.equal(newPasswordError("A-valid-password-1!"), null);
  assert.deepEqual(
    newPasswordRequirements("Hello world!").map((rule) => rule.met),
    [true, true, false, true],
  );
  assert.ok(newPasswordError("Password 12345"));
  assert.match(
    newPasswordError("A-valid-password-1!", "Different-password-2!") ?? "",
    /don't match/,
  );
  assert.equal(
    newPasswordError("A-valid-password-1!", "A-valid-password-1!"),
    null,
  );
  assert.equal(isEmailVerificationCode(" 123456 "), true);
  for (const invalid of ["", "12345", "1234567", "12345a", "12 456"])
    assert.equal(isEmailVerificationCode(invalid), false);
});

test("start-over cancellation is best effort and does not submit credentials", async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, options?: RequestInit) => {
      assert.equal(url, "/api/auth/cognito/cancel");
      assert.equal(options?.credentials, "include");
      assert.deepEqual(JSON.parse(String(options?.body)), {
        transactionId: "tx",
      });
      throw new Error("offline");
    },
  );
  await assert.doesNotReject(cancelPasswordChallenge("tx"));
  fetchMock.mock.mockImplementation(
    async () => new Response("failure", { status: 503 }),
  );
  await assert.doesNotReject(cancelPasswordChallenge("tx"));
});
