import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const probePath = path.resolve(
  __dirname,
  "../../../../../deploy/ezcater_readonly_probe.cjs",
);
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Operational CommonJS probe has no application startup imports.
const probe = require(probePath) as {
  localState(): Promise<{
    auth: {
      accountKey: string;
      status: string;
      hasLoginJob: boolean | null;
      hasPendingVerification?: boolean;
      savedAccountMatches?: boolean;
    }[];
  }>;
  quietAssessment(snapshot: unknown): {
    quiescent: boolean;
    quietReasons: string[];
  };
  scheduleAudit(
    schedule: unknown,
    cursor: string | null,
    now: Date,
  ): {
    dueNow: boolean;
    dueWithin30Minutes: boolean;
    nextDueWithin30Minutes?: string | null;
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Isolated operational helper; no real worker functions are invoked.
const wake = require(
  path.resolve(__dirname, "../../../../../deploy/ezcater_wake_probe.cjs"),
) as {
  verifyWake(
    deps: unknown,
  ): Promise<{ schema: string; ok: boolean; acknowledged: boolean }>;
};

const accounts = ["mooyah", "rusty_taco", "dunn_brothers"];
function quiet() {
  return {
    schema: "ezcater-readonly-v1",
    ok: true,
    quiescent: true,
    quietDatabasePreflight: true,
    observedAt: "2026-11-03T00:00:00.000Z",
    flags: { portalEnabled: true, idleSchedulerEnabled: true },
    target: { hostname: "example.neon.tech", database: "neondb" },
    settings: [],
    financial: { payments: [{ count: 100 }] },
    runSummary: [] as { account_key: string; status: string; count: number }[],
    openRuns: [],
    recentRuns: [],
    notifications: [],
    databaseWorker: [
      { heartbeat_at: "2026-11-02T23:59:00.000Z", instance_id: "worker" },
    ],
    local: {
      worker: { available: true, online: true, state: "idle" },
      auth: accounts.map((accountKey) => ({
        accountKey,
        status: "connected",
        hasLoginJob: false,
        hasPendingVerification: false,
      })),
    },
  };
}

test("quiet gate retains paused verification work only when auth cannot auto-resume it", () => {
  const snapshot = quiet();
  snapshot.runSummary.push({
    account_key: "rusty_taco",
    status: "needs_verification",
    count: 1,
  });
  assert.equal(probe.quietAssessment(snapshot).quiescent, false);
  snapshot.local.auth[1].status = "reconnect_required";
  assert.equal(probe.quietAssessment(snapshot).quiescent, true);
  snapshot.local.auth[1].hasLoginJob = true;
  assert.equal(probe.quietAssessment(snapshot).quiescent, false);
  snapshot.local.auth[1].hasLoginJob = false;
  snapshot.local.auth[1].hasPendingVerification = true;
  assert.equal(probe.quietAssessment(snapshot).quiescent, false);
  snapshot.quietDatabasePreflight = false;
  assert.equal(probe.quietAssessment(snapshot).quiescent, false);
  assert.equal(
    probe.quietAssessment({ ...snapshot, local: undefined }).quiescent,
    false,
  );
});

test("preflight catches due weekly work, including spring DST gaps and initial cursors", () => {
  const schedule = {
    enabled: true,
    weekday: 0,
    timeLocal: "02:30",
    timezone: "America/New_York",
  };
  const due = probe.scheduleAudit(
    schedule,
    "2026-03-01",
    new Date("2026-03-08T06:45:00Z"),
  );
  assert.equal(due.dueWithin30Minutes, true);
  assert.equal(due.nextDueWithin30Minutes, "2026-03-08T07:00:00.000Z");
  assert.equal(
    probe.scheduleAudit(schedule, null, new Date("2026-03-08T07:01:00Z"))
      .dueNow,
    false,
  );
  assert.equal(
    probe.scheduleAudit(
      { ...schedule, enabled: false },
      "2026-02-01",
      new Date(),
    ).dueWithin30Minutes,
    false,
  );
});

test("local auth audit does not create keys and never returns credentials, cookies, or codes", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "ez-audit-"));
  const prior = process.env.EZCATER_PORTAL_STATE_DIR;
  process.env.EZCATER_PORTAL_STATE_DIR = root;
  t.after(async () => {
    if (prior === undefined) delete process.env.EZCATER_PORTAL_STATE_DIR;
    else process.env.EZCATER_PORTAL_STATE_DIR = prior;
    await rm(root, { recursive: true, force: true });
  });
  const before = await probe.localState();
  assert.equal(before.auth.length, 3);
  assert.deepEqual(
    await readdir(root),
    [],
    "read-only audit must not create missing state directories",
  );
  const directory = path.join(root, "accounts", "rusty_taco");
  await mkdir(directory, { recursive: true });
  const key = randomBytes(32),
    iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const secret = "DO_NOT_RETURN_PRIVATE_VALUES";
  const state = {
    accountKey: "rusty_taco",
    status: "verifying",
    cookies: [secret],
    password: secret,
    pendingVerification: { code: secret },
    loginJob: { phase: "browser", created: Date.now() },
  };
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(state)),
    cipher.final(),
  ]);
  await writeFile(path.join(directory, "encryption.key"), key);
  const encrypted = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  await writeFile(path.join(directory, "portal.enc"), encrypted);
  const result = await probe.localState();
  assert.equal(result.auth[1].hasLoginJob, true);
  assert.equal(result.auth[1].hasPendingVerification, true);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.deepEqual(
    await readFile(path.join(directory, "portal.enc")),
    encrypted,
  );
  assert.deepEqual((await readdir(directory)).sort(), [
    "encryption.key",
    "portal.enc",
  ]);
});

