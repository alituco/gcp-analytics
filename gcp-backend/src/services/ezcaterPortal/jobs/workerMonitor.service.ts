import { pool } from "../../../config/db";
import { listPortalAccounts } from "../config/accounts";
import {
  createNotification,
  deliverNotifications,
} from "./notifications.service";
import { portalEnabled, validateRuntimeConfiguration } from "../config/runtime";
import { diagnostic } from "../diagnostics";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { legacyStorageRoot } from "../config/accounts";
import { idleWorkerEnabled, readWorkerStatus } from "./workerControl.service";

// Persist only an unresolved local incident, so an API restart cannot forget to
// resolve a previously reported outage. Normal healthy checks touch no database.
function offlineMarker() {
  return path.join(legacyStorageRoot(), "worker-control", "monitor-offline");
}
async function hasOfflineMarker() {
  try {
    await readFile(offlineMarker());
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
async function markRecoveryNeeded() {
  await mkdir(path.dirname(offlineMarker()), { recursive: true, mode: 0o700 });
  await writeFile(offlineMarker(), "reconcile\n", {
    mode: 0o600,
    flag: "wx",
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
}

// Runs in the API, not the scraper. A stopped scraper cannot report its own death.
export async function checkPortalWorker() {
  const localHealth = idleWorkerEnabled();
  let localOnline: boolean | null = null;
  if (localHealth) {
    localOnline = (await readWorkerStatus()).online;
    if (localOnline && !(await hasOfflineMarker())) return;
    if (!localOnline) {
      await markRecoveryNeeded();
    }
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await client.query(
      "SELECT pg_try_advisory_xact_lock(72261004) AS acquired",
    );
    if (!locked.rows[0].acquired) {
      await client.query("ROLLBACK");
      return;
    }
    const online = localHealth
      ? localOnline === true
      : (
          await client.query(
            "SELECT heartbeat_at>now()-interval '180 seconds' AS online FROM public.ezcater_portal_worker WHERE id=true",
          )
        ).rows[0]?.online === true;
    for (const account of listPortalAccounts()) {
      if (online) {
        await client.query(
          "UPDATE public.ezcater_portal_alerts SET resolved_at=now() WHERE account_key=$1 AND kind='worker_offline' AND resolved_at IS NULL",
          [account.key],
        );
      } else {
        await createNotification(
          account.key,
          "worker_offline",
          "The ezCater worker is offline. Scheduled scrapes and login processing are paused. Check the worker service.",
          null,
          "worker:offline",
        );
        await deliverNotifications(account.key, true);
      }
    }
    await client.query("COMMIT");
    if (localHealth && online) {
      await unlink(offlineMarker()).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
export function startPortalWorkerMonitor() {
  if (!portalEnabled()) return;
  validateRuntimeConfiguration();
  let pending = false;
  let reconcileStartup = idleWorkerEnabled();
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (pending || Date.now() - startedAt < 180_000) return;
    pending = true;
    void (async () => {
      if (reconcileStartup) {
        // Legacy offline incidents have no local marker. Reconcile once after
        // startup grace; retain the marker through lock contention or DB errors.
        await markRecoveryNeeded();
        reconcileStartup = false;
      }
      await checkPortalWorker();
    })()
      .catch(() => diagnostic({ stage: "worker_monitor" }, "DATABASE_FAILED"))
      .finally(() => {
        pending = false;
      });
  }, 60000);
  timer.unref();
}
