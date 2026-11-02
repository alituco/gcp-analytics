import { pool } from "../../../config/db";
import type { PoolClient } from "pg";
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
const WAKE_FAILED =
  "Please wait: the ezCater worker could not be notified. Retry the action.";

// A checked-out pg client has no pool error listener. Keep one until its socket
// ends, including the asynchronous destruction after release(true).
function connectionLoss(client: PoolClient) {
  let lost = false;
  const onError = () => {
    lost = true;
  };
  client.on("error", onError);
  client.once("end", () => client.removeListener("error", onError));
  return () => lost;
}

export async function beginWorkerWake(
  accountKey: string,
): Promise<() => Promise<void>> {
  if (!idleWorkerEnabled()) return async () => {};
  const client = await pool.connect();
  const lost = connectionLoss(client);
  let released = false;
  let rollbackFailed = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      await client.query("ROLLBACK");
    } catch {
      rollbackFailed = true;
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
    if (lost()) throw new Error("Publication barrier was lost.");
    let completion: Promise<void> | undefined;
    return () => {
      completion ??= (async () => {
        await release();
        if (lost() || rollbackFailed) {
          // The first marker may already have been consumed after an early
          // disconnect. This fresh UUID is published only AFTER the API action
          // has settled, so it cannot be erased by that earlier acknowledgement.
          try {
            await writeWakeRequest(accountKey);
          } catch {
            throw new Error(
              "Please wait: the saved ezCater action could not wake the worker. Work remains queued for reconciliation.",
            );
          }
        }
      })();
      return completion;
    };
  } catch {
    await release().catch(() => {});
    throw new Error(WAKE_FAILED);
  }
}

export async function waitForWakeMutations(
  requests: readonly WakeRequest[],
): Promise<void> {
  for (const accountKey of new Set(
    requests.map((request) => request.accountKey),
  )) {
    const client = await pool.connect();
    const lost = connectionLoss(client);
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1,hashtext($2))", [
        WAKE_LOCK,
        accountKey,
      ]);
      await client.query("ROLLBACK");
      if (lost()) throw new Error("Publication barrier was lost.");
    } catch {
      throw new Error(
        "The ezCater wake barrier was interrupted. Queued work will be retried.",
      );
    } finally {
      client.release(true);
    }
  }
}

// If the API process itself crashes after losing the barrier, its finalizer
// cannot republish. Durable database jobs remain intact; the six-hour safety
// reconciliation covers that combined failure instead of promising immediate wake.
