import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  accountStorage,
  getPortalAccount,
  listPortalAccounts,
} from "../config/accounts";
import {
  accountCredentials,
  adoptSharedRustySession,
  connectionAction,
  decrypt,
  encrypt,
  validateAccountState,
} from "../auth/portalConnection.service";

test("account registry exposes metadata, not credential configuration", () => {
  assert.deepEqual(
    listPortalAccounts().map((a) => a.key),
    ["mooyah", "rusty_taco", "dunn_brothers"],
  );
  for (const account of listPortalAccounts()) {
    assert.deepEqual(Object.keys(account).sort(), ["brandKey", "key", "label"]);
  }
  for (const key of ["", "../../rusty_taco", "unknown_brand", "RUSTY_TACO"])
    assert.throws(() => getPortalAccount(key), /configured/);
  assert.notEqual(
    accountStorage("rusty_taco"),
    accountStorage("dunn_brothers"),
  );
});

test("credentials select the configured prefix without cross-account or legacy fallback", () => {
  const credentials = {
    rusty_email: "rusty@example.test",
    rusty_password: "rusty-test",
    dunn_email: "dunn@example.test",
    dunn_password: "dunn-test",
    email: "old@example.test",
    password: "old-test",
  };
  assert.deepEqual(accountCredentials("dunn_brothers", credentials), {
    email: "dunn@example.test",
    password: "dunn-test",
  });
  assert.deepEqual(accountCredentials("rusty_taco", credentials), {
    email: "rusty@example.test",
    password: "rusty-test",
  });
  assert.throws(
    () =>
      accountCredentials("dunn_brothers", {
        ...credentials,
        dunn_password: "",
      }),
    /selected account/,
  );
  assert.throws(
    () =>
      accountCredentials("rusty_taco", { email: "legacy", password: "legacy" }),
    /selected account/,
  );
});

test("saved sessions reject wrong account ownership and pinned portal identity", () => {
  assert.throws(
    () => validateAccountState("dunn_brothers", { accountKey: "rusty_taco" }),
    /another/,
  );
  assert.throws(
    () =>
      validateAccountState("rusty_taco", {
        accountKey: "rusty_taco",
        portalAccountId: "123",
      }),
    /unexpected/,
  );
  validateAccountState("rusty_taco", {
    accountKey: "rusty_taco",
    portalAccountId: "943610",
  });
  assert.throws(
    () =>
      validateAccountState("dunn_brothers", {
        accountKey: "dunn_brothers",
        portalAccountId: "943610",
      }),
    /unexpected/,
  );
  validateAccountState("dunn_brothers", {
    accountKey: "dunn_brothers",
    portalAccountId: "945312",
  });
});

test("explicit Rusty adoption preserves original bytes and never populates Dunn or overwrites a scoped session", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ezcater-accounts-"));
  const saved = {
    root: process.env.EZCATER_PORTAL_STATE_DIR,
    env: process.env.APP_ENV,
    flag: process.env.EZCATER_PORTAL_ENABLED,
  };
  process.env.EZCATER_PORTAL_STATE_DIR = directory;
  process.env.APP_ENV = "staging";
  process.env.EZCATER_PORTAL_ENABLED = "true";
  try {
    const key = randomBytes(32);
    const raw = encrypt(
      { status: "connected", cookies: [{ value: "private" }] },
      key,
    );
    await writeFile(path.join(directory, "encryption.key"), key);
    await writeFile(path.join(directory, "portal.enc"), raw);
    assert.equal(await adoptSharedRustySession(), true);
    assert.equal(await adoptSharedRustySession(), false);
    assert.deepEqual(await readFile(path.join(directory, "portal.enc")), raw);
    const scopedKey = await readFile(
      path.join(accountStorage("rusty_taco"), "encryption.key"),
    );
    const scoped = await readFile(
      path.join(accountStorage("rusty_taco"), "portal.enc"),
    );
    assert.equal(decrypt(scoped, scopedKey).accountKey, "rusty_taco");
    assert.equal(
      (await connectionAction("dunn_brothers", 1, "status")).status,
      "disconnected",
    );
    await connectionAction("dunn_brothers", 1, "disconnect");
    assert.deepEqual(
      await readFile(path.join(accountStorage("rusty_taco"), "portal.enc")),
      scoped,
    );
  } finally {
    for (const [name, value] of Object.entries({
      EZCATER_PORTAL_STATE_DIR: saved.root,
      APP_ENV: saved.env,
      EZCATER_PORTAL_ENABLED: saved.flag,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
