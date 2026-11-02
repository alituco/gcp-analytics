import { pool } from "../../../config/db";
import {
  idleWorkerEnabled,
  writeWakeRequest,
  type WakeRequest,
} from "./workerControl.service";

// This short transaction is a publication barrier, not the job transaction.
// The marker is durable BEFORE the action starts. Consumers cannot acknowledge
// it until the API has finished saving database and/or encrypted login state.
// A producer crash releases the lock and leaves the marker for reconciliation.
const WAKE_LOCK = 72261005;

export async function beginWorkerWake(
  accountKey: string,
): Promise<() => Promise<void>> {
  if (!idleWorkerEnabled()) return async () => {};
  const client = await pool.connect();
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      await client.query("ROLLBACK");
    } finally {
      // Destroy the barrier connection even if ROLLBACK fails. Never return a
      // possibly open transaction to the application's pool.
      client.release(true);
    }
  };
  try {
    await client.query("BEGIN");
    const locked = await client.query(
      "SELECT pg_try_advisory_xact_lock($1,hashtext($2)) AS acquired",
      [WAKE_LOCK, accountKey],
    );
    if (!locked.rows[0]?.acquired)
      throw new Error("Another action is updating this account.");
    await writeWakeRequest(accountKey);
    return release;
  } catch {
    await release().catch(() => {});
    throw new Error(
      "Please wait: the ezCater worker could not be notified. Retry the action.",
    );
  }
}

export async function waitForWakeMutations(
  requests: readonly WakeRequest[],
): Promise<void> {
  for (const accountKey of new Set(
    requests.map((request) => request.accountKey),
  )) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1,hashtext($2))", [
        WAKE_LOCK,
        accountKey,
      ]);
      await client.query("ROLLBACK");
    } finally {
      client.release(true);
    }
  }
}
