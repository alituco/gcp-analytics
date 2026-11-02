import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import test, { type TestContext } from "node:test";
import {
  acknowledgeWakeRequests,
  createWorkerControl,
  idleWorkerEnabled,
  listWakeRequests,
  readWorkerStatus,
  writeWakeRequest,
} from "../jobs/workerControl.service";

async function directory(t: TestContext) {
  // Keep Unix socket paths below the macOS limit as well as Linux's limit.
  const root = await mkdtemp("/tmp/ec-control-");
  const prior = process.env.EZCATER_PORTAL_STATE_DIR;
  process.env.EZCATER_PORTAL_STATE_DIR = root;
  t.after(async () => {
    if (prior === undefined) delete process.env.EZCATER_PORTAL_STATE_DIR;
    else process.env.EZCATER_PORTAL_STATE_DIR = prior;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("wake requests are private, durable, validated, and acknowledged by captured UUID only", async (t) => {
  const root = await directory(t);
  await assert.rejects(writeWakeRequest("../outside"));
  assert.deepEqual(await listWakeRequests(), []);
  await writeWakeRequest("rusty_taco");
  const captured = await listWakeRequests();
  await writeWakeRequest("rusty_taco");
  const all = await listWakeRequests();
  assert.equal(all.length, 2);
  assert.notEqual(all[0].id, all[1].id);
  assert.equal(
    (await stat(path.join(root, "worker-control"))).mode & 0o777,
    0o700,
  );
  assert.equal(
    (
      await stat(
        path.join(root, "worker-control", "wake", `${captured[0].id}.json`),
      )
    ).mode & 0o777,
    0o600,
  );
  await acknowledgeWakeRequests(captured);
  const remaining = await listWakeRequests();
  assert.equal(remaining.length, 1);
  assert.notEqual(remaining[0].id, captured[0].id);
  await acknowledgeWakeRequests(captured);
  assert.deepEqual(await listWakeRequests(), remaining);
  await assert.rejects(
    acknowledgeWakeRequests([
      { id: "../../outside", accountKey: "rusty_taco" },
    ]),
  );
});

test("local scan wakes an idle worker when filesystem watching is unavailable", async (t) => {
  await directory(t);
  t.mock.method(fs, "watch", () => {
    throw new Error("watch unavailable");
  });
  const control = await createWorkerControl();
  t.after(() => control.close());
  await control.update({
    state: "idle",
    nextWakeAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const started = Date.now();
  const waiting = control.waitUntil(Date.now() + 5_000);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await writeWakeRequest("mooyah");
  await waiting;
  assert.ok(
    Date.now() - started < 3_000,
    "scan must wake before the long deadline",
  );
  assert.equal((await readWorkerStatus()).state, "idle");
});

test("duplicate instance cannot overwrite or remove healthy worker status", async (t) => {
  const root = await directory(t);
  const control = await createWorkerControl();
  t.after(() => control.close());
  await control.update({ state: "working", activeRunId: "a-run" });
  await assert.rejects(createWorkerControl(), /already running/);
  assert.deepEqual(
    {
      online: (await readWorkerStatus()).online,
      run: (await readWorkerStatus()).activeRunId,
    },
    { online: true, run: "a-run" },
  );
  const files = (await readdir(path.join(root, "worker-control"))).filter(
    (name) => name.endsWith(".json"),
  );
  assert.equal(files.length, 1);
  const filename = path.join(root, "worker-control", files[0]);
  const stored = JSON.parse(await readFile(filename, "utf8"));
  await writeFile(
    filename,
    JSON.stringify({
      ...stored,
      heartbeatAt: new Date(Date.now() - 181_000).toISOString(),
    }),
  );
  assert.equal(
    (await readWorkerStatus()).online,
    false,
    "stale heartbeat must fail even if a socket is reachable",
  );
  await control.update({ state: "idle" });
  assert.equal((await readWorkerStatus()).online, true);
  await control.close();
  assert.equal((await readWorkerStatus()).online, false);
});

test("interrupted health probes cannot crash the worker while it writes a response", async (t) => {
  await directory(t);
  let nextError: string | null = null;
  const injected: string[] = [];
  const createServer = net.createServer;
  t.mock.method(net, "createServer", (listener: (socket: net.Socket) => void) =>
    createServer((socket) => {
      const code = nextError;
      nextError = null;
      if (code) {
        // Deterministically reproduce a peer closing during the first write on
        // an actual accepted socket, before control returns to the event loop.
        t.mock.method(socket, "end", () => {
          injected.push(code);
          socket.emit(
            "error",
            Object.assign(new Error("probe disconnected"), { code }),
          );
          return socket;
        });
      }
      listener(socket);
    }),
  );
  const control = await createWorkerControl();
  t.after(() => control.close());
  await control.update({ state: "working", activeRunId: "still-working" });
  for (const code of ["EPIPE", "ECONNRESET"]) {
    nextError = code;
    assert.equal((await readWorkerStatus()).online, false);
    const recovered = await readWorkerStatus();
    assert.equal(recovered.online, true);
    assert.equal(recovered.activeRunId, "still-working");
  }
  assert.deepEqual(injected, ["EPIPE", "ECONNRESET"]);
  const waiting = control.waitUntil(Date.now() + 60_000);
  await writeWakeRequest("rusty_taco");
  await waiting;
  assert.equal((await listWakeRequests()).length, 1);
});

test("crashed worker's fresh file is offline and does not block a replacement", async (t) => {
  await directory(t);
  const modulePath = require.resolve("../jobs/workerControl.service");
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      `require(${JSON.stringify(modulePath)}).createWorkerControl().then(() => console.log('ready')).catch(() => process.exit(1))`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env } },
  );
  t.after(() => {
    child.kill("SIGKILL");
  });
  await Promise.race([
    once(child.stdout!, "data"),
    once(child, "exit").then(() => {
      throw new Error("worker child exited before ready");
    }),
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error("worker child startup timed out")),
        8_000,
      );
      timer.unref();
    }),
  ]);
  assert.equal((await readWorkerStatus()).online, true);
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  assert.equal((await readWorkerStatus()).online, false);
  const replacement = await createWorkerControl();
  t.after(() => replacement.close());
  assert.equal((await readWorkerStatus()).online, true);
});

