/* Optional operational proof. The runner injects the trusted read-only probe
 * exports as globalThis.__ezcaterReadonlyProbe before feeding this file to node.
 * No job, login, notification, or financial action handler is called.
 */
const wakePath = require("node:path");
const wakeRequire = require("node:module").createRequire(
  wakePath.join(process.cwd(), "package.json"),
);

function requireQuiet(snapshot) {
  if (
    snapshot?.schema !== "ezcater-readonly-v1" ||
    snapshot.ok !== true ||
    snapshot.quiescent !== true ||
    snapshot.flags?.portalEnabled !== true ||
    snapshot.flags?.idleSchedulerEnabled !== true ||
    snapshot.local?.worker?.available !== true ||
    snapshot.local.worker.online !== true ||
    snapshot.local.worker.state !== "idle"
  )
    throw new Error("QUIET_IDLE_WORKER_REQUIRED");
}
function unchanged(before, after, keys) {
  return keys.every(
    (key) => JSON.stringify(before[key]) === JSON.stringify(after[key]),
  );
}

async function verifyWake(deps) {
  const before = await deps.audit();
  requireQuiet(before);
  if (
    !Number.isFinite(Date.parse(before.observedAt)) ||
    deps.now() - Date.parse(before.observedAt) > 30_000
  )
    throw new Error("STALE_PREFLIGHT");
  if ((await deps.listWakes()).length) throw new Error("PENDING_WAKE_REQUESTS");
  const release = await deps.beginWake("rusty_taco");
  let requests;
  try {
    requests = await deps.listWakes();
    if (requests.length !== 1 || requests[0].accountKey !== "rusty_taco")
      throw new Error("CONCURRENT_WAKE_REQUESTS");
  } finally {
    await release();
  }
  const id = requests[0].id;
  const deadline = deps.now() + 60_000;
  let acknowledged = false;
  while (deps.now() <= deadline) {
    const pending = await deps.listWakes();
    const status = await deps.status();
    if (
      !pending.some((request) => request.id === id) &&
      status.online &&
      status.state === "idle"
    ) {
      acknowledged = true;
      break;
    }
    await deps.pause(250);
  }
  if (!acknowledged) throw new Error("WAKE_ACK_TIMEOUT");
  const after = await deps.audit();
  requireQuiet(after);
  if (
    !unchanged(before, after, [
      "target",
      "settings",
      "financial",
      "runSummary",
      "openRuns",
      "recentRuns",
      "notifications",
    ])
  )
    throw new Error("AUDIT_INVARIANTS_CHANGED");
  const oldHeartbeat = before.databaseWorker?.[0];
  const newHeartbeat = after.databaseWorker?.[0];
  if (
    !oldHeartbeat ||
    !newHeartbeat ||
    oldHeartbeat.instance_id !== newHeartbeat.instance_id ||
    !(
      Date.parse(newHeartbeat.heartbeat_at) >
      Date.parse(oldHeartbeat.heartbeat_at)
    )
  )
    throw new Error("WORKER_HEARTBEAT_NOT_ADVANCED");
  return {
    schema: "ezcater-wake-v1",
    ok: true,
    probe: "noop-wake",
    acknowledged: true,
    preflightAt: before.observedAt,
    verifiedAt: after.observedAt,
    beforeHeartbeat: oldHeartbeat.heartbeat_at,
    afterHeartbeat: newHeartbeat.heartbeat_at,
    worker: after.local.worker,
    financialUnchanged: true,
    runsUnchanged: true,
    notificationsUnchanged: true,
    settingsUnchanged: true,
  };
}

async function wakeMain() {
  const audit = globalThis.__ezcaterReadonlyProbe;
  if (!audit || typeof audit.collectSnapshot !== "function")
    throw new Error("READONLY_PROBE_REQUIRED");
  // These modules are loaded only after the explicit operational entry point.
  const control = wakeRequire(
    wakePath.join(
      process.cwd(),
      "dist/services/ezcaterPortal/jobs/workerControl.service.js",
    ),
  );
  const operations = wakeRequire(
    wakePath.join(
      process.cwd(),
      "dist/services/ezcaterPortal/jobs/workerWake.service.js",
    ),
  );
  const { pool } = wakeRequire(
    wakePath.join(process.cwd(), "dist/config/db.js"),
  );
  pool.on("error", () => {});
  try {
    const result = await verifyWake({
      audit: () => audit.collectSnapshot({ includeLocal: true }),
      listWakes: control.listWakeRequests,
      beginWake: operations.beginWorkerWake,
      status: control.readWorkerStatus,
      now: Date.now,
      pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}

module.exports = { verifyWake };
if (require.main === module || module.id === "[stdin]")
  wakeMain().catch((error) => {
    console.error(
      JSON.stringify({
        schema: "ezcater-wake-v1",
        ok: false,
        code: /^[A-Z_]{3,60}$/.test(String(error.message))
          ? error.message
          : "WAKE_PROBE_FAILED",
      }),
    );
    process.exitCode = 1;
  });
