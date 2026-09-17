import { pool } from "../../../config/db";
import { listPortalAccounts } from "../config/accounts";
import {
  createNotification,
  deliverNotifications,
} from "./notifications.service";
import { portalEnabled, validateRuntimeConfiguration } from "../config/runtime";
import { diagnostic } from "../diagnostics";

// Runs in the API, not the scraper. A stopped scraper cannot report its own death.
export async function checkPortalWorker() {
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
    const heartbeat = await client.query(
      "SELECT heartbeat_at>now()-interval '180 seconds' AS online FROM public.ezcater_portal_worker WHERE id=true",
    );
    const online = heartbeat.rows[0]?.online === true;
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
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (pending || Date.now() - startedAt < 180_000) return;
    pending = true;
    void checkPortalWorker()
      .catch(() => diagnostic({ stage: "worker_monitor" }, "DATABASE_FAILED"))
      .finally(() => {
        pending = false;
      });
  }, 60000);
  timer.unref();
}
