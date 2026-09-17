import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import childProcess from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { accountStorage } from "../config/accounts";
import {
  connectionAction,
  decrypt,
  enabled,
  encrypt,
  importBrowserSession,
  publicStatus,
} from "../auth/portalConnection.service";
import { closeLoginBrowsers } from "../auth/browserLogin.service";

type WorkerState = Parameters<typeof importBrowserSession>[1];
type IdentityPayload = {
  action: string;
  accountKey: string;
  expectedPortalAccountId: string;
  state: WorkerState;
  code?: string;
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
    EZCATER_PORTAL_CREDENTIALS_FILE: path.join(root, "credentials.env"),
  };
  const previous = Object.fromEntries(
    Object.keys(environment).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, environment);
  await writeFile(
    environment.EZCATER_PORTAL_CREDENTIALS_FILE,
    "dunn_email=synthetic@example.com\ndunn_password=synthetic-password\n",
  );
  t.after(async () => {
    closeLoginBrowsers();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const calls: IdentityPayload[] = [];
  const browserCalls: Record<string, unknown>[] = [];
  let browserReply: (
    payload: Record<string, unknown>,
  ) => Record<string, unknown> = () => ({ status: "verification_required" });
  let reply: (payload: IdentityPayload) => {
    state: WorkerState;
    result: { status: string; error?: string };
  } = (payload) => ({
    state: {
      ...payload.state,
      portalAccountId: payload.expectedPortalAccountId,
      checkedAt: 1789412400,
    },
    result: { status: "connected" } as { status: string; error?: string },
  });
  // Exercise the real private-pipe transport and session writes without starting
  // Python or making portal requests. Any subprocess in these tests is mocked.
  t.mock.method(childProcess, "spawn", (_program: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    let input = "";
    if (args.some((arg) => arg.endsWith("browser_login.py"))) {
      child.stdin.on("data", (chunk: Buffer) => {
        const payload = JSON.parse(chunk.toString());
        browserCalls.push(payload);
        child.stdout.write(JSON.stringify(browserReply(payload)) + "\n");
      });
      return child;
    }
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
    browserCalls,
    dunnFile,
    setBrowserReply(next: typeof browserReply) {
      browserReply = next;
    },
    async readState() {
      return decrypt(
        await readFile(dunnFile("portal.enc")),
        await readFile(dunnFile("encryption.key")),
      );
    },
    async writeState(state: WorkerState) {
      await writeFile(
        dunnFile("portal.enc"),
        encrypt(state, await readFile(dunnFile("encryption.key"))),
      );
    },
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

test("queued HTTP login falls back to a persistent brand browser and accepts the website code", async (t) => {
  const h = await sessionHarness(t);
  h.setReply((p) => ({
    state: p.state,
    result: { status: "reconnect_required", error: "Portal returned HTTP 400" },
  }));
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "start")).status,
    "connecting",
  );
  assert.equal(
    h.calls.length,
    0,
    "the API queues; only the worker contacts ezCater",
  );
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "connecting",
  );
  assert.equal((await h.readState()).loginJob?.phase, "browser");
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "verification_required",
  );
  assert.equal(h.browserCalls[0].accountKey, "dunn_brothers");
  assert.equal(h.browserCalls[0].expectedPortalAccountId, "945312");
  assert.equal(
    h.browserCalls[0].profile,
    path.join(
      path.dirname(h.dunnFile("portal.enc")),
      "automated-browser-profile",
    ),
  );
  assert.equal(
    (
      await connectionAction("dunn_brothers", 1, "verify", {
        code: "123456",
        remember: true,
      })
    ).status,
    "verifying",
  );
  assert.equal(h.browserCalls.length, 1);
  assert.equal(
    (await readFile(h.dunnFile("portal.enc"))).includes(Buffer.from("123456")),
    false,
  );
  h.setBrowserReply((p) => ({
    status: "connected",
    state: {
      accountKey: p.accountKey,
      portalAccountId: "945312",
      status: "connected",
      cookies: [{ value: "synthetic" }],
    },
  }));
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "connected",
  );
  assert.equal(h.browserCalls[1].action, "verify");
  assert.equal(h.browserCalls[1].code, "123456");
  assert.equal((await h.readState()).pendingVerification, undefined);
  assert.equal((await h.readState()).loginJob, undefined);
  await h.assertRustyUnchanged();
});