test("simultaneous registrations never admit two workers or damage a later owner", async (t) => {
  await directory(t);
  const attempts = await Promise.allSettled([
    createWorkerControl(),
    createWorkerControl(),
  ]);
  const admitted = attempts.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  t.after(async () => {
    for (const control of admitted) await control.close();
  });
  assert.ok(admitted.length <= 1);
  for (const control of admitted) await control.close();
  const replacement = await createWorkerControl();
  t.after(() => replacement.close());
  assert.equal((await readWorkerStatus()).online, true);
});

test("idle worker refreshes its local heartbeat while preserving its wake deadline", async (t) => {
  await directory(t);
  const originalInterval = global.setInterval;
  t.mock.method(
    global,
    "setInterval",
    (callback: () => void, interval: number) =>
      originalInterval(callback, interval === 30_000 ? 15 : interval),
  );
  const control = await createWorkerControl();
  t.after(() => control.close());
  const nextWakeAt = new Date(Date.now() + 60_000).toISOString();
  await control.update({ state: "idle", nextWakeAt });
  const first = await readWorkerStatus();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const later = await readWorkerStatus();
  assert.equal(later.online, true);
  assert.equal(later.state, "idle");
  assert.equal(later.nextWakeAt, nextWakeAt);
  assert.ok(Date.parse(later.heartbeatAt!) > Date.parse(first.heartbeatAt!));
});

test("explicit wake, deadline, and close resolve pending waits without database access", async (t) => {
  await directory(t);
  const control = await createWorkerControl();
  t.after(() => control.close());
  const waiting = control.waitUntil(Date.now() + 60_000);
  control.wake();
  await waiting;
  await control.waitUntil(Date.now() + 10);
  const closing = control.waitUntil(Date.now() + 60_000);
  await control.close();
  await closing;
  assert.equal(require.cache[require.resolve("../../../config/db")], undefined);
});

test("idle mode requires explicit true", (t) => {
  const prior = process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED;
  t.after(() => {
    if (prior === undefined)
      delete process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED;
    else process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED = prior;
  });
  for (const value of [undefined, "false", "TRUE", "1"]) {
    if (value === undefined)
      delete process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED;
    else process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED = value;
    assert.equal(idleWorkerEnabled(), false);
  }
  process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED = "true";
  assert.equal(idleWorkerEnabled(), true);
});
