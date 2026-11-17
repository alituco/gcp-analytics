import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";

const exec = promisify(execFile);
const script = path.resolve(
  __dirname,
  "../../../../../deploy/deploy_ezcater.sh",
);
type Call = { args: string[]; idle: string };

async function harness(t: TestContext, value: string | null) {
  const root = await mkdtemp("/tmp/ec-deploy-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await mkdir(path.join(root, "ezcater-config"));
  await writeFile(
    path.join(root, "ezcater-config", "credentials.env"),
    "test-fixture-only\n",
  );
  const configure = (next: string | null, portal = true) =>
    writeFile(
      path.join(root, "backend.env"),
      [
        `EZCATER_PORTAL_ENABLED=${portal}`,
        "UNRELATED_SECRET=fixture-private-value",
        `UNRELATED_COMMAND=$(touch ${path.join(root, "must-not-execute")})`,
        ...(next === null
          ? []
          : [`EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=${next}`]),
      ].join("\n") + "\n",
    );
  await configure(value);
  await writeFile(
    path.join(bin, "sudo"),
    '#!/bin/sh\nif [ "$1" = "-n" ]; then shift; fi\nexec "$@"\n',
  );
  await writeFile(
    path.join(bin, "docker"),
    `#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
root = Path(os.environ["GCP_ANALYTICS_DEPLOY_ROOT"])
flag = os.environ.get("EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED", "unset")
with (root / "calls.jsonl").open("a") as handle:
    handle.write(json.dumps({"args": args, "idle": flag}) + "\\n")
if args[0] == "compose":
    if "config" in args:
        print(json.dumps({"services": {"backend": {"image": "fixture/image:prod", "environment": {"SECRET": "fixture-private-value"}}}}))
    elif "run" in args:
        if os.environ.get("FAKE_BACKEND_STARTUP_FAILURE") == "true":
            print("fixture-private-value", file=sys.stderr)
            sys.exit(1)
    elif "up" in args:
        (root / "up").touch()
    elif "ps" in args:
        service = args[-1]
        if not (service == "ezcater-worker" and os.environ.get("FAKE_MISSING_WORKER") == "true"):
            print(("a" if service == "backend" else "b") * 64)
    sys.exit(0)
if args[0] == "inspect":
    service = "backend" if args[-1].startswith("a") else "worker"
    if "Config.Env" in args[2]:
        previous = os.environ.get("FAKE_PREVIOUS_MODE", "false")
        actual = os.environ.get("FAKE_" + service.upper() + "_FLAG", flag) if (root / "up").exists() else previous
        if 'println "true"' in args[2]:
            if actual == "true": print("true")
        elif actual in ("true", "false"):
            print("EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=" + actual)
    else:
        state = os.environ.get("FAKE_WORKER_STATE", "running") if service == "worker" else "running"
        health = os.environ.get("FAKE_WORKER_HEALTH", "healthy") if service == "worker" else "missing"
        print(state + " " + health)
    sys.exit(0)
if args[0] == "exec":
    sys.exit(1 if os.environ.get("FAKE_API_OFFLINE") == "true" else 0)
sys.exit(2)
`,
  );
  await chmod(path.join(bin, "docker"), 0o755);
  await chmod(path.join(bin, "sudo"), 0o755);
  const run = async (extra: NodeJS.ProcessEnv = {}) => {
    let code = 0;
    let stdout = "";
    let stderr = "";
    try {
      const result = await exec("bash", [script], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GCP_ANALYTICS_DEPLOY_ROOT: root,
          GCP_EZCATER_HEALTH_TIMEOUT_SECONDS: "5",
          ...extra,
        },
        timeout: 10_000,
      });
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (error) {
      const failed = error as {
        code?: number;
        stdout?: string;
        stderr?: string;
      };
      code = typeof failed.code === "number" ? failed.code : -1;
      stdout = failed.stdout || "";
      stderr = failed.stderr || "";
    }
    assert.doesNotMatch(stdout + stderr, /fixture-private-value/);
    await assert.rejects(access(path.join(root, "must-not-execute")));
    const calls: Call[] = (
      await readFile(path.join(root, "calls.jsonl"), "utf8").catch(() => "")
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return { code, stdout, stderr, calls };
  };
  return { run, configure };
}

test("persisted idle flag overrides the shell and survives a later unattended deployment", async (t) => {
  const { run } = await harness(t, '"true" # persisted setting');
  const first = await run({ EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED: "false" });
  assert.equal(first.code, 0, first.stderr);
  assert.ok(first.calls.every((call) => call.idle === "true"));
  const stop = first.calls.findIndex(
    (call) => call.args.includes("stop") && call.args.includes("backend"),
  );
  const up = first.calls.findIndex((call) => call.args.includes("up"));
  assert.ok(
    stop >= 0 && stop < up,
    "mode change must stop old API and worker before starting either replacement",
  );
  const second = await run({ EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED: "false" });
  assert.equal(second.code, 0, second.stderr);
  assert.ok(second.calls.every((call) => call.idle === "true"));
});

test("missing persisted flag defaults false despite an inherited true", async (t) => {
  const { run } = await harness(t, null);
  const result = await run({ EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED: "true" });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.calls.every((call) => call.idle === "false"));
});