test("HTTP success never opens a browser and manual disconnect blocks automatic recovery", async (t) => {
  const h = await sessionHarness(t);
  h.setReply((p) => ({
    state: { ...p.state, status: "connected", portalAccountId: "945312" },
    result: { status: "connected" },
  }));
  await connectionAction("dunn_brothers", 1, "start");
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "connected",
  );
  assert.equal(h.browserCalls.length, 0);
  await connectionAction("dunn_brothers", 1, "disconnect");
  await connectionAction("dunn_brothers", 1, "recover");
  await connectionAction("dunn_brothers", 1, "login_tick");
  assert.equal(h.calls.length, 1);
  assert.equal(h.browserCalls.length, 0);
});

test("CAPTCHA pauses for the operator without submitting or exposing credentials", async (t) => {
  const h = await sessionHarness(t);
  await connectionAction("dunn_brothers", 1, "start");
  const state = await h.readState();
  state.loginJob!.phase = "browser";
  await h.writeState(state);
  h.setBrowserReply(() => ({ status: "browser_attention_required" }));
  const result = await connectionAction("dunn_brothers", 1, "login_tick");
  assert.equal(result.status, "browser_attention_required");
  assert.equal("cookies" in result, false);
  assert.equal("loginJob" in result, false);
  await assert.rejects(
    connectionAction("dunn_brothers", 1, "verify", { code: "123456" }),
    /waiting for an email code/,
  );
  await connectionAction("dunn_brothers", 1, "login_tick");
  assert.equal(h.browserCalls[1].action, "status");
});

test("expired or restarted login jobs fail closed and do not replay codes", async (t) => {
  const h = await sessionHarness(t);
  await connectionAction("dunn_brothers", 1, "start");
  const state = await h.readState();
  state.loginJob!.phase = "browser";
  state.loginJob!.owner = "old-worker";
  state.pendingVerification = { code: "123456", remember: true };
  await h.writeState(state);
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "reconnect_required",
  );
  assert.equal((await h.readState()).pendingVerification, undefined);
  assert.equal(h.browserCalls.length, 0);
  assert.equal(h.calls.length, 0);
  await connectionAction("dunn_brothers", 1, "recover");
  assert.equal(
    (await h.readState()).loginJob,
    undefined,
    "no automatic retry loop after a failed recovery",
  );
  state.loginJob!.owner = undefined;
  state.loginJob!.created = Date.now() - 901000;
  await h.writeState(state);
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "reconnect_required",
  );
  assert.equal(h.browserCalls.length, 0);
});

test("a browser returning the wrong account cannot replace the pinned identity", async (t) => {
  const h = await sessionHarness(t);
  await connectionAction("dunn_brothers", 1, "start");
  const state = await h.readState();
  state.loginJob!.phase = "browser";
  await h.writeState(state);
  h.setBrowserReply(() => ({
    status: "connected",
    state: {
      accountKey: "rusty_taco",
      portalAccountId: "943610",
      status: "connected",
    },
  }));
  assert.equal(
    (await connectionAction("dunn_brothers", 1, "login_tick")).status,
    "reconnect_required",
  );
  await h.assertRustyUnchanged();
});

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
test("staging and production require explicit feature opt-in", () => {
  const old = {
    env: process.env.APP_ENV,
    flag: process.env.EZCATER_PORTAL_ENABLED,
  };
  try {
    process.env.APP_ENV = "production";
    process.env.EZCATER_PORTAL_ENABLED = "true";
    assert.equal(enabled(), true);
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