test("stdin execution fails closed without exposing a rejected database URL", async () => {
  const source = await readFile(probePath, "utf8");
  const secret = "DO_NOT_PRINT_PASSWORD";
  const child = execFile(process.execPath, ["-", "--local-state"], {
    cwd: path.resolve(__dirname, "../../../.."),
    env: {
      ...process.env,
      DATABASE_URL: `postgres://audit:${secret}@wrong.example/neondb`,
    },
  });
  let output = "";
  child.stdout!.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr!.on("data", (chunk) => {
    output += String(chunk);
  });
  const ended = new Promise<number | null>((resolve) =>
    child.on("exit", resolve),
  );
  child.stdin!.end(source);
  assert.equal(await ended, 1);
  assert.equal(output.includes(secret), false);
  assert.equal(output.includes("wrong.example"), false);
  assert.equal(JSON.parse(output).code, "UNEXPECTED_DATABASE_TARGET");
});

test("expired verification without a login job is quiet, while an active job remains blocked", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "ez-expired-audit-"));
  const prior = process.env.EZCATER_PORTAL_STATE_DIR;
  process.env.EZCATER_PORTAL_STATE_DIR = root;
  t.after(async () => {
    if (prior === undefined) delete process.env.EZCATER_PORTAL_STATE_DIR;
    else process.env.EZCATER_PORTAL_STATE_DIR = prior;
    await rm(root, { recursive: true, force: true });
  });
  const directory = path.join(root, "accounts", "rusty_taco");
  await mkdir(directory, { recursive: true });
  const key = randomBytes(32);
  await writeFile(path.join(directory, "encryption.key"), key);
  const state = {
    accountKey: "rusty_taco",
    status: "verification_required",
    challenge: { created: Date.now() / 1000 - 601 },
    loginJob: undefined as { phase: string; created: number } | undefined,
  };
  const writeState = async () => {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    const payload = Buffer.concat([
      cipher.update(JSON.stringify(state)),
      cipher.final(),
    ]);
    await writeFile(
      path.join(directory, "portal.enc"),
      Buffer.concat([iv, cipher.getAuthTag(), payload]),
    );
  };
  await writeState();
  const snapshot = quiet();
  snapshot.runSummary.push({
    account_key: "rusty_taco",
    status: "needs_verification",
    count: 1,
  });
  const expired = await probe.localState();
  assert.equal(expired.auth[1].status, "reconnect_required");
  assert.equal(
    probe.quietAssessment({ ...snapshot, local: expired }).quiescent,
    true,
  );
  state.loginJob = { phase: "http", created: Date.now() - 20 * 60_000 };
  await writeState();
  const active = await probe.localState();
  assert.equal(active.auth[1].status, "reconnect_required");
  assert.equal(
    probe.quietAssessment({ ...snapshot, local: active }).quiescent,
    false,
  );
});

function wakeHarness() {
  const before = quiet(),
    after = structuredClone(before);
  after.databaseWorker[0].heartbeat_at = "2026-11-03T00:00:01.000Z";
  let time = Date.parse(before.observedAt),
    audits = 0;
  const state = {
    published: 0,
    released: 0,
    pending: [] as { id: string; accountKey: string }[],
    consume: true,
  };
  return {
    before,
    after,
    state,
    deps: {
      audit: async () => (audits++ === 0 ? before : after),
      listWakes: async () => [...state.pending],
      beginWake: async (accountKey: string) => {
        state.published++;
        state.pending.push({ id: "our-marker", accountKey });
        return async () => {
          state.released++;
          if (state.consume) state.pending = [];
        };
      },
      status: async () => ({ online: true, state: "idle" }),
      now: () => time,
      pause: async (ms: number) => {
        time += ms;
      },
    },
  };
}

test("noop wake rechecks quiet state, proves acknowledgement and checks unchanged financial data", async () => {
  const h = wakeHarness();
  const result = await wake.verifyWake(h.deps);
  assert.equal(result.schema, "ezcater-wake-v1");
  assert.equal(result.ok, true);
  assert.equal(result.acknowledged, true);
  assert.equal(h.state.published, 1);
  assert.equal(h.state.released, 1);
});

test("noop wake refuses unquiet, disabled, stale, or already queued work before publishing", async () => {
  for (const condition of [
    "unquiet",
    "disabled",
    "stale",
    "pending",
  ] as const) {
    const h = wakeHarness();
    if (condition === "unquiet") h.before.quiescent = false;
    if (condition === "disabled") h.before.flags.idleSchedulerEnabled = false;
    if (condition === "stale") h.before.observedAt = "2026-01-01T00:00:00Z";
    if (condition === "pending")
      h.state.pending.push({ id: "existing", accountKey: "mooyah" });
    await assert.rejects(wake.verifyWake(h.deps));
    assert.equal(h.state.published, 0, condition);
  }
});

test("noop wake rejects invariant changes or a heartbeat that did not advance", async () => {
  for (const condition of ["financial", "heartbeat", "worker"] as const) {
    const h = wakeHarness();
    if (condition === "financial") h.after.financial.payments[0].count++;
    if (condition === "heartbeat")
      h.after.databaseWorker[0].heartbeat_at =
        h.before.databaseWorker[0].heartbeat_at;
    if (condition === "worker")
      h.after.databaseWorker[0].instance_id = "replacement-worker";
    await assert.rejects(wake.verifyWake(h.deps));
    assert.equal(h.state.released, 1);
  }
});

test("noop wake times out without inserting jobs or leaking its publication barrier", async () => {
  const h = wakeHarness();
  h.state.consume = false;
  await assert.rejects(wake.verifyWake(h.deps), /WAKE_ACK_TIMEOUT/);
  assert.equal(h.state.published, 1);
  assert.equal(h.state.released, 1);
});
