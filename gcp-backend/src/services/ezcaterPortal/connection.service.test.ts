import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import childProcess from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { accountStorage } from "./accounts";
import {
  connectionAction,
  decrypt,
  enabled,
  encrypt,
  importBrowserSession,
  publicStatus,
} from "./connection.service";

type WorkerState = Parameters<typeof importBrowserSession>[1];
type IdentityPayload = {
  action: string;
  accountKey: string;
  expectedPortalAccountId: string;
  state: WorkerState;
};

async function sessionHarness(t: TestContext) {
  const root = await mkdtemp(
    path.join(tmpdir(), "ezcater-session-regression-"),
  );
  const environment = {
    APP_ENV: "staging",
    EZCATER_PORTAL_ENABLED: "true",
    EZCATER_PORTAL_STATE_DIR: root,
    EZCATER_PORTAL_RUSTY_ACCOUNT_ID: "943610",
    EZCATER_PORTAL_DUNN_ACCOUNT_ID: "945312",
  };
  const previous = Object.fromEntries(
    Object.keys(environment).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, environment);
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const calls: IdentityPayload[] = [];
  let reply = (payload: IdentityPayload) => ({
    state: {
      ...payload.state,
      portalAccountId: payload.expectedPortalAccountId,
      checkedAt: 1789412400,
    },
    result: { status: "connected" } as { status: string; error?: string },
  });
  // Exercise the real private-pipe transport and session writes without starting
  // Python or making portal requests. Any subprocess in these tests is mocked.
  t.mock.method(childProcess, "spawn", () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    let input = "";
    child.stdin.on("data", (chunk: Buffer) => (input += chunk.toString()));
    child.stdin.on("finish", () => {
      const payload: IdentityPayload = JSON.parse(input);
      calls.push(payload);
      child.stdout.write(JSON.stringify(reply(payload)));
      child.emit("close", 0);
    });
    return child;
  });

  const rustyRoot = accountStorage("rusty_taco");
  await mkdir(rustyRoot, { recursive: true });
  const rustyKey = randomBytes(32);
  const rustyBytes = encrypt(
    {
      accountKey: "rusty_taco",
      portalAccountId: "943610",
      status: "connected",
      cookies: [{ value: "synthetic-rusty-cookie" }],
    },
    rustyKey,
  );
  await writeFile(path.join(rustyRoot, "encryption.key"), rustyKey);
  await writeFile(path.join(rustyRoot, "portal.enc"), rustyBytes);
  const dunnFile = (name: string) =>
    path.join(accountStorage("dunn_brothers"), name);
  return {
    calls,
    dunnFile,
    setReply(next: typeof reply) {
      reply = next;
    },
    async assertRustyUnchanged() {
      assert.deepEqual(
        await readFile(path.join(rustyRoot, "portal.enc")),
        rustyBytes,
      );
      assert.deepEqual(
        await readFile(path.join(rustyRoot, "encryption.key")),
        rustyKey,
      );
    },
  };
}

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

test("disconnect preserves the durable identity pin and rejects a different reconnect identity", async (t) => {
  const h = await sessionHarness(t);
  const status = await importBrowserSession("dunn_brothers", {
    cookies: [{ value: "synthetic-dunn-cookie" }],
  });
  assert.equal(status.status, "connected");
  assert.equal(status.portalAccountId, "945312");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].action, "identity");
  assert.equal(h.calls[0].accountKey, "dunn_brothers");
  assert.equal(h.calls[0].expectedPortalAccountId, "945312");
  const identity = await readFile(h.dunnFile("identity.json"));
  const key = await readFile(h.dunnFile("encryption.key"));
  assert.deepEqual(JSON.parse(identity.toString()), {
    portalAccountId: "945312",
  });

  await connectionAction("dunn_brothers", 1, "disconnect");
  await assert.rejects(readFile(h.dunnFile("portal.enc")), { code: "ENOENT" });
  assert.deepEqual(await readFile(h.dunnFile("identity.json")), identity);
  assert.deepEqual(await readFile(h.dunnFile("encryption.key")), key);
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "status")).status,
    "disconnected",
  );

  // Even changing the configured identity cannot silently replace the durable
  // binding after the session has been cleared.
  process.env.EZCATER_PORTAL_DUNN_ACCOUNT_ID = "999";
  await assert.rejects(
    importBrowserSession("dunn_brothers", { cookies: [] }),
    /unexpected ezCater portal identity/,
  );
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].expectedPortalAccountId, "999");
  assert.deepEqual(await readFile(h.dunnFile("identity.json")), identity);
  await assert.rejects(readFile(h.dunnFile("portal.enc")), { code: "ENOENT" });
  await h.assertRustyUnchanged();
});

test("corrupt and wrongly attributed sessions expose recovery status and can be cleared independently", async (t) => {
  const h = await sessionHarness(t);
  await importBrowserSession("dunn_brothers", { cookies: [] });
  const key = await readFile(h.dunnFile("encryption.key"));
  const identity = await readFile(h.dunnFile("identity.json"));
  for (const damaged of [
    Buffer.from("invalid synthetic ciphertext"),
    encrypt({ accountKey: "rusty_taco", status: "connected" }, key),
    encrypt(
      {
        accountKey: "dunn_brothers",
        portalAccountId: "943610",
        status: "connected",
      },
      key,
    ),
  ]) {
    await writeFile(h.dunnFile("portal.enc"), damaged);
    const status = await connectionAction("dunn_brothers", 1, "status");
    assert.equal(status.status, "reconnect_required");
    assert.match(String(status.message), /Clear this account/);
    assert.equal("cookies" in status, false);
    const cleared = await connectionAction("dunn_brothers", 1, "disconnect");
    assert.equal(cleared.status, "disconnected");
    await assert.rejects(readFile(h.dunnFile("portal.enc")), {
      code: "ENOENT",
    });
    assert.deepEqual(await readFile(h.dunnFile("identity.json")), identity);
    assert.deepEqual(await readFile(h.dunnFile("encryption.key")), key);
    await h.assertRustyUnchanged();
  }
  assert.equal(h.calls.length, 1, "recovery must not trigger a portal request");
});

test("failed browser identity verification preserves both saved account sessions and the pin", async (t) => {
  const h = await sessionHarness(t);
  await importBrowserSession("dunn_brothers", {
    cookies: [{ value: "synthetic-original-cookie" }],
  });
  const session = await readFile(h.dunnFile("portal.enc"));
  const key = await readFile(h.dunnFile("encryption.key"));
  const identity = await readFile(h.dunnFile("identity.json"));
  h.setReply((payload) => ({
    state: {
      ...payload.state,
      portalAccountId: "943610",
      checkedAt: 1789412400,
    },
    result: {
      status: "reconnect_required",
      error: "Synthetic portal account mismatch",
    },
  }));
  await assert.rejects(
    importBrowserSession("dunn_brothers", {
      cookies: [{ value: "synthetic-rejected-cookie" }],
    }),
    /Browser session identity could not be verified/,
  );
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].expectedPortalAccountId, "945312");
  assert.deepEqual(await readFile(h.dunnFile("portal.enc")), session);
  assert.deepEqual(await readFile(h.dunnFile("encryption.key")), key);
  assert.deepEqual(await readFile(h.dunnFile("identity.json")), identity);
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "status")).status,
    "connected",
  );
  await h.assertRustyUnchanged();
});
