import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { CognitoConfig } from "./config";
import {
  decryptSecret,
  encryptSecret,
  hashToken,
  isOpaqueSession,
  pkceChallenge,
  randomToken,
  safeReturnTo,
} from "./crypto";
const config = {
  encryptionKey: randomBytes(32),
  encryptionKeyVersion: "v1",
} as CognitoConfig;
test("secret envelopes are authenticated, random, context-bound, and version-bound", () => {
  const encrypted = encryptSecret(
    "never-store-plaintext",
    "session:one",
    config,
  );
  assert.equal(
    decryptSecret(encrypted, "session:one", config),
    "never-store-plaintext",
  );
  assert.notEqual(
    encrypted,
    encryptSecret("never-store-plaintext", "session:one", config),
  );
  assert.ok(!encrypted.includes("never-store-plaintext"));
  assert.throws(() => decryptSecret(encrypted, "session:two", config));
  assert.throws(() =>
    decryptSecret(encrypted, "session:one", {
      ...config,
      encryptionKeyVersion: "v2",
    }),
  );
  assert.throws(() =>
    decryptSecret(encrypted, "session:one", {
      ...config,
      encryptionKey: randomBytes(32),
    }),
  );
});
test("PKCE matches the published S256 vector and session tokens have no JWT shape", () => {
  assert.equal(
    pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
  const token = `s1.${randomToken()}`;
  assert.ok(isOpaqueSession(token));
  assert.ok(!isOpaqueSession("header.payload.signature"));
  assert.match(hashToken(token), /^[a-f0-9]{64}$/);
});
test("return paths cannot redirect off-site or to auth endpoints", () => {
  assert.equal(
    safeReturnTo("/app/account?tab=security"),
    "/app/account?tab=security",
  );
  for (const bad of [
    "https://attacker.invalid",
    "//attacker.invalid",
    "/\\attacker.invalid",
    "/api/auth/logout",
    "/app\\attacker",
    "/app/\nexample",
    "/app/../../api/auth/logout",
    "/app/..//evil.test",
    "/app/%2e%2e//evil.test",
    "/app/%5c/evil.test",
  ]) {
    assert.equal(safeReturnTo(bad), "/app");
  }
});