test("the pulled backend must pass startup with its service environment before any running service is stopped or replaced", async (t) => {
  for (const portal of [true, false]) {
    const { run, configure } = await harness(t, "true");
    await configure("true", portal);
    const failed = await run({ FAKE_BACKEND_STARTUP_FAILURE: "true" });
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /Backend startup preflight failed/);
    const pull = failed.calls.findIndex((call) => call.args.includes("pull"));
    const preflight = failed.calls.findIndex((call) =>
      call.args.includes("run"),
    );
    assert.ok(pull >= 0 && pull < preflight);
    assert.deepEqual(failed.calls[preflight].args.slice(-9), [
      "run",
      "--rm",
      "--no-deps",
      "-T",
      "--entrypoint",
      "node",
      "backend",
      "-e",
      'require("./dist/app").createApp()',
    ]);
    assert.ok(
      !failed.calls.some(
        (call) => call.args.includes("stop") || call.args.includes("up"),
      ),
    );
  }
});

test("rollback persists false and verifies both running services in legacy mode", async (t) => {
  const { run } = await harness(t, "false");
  const result = await run({
    EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED: "true",
    FAKE_PREVIOUS_MODE: "true",
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.calls.every((call) => call.idle === "false"));
  assert.ok(
    result.calls.some(
      (call) =>
        call.args.includes("stop") &&
        call.args.includes("backend") &&
        call.args.includes("ezcater-worker"),
    ),
  );
  const inspections = result.calls.filter(
    (call) => call.args[0] === "inspect" && call.args[2].includes("println ."),
  );
  assert.equal(inspections.length, 2);
});

test("invalid or duplicate idle flags stop before any Docker mutation", async (t) => {
  const { run, configure } = await harness(t, "false");
  for (const value of [
    "",
    "TRUE",
    "1",
    "maybe",
    "true false",
    '"unterminated',
    "true\nEZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=false",
  ]) {
    await configure(value);
    const result = await run();
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /must be|must appear/);
    assert.equal(result.calls.length, 0);
  }
});

test("a running API or worker flag mismatch fails the deployment", async (t) => {
  for (const service of ["BACKEND", "WORKER"]) {
    const { run } = await harness(t, "true");
    const result = await run({ [`FAKE_${service}_FLAG`]: "false" });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /flag does not match backend.env/);
  }
});

test("missing, stopped, or unhealthy worker fails readiness", async (t) => {
  for (const extra of [
    { FAKE_MISSING_WORKER: "true" },
    { FAKE_WORKER_STATE: "exited" },
    { FAKE_WORKER_HEALTH: "unhealthy" },
  ]) {
    const { run } = await harness(t, "true");
    const result = await run(extra);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /running|unhealthy/);
  }
});

test("worker startup and API readiness waits are bounded", async (t) => {
  for (const extra of [
    { FAKE_WORKER_HEALTH: "starting" },
    { FAKE_API_OFFLINE: "true" },
  ]) {
    const { run } = await harness(t, "true");
    const started = Date.now();
    const result = await run({
      ...extra,
      GCP_EZCATER_HEALTH_TIMEOUT_SECONDS: "1",
    });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /timed out|bounded/);
    assert.ok(Date.now() - started < 5_000);
  }
});

test("readiness probe honors PORT and uses the backend application's default", async (t) => {
  const { run } = await harness(t, "false");
  const result = await run();
  assert.equal(result.code, 0, result.stderr);
  const source = await readFile(
    path.resolve(__dirname, "../../../config/env.ts"),
    "utf8",
  );
  const defaultPort = source.match(
    /PORT:\s*parseInt\(process\.env\.PORT\s*\?\?\s*"(\d+)"/,
  )?.[1];
  assert.ok(defaultPort);
  const probe = result.calls
    .find((call) => call.args[0] === "exec")
    ?.args.at(-1);
  assert.ok(probe?.includes(`process.env.PORT||"${defaultPort}"`));
  assert.ok(probe?.includes("/api/health"));
});

test("disabled portal stops its worker without requiring worker health", async (t) => {
  const { run, configure } = await harness(t, "false");
  await configure("false", false);
  const result = await run({ FAKE_MISSING_WORKER: "true" });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    result.calls.some(
      (call) =>
        call.args.includes("stop") && call.args.includes("ezcater-worker"),
    ),
  );
  assert.ok(
    !result.calls.some(
      (call) =>
        call.args.includes("ps") && call.args.at(-1) === "ezcater-worker",
    ),
  );
});
