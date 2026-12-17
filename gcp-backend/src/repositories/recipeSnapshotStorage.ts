import type { PoolClient } from "pg";
import { calculateFlagQueue, validFlagQueue } from "./recipeFlagQueue";
import { pool } from "../config/db";
import { catalogCostHistories } from "./recipeCatalogCostHistory.repo";
import { isRecipeHistoryChart, recipeHistoryChart } from "./recipeHistoryChart";

export const brand = "mooyah";
// Bump the appropriate version when calculation or payload semantics change.
export const catalogVersion = "catalog-v1";
export const historyVersion = "history-v1";
export const flagsVersion = "flags-v1";
export type WorkerVersion = typeof flagsVersion | typeof historyVersion;
const refreshLocks = {
  [catalogVersion]: "recipe_catalog:mooyah:price_refresh",
  [historyVersion]: "recipe_catalog:mooyah:history_refresh",
  [flagsVersion]: "recipe_catalog:mooyah:flags_refresh",
};
export const allStores = "*";
const today = "(clock_timestamp() AT TIME ZONE 'America/Chicago')::date";
type State = { revision: string; date: string; ready: boolean };
type Snapshot = { scope: string; payload: unknown };

// A catalog generation includes the all-stores row. Histories use that reserved
// scope for the completed recipe count, committed with the individual charts.
const ready = `EXISTS (
 SELECT FROM recipe_catalog.price_snapshots s WHERE s.brand_key=r.brand_key
 AND s.revision=r.revision AND s.business_date=${today} AND s.algorithm=$2 AND s.scope=$3
)`;

export async function snapshotRefreshNeeded(version: WorkerVersion) {
  const { rows } = await pool.query(
    `SELECT FROM recipe_catalog.price_revision r WHERE brand_key=$1 AND NOT ${ready}`,
    [brand, version, allStores],
  );
  return rows.length > 0;
}

export async function readSnapshot<T>(
  version: string,
  scope: string,
  date: string,
) {
  // Never return a snapshot from before the last committed pricing change.
  const { rows } = await pool.query<{ payload: T }>(
    `SELECT s.payload FROM recipe_catalog.price_snapshots s
     JOIN recipe_catalog.price_revision r USING(brand_key,revision)
     WHERE s.brand_key=$1 AND s.business_date=$2 AND s.algorithm=$3 AND s.scope=$4`,
    [brand, date, version, scope],
  );
  return rows[0]?.payload;
}

export async function publishSnapshots(
  version: keyof typeof refreshLocks,
  prepare: (client: PoolClient, date: string) => AsyncIterable<Snapshot>,
) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await client.query("SET LOCAL statement_timeout='45s'");
    const {
      rows: [state],
    } = await client.query<State>(
      `SELECT revision::text AS revision, ${today}::text AS date, ${ready} AS ready
       FROM recipe_catalog.price_revision r WHERE brand_key=$1 AND pg_try_advisory_xact_lock(hashtext($4))`,
      [brand, version, allStores, refreshLocks[version]],
    );
    if (!state || state.ready) {
      await client.query("COMMIT");
      return !!state;
    }

    const started = Date.now();
    let count = 0;
    const batch: string[] = [];
    let bytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      await client.query(
        `INSERT INTO recipe_catalog.price_snapshots(brand_key,business_date,revision,algorithm,scope,payload)
        SELECT $1,$2,$3,$4,x.scope,x.payload FROM jsonb_to_recordset($5::jsonb) AS x(scope text,payload jsonb)`,
        [
          brand,
          state.date,
          state.revision,
          version,
          "[" + batch.join(",") + "]",
        ],
      );
      batch.length = 0;
      bytes = 0;
    };
    for await (const row of prepare(client, state.date)) {
      const json = JSON.stringify(row);
      batch.push(json);
      count++;
      bytes += Buffer.byteLength(json);
      if (bytes >= 2 * 1024 * 1024) await flush();
    }
    if (!count) {
      await client.query("ROLLBACK");
      return false;
    }
    if (version === historyVersion)
      batch.push(JSON.stringify({ scope: allStores, payload: { count } }));
    await flush();
    await client.query(
      `DELETE FROM recipe_catalog.price_snapshots WHERE brand_key=$1 AND algorithm=$4
       AND (business_date<$2 OR revision<$3)`,
      [brand, state.date, state.revision, version],
    );
    // A concurrent pricing commit raises 40001 at this lock. The whole batch
    // rolls back, including the ready marker, without blocking invoice writes.
    const final = await client.query(
      `SELECT FROM recipe_catalog.price_revision WHERE brand_key=$1 AND revision=$2
       AND ${today}=$3::date FOR SHARE`,
      [brand, state.revision, state.date],
    );
    if (!final.rowCount) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query("COMMIT");
    console.info("[recipe-prices] refreshed", {
      version,
      revision: state.revision,
      date: state.date,
      count,
      ms: Date.now() - started,
    });
    return true;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export function buildRecipeHistories() {
  return publishSnapshots(historyVersion, async function* (client, date) {
    for await (const { recipeId, history } of catalogCostHistories(
      brand,
      date,
      client,
    )) {
      const payload = recipeHistoryChart(history);
      if (!isRecipeHistoryChart(payload) || payload.definitionDate !== date)
        throw new Error("Incomplete recipe history");
      yield { scope: recipeId, payload };
    }
  });
}

export function buildRecipeFlags() {
  return publishSnapshots(flagsVersion, async function* (client, date) {
    const payload = await calculateFlagQueue(brand, date, client);
    if (!validFlagQueue(payload, date))
      throw new Error("Invalid recipe flag queue");
    // A queue with zero outstanding questions is a valid complete snapshot.
    yield { scope: allStores, payload };
  });
}
