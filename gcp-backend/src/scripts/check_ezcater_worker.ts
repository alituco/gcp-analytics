import { loadEnvironment } from "../config/loadEnvironment";
import {
  idleWorkerEnabled,
  readWorkerStatus,
} from "../services/ezcaterPortal/jobs/workerControl.service";

async function readLegacyHealth(): Promise<boolean> {
  const { pool } = await import("../config/db");
  try {
    const result = await pool.query(
      "SELECT heartbeat_at>now()-interval '180 seconds' AS online FROM public.ezcater_portal_worker WHERE id=true",
    );
    return result.rows[0]?.online === true;
  } finally {
    await pool.end();
  }
}

export async function checkWorkerHealth(
  checks = {
    idleEnabled: idleWorkerEnabled,
    localStatus: async () => (await readWorkerStatus()).online,
    legacyStatus: readLegacyHealth,
  },
): Promise<boolean> {
  return checks.idleEnabled() ? checks.localStatus() : checks.legacyStatus();
}

if (require.main === module) {
  loadEnvironment();
  void checkWorkerHealth()
    .then((online) => {
      if (!online) process.exitCode = 1;
    })
    .catch(() => {
      process.exitCode = 1;
    });
}
