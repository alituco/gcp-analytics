import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { encrypt, decrypt, enabled, publicStatus } from "./connection.service";

test("session encryption authenticates data and does not expose cookie plaintext", () => {
  const key = randomBytes(32);
  const state = { status: "connected", cookies: [{ value: "private-cookie" }] };
  const data = encrypt(state, key);
  assert.equal(data.includes(Buffer.from("private-cookie")), false);
  assert.deepEqual(decrypt(data, key), state);
  assert.throws(() => decrypt(data, randomBytes(32)));
  data[data.length - 1] ^= 1;
  assert.throws(() => decrypt(data, key));
});
test("public status excludes cookies and challenge tokens, and expires pending challenges", () => {
  const status = publicStatus({
    status: "verification_required",
    cookies: "private",
    challenge: { created: Date.now() / 1000 - 601 },
  });
  assert.equal(status.status, "reconnect_required");
  assert.equal(status.checkedAt, null);
  assert.equal(typeof status.verificationRequestedAt, "string");
  assert.equal("cookies" in status, false);
  assert.equal("challenge" in status, false);
});
test("production cannot enable this local feature", () => {
  const old = {
    env: process.env.APP_ENV,
    flag: process.env.EZCATER_PORTAL_ENABLED,
  };
  try {
    process.env.APP_ENV = "production";
    process.env.EZCATER_PORTAL_ENABLED = "true";
    assert.equal(enabled(), false);
    process.env.APP_ENV = "staging";
    assert.equal(enabled(), true);
    process.env.EZCATER_PORTAL_ENABLED = "false";
    assert.equal(enabled(), false);
  } finally {
    process.env.APP_ENV = old.env;
    process.env.EZCATER_PORTAL_ENABLED = old.flag;
  }
});
test("public status converts Python epoch seconds to an ISO timestamp", () => {
  assert.equal(
    publicStatus({ status: "connected", checkedAt: 1789412400 }).checkedAt,
    new Date(1789412400 * 1000).toISOString(),
  );
});
