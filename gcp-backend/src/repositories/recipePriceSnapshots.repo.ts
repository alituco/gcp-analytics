import { setImmediate as yieldToRequests } from "node:timers/promises";
import { pool } from "../config/db";
import { centralToday } from "../services/dunn/itemSales/validation";
import {
  getCatalogLatestRecipeCosts,
  loadViewerContext,
  summarizeCatalogPrices,
} from "./recipeCatalogCostHistory.repo";

const brand = "mooyah";
// Bump when the calculation changes even if invoice inputs are unchanged.
const algorithm = "catalog-v1";
const allStores = "*";
const today = "(clock_timestamp() AT TIME ZONE 'America/Chicago')::date";
type Prices = Awaited<ReturnType<typeof getCatalogLatestRecipeCosts>>;
type Entry<M> = M extends Map<infer K, infer V> ? [K, V] : never;
type Saved = Omit<Prices, "costs" | "componentCounts"> & {
  costs: Entry<Prices["costs"]>[];
  componentCounts: Entry<Prices["componentCounts"]>[];
};

function serialize(prices: Prices): Saved {
  return {
    ...prices,
    costs: [...prices.costs],
    componentCounts: [...prices.componentCounts],
  };
}

function restore(value: Saved, scope: string): Prices {
  if (
    (value.selectedLocationId ?? allStores) !== scope ||
    !value.costs.length ||
    value.costs.length !== value.componentCounts.length ||
    !Array.isArray(value.costLocations)
  )
    throw new Error("Invalid recipe snapshot");
  return {
    ...value,
    costs: new Map(value.costs),
    componentCounts: new Map(value.componentCounts),
  };
}

let enabled = false;
let building: Promise<boolean> | undefined;
let scheduled: NodeJS.Timeout | undefined;
let lastLog = 0;
function warn(error: unknown) {
  if (Date.now() - lastLog < 60000) return;
  lastLog = Date.now();
  console.warn(
    "[recipe-prices] using live prices",
    (error as { code?: string })?.code ?? "refresh failed",
  );
}

export async function currentPricingRevision(brandKey: string) {
  if (brandKey !== brand) return null;
  try {
    const { rows } = await pool.query<{ revision: string }>(
      `SELECT revision::text AS revision FROM recipe_catalog.price_revision WHERE brand_key=$1`,
      [brand],
    );
    return rows[0]
      ? [algorithm, centralToday(), rows[0].revision].join("/")
      : null;
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;
    return null;
  }
}

async function cached(scope: string, date: string) {
  // Join the revision and the payload in the same database snapshot. Stale
  // generations are never visible, even between a write and a rebuild.
  const { rows } = await pool.query<{ payload: Saved }>(
    `SELECT s.payload FROM recipe_catalog.price_snapshots s
     JOIN recipe_catalog.price_revision r USING(brand_key,revision)
     WHERE s.brand_key=$1 AND s.business_date=$2 AND s.algorithm=$3 AND s.scope=$4`,
    [brand, date, algorithm, scope],
  );
  return rows[0] ? restore(rows[0].payload, scope) : null;
}

async function build() {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await client.query("SET LOCAL statement_timeout='45s'");
    const {
      rows: [state],
    } = await client.query<{ revision: string; date: string; ready: boolean }>(
      `SELECT revision::text AS revision, ${today}::text AS date, EXISTS(
       SELECT FROM recipe_catalog.price_snapshots s WHERE s.brand_key=r.brand_key
         AND s.revision=r.revision AND s.business_date=${today} AND s.algorithm=$2 AND s.scope=$3
       ) AS ready FROM recipe_catalog.price_revision r
       WHERE brand_key=$1 AND pg_try_advisory_xact_lock(hashtext('recipe_catalog:mooyah:price_refresh'))`,
      [brand, algorithm, allStores],
    );
    if (!state || state.ready) {
      await client.query("COMMIT");
      return !!state;
    }
    const started = Date.now();
    const viewer = await loadViewerContext(
      brand,
      undefined,
      undefined,
      undefined,
      { kind: "current", date: state.date },
      client,
    );
    if (
      !viewer.context?.priceSource ||
      !viewer.roster ||
      !viewer.context.rows.length
    ) {
      await client.query("ROLLBACK");
      return false;
    }
    const scopes = [
      undefined,
      ...viewer.roster.costLocations.map((s) => s.locationId),
    ];
    const output = [];
    for (const location of scopes) {
      const prices = summarizeCatalogPrices(viewer, location);
      if (
        prices.selectedLocationId !== (location ?? null) ||
        prices.costs.size !== viewer.context.rows.length
      )
        throw new Error("Incomplete recipe snapshot");
      output.push({ scope: location ?? allStores, payload: serialize(prices) });
      await yieldToRequests();
    }
    // Publish the complete set atomically. A concurrent pricing commit causes
    // the final row lock to fail with 40001, rolling back this entire build.
    await client.query(
      `INSERT INTO recipe_catalog.price_snapshots(brand_key,business_date,revision,algorithm,scope,payload)
       SELECT $1,$2,$3,$4,x.scope,x.payload FROM jsonb_to_recordset($5::jsonb) AS x(scope text,payload jsonb)`,
      [brand, state.date, state.revision, algorithm, JSON.stringify(output)],
    );
    await client.query(
      `DELETE FROM recipe_catalog.price_snapshots WHERE brand_key=$1
       AND (business_date<$2 OR revision<$3 OR (algorithm<>$4 AND built_at<now()-interval '1 day'))`,
      [brand, state.date, state.revision, algorithm],
    );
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
      revision: state.revision,
      date: state.date,
      views: scopes.length,
      recipes: viewer.context.rows.length,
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

export function refreshRecipePrices(): Promise<boolean> {
  if (!building)
    building = build().finally(() => {
      building = undefined;
    });
  return building;
}

// Give completed edits a short window to coalesce. Scheduled checks also
// cover external loads, transaction races and Central business-day changes.
export function scheduleRecipePrices() {
  if (!enabled || scheduled) return;
  scheduled = setTimeout(() => {
    scheduled = undefined;
    void refreshRecipePrices().catch(warn);
  }, 500);
  scheduled.unref();
}

export function startRecipePriceRefresh() {
  if (
    enabled ||
    process.env.RECIPE_PRICE_SNAPSHOTS === "false" ||
    process.env.APP_ENV === "staging"
  )
    return;
  enabled = true;
  scheduleRecipePrices();
  setInterval(scheduleRecipePrices, 30 * 60_000).unref();
}

const pending = new Map<string, Promise<Prices>>();
export async function readCatalogPrices(
  ...args: Parameters<typeof getCatalogLatestRecipeCosts>
): Promise<Prices> {
  const [brandKey, location, year, asOf] = args;
  const date = centralToday();
  if (
    !enabled ||
    brandKey !== brand ||
    year !== undefined ||
    (asOf && asOf !== date)
  )
    return getCatalogLatestRecipeCosts(...args);
  // The UI uses canonical store IDs. Leave legacy alias resolution and
  // unknown locations to the existing live calculator.
  const scope = location ?? allStores;
  if (location !== undefined && !/^\d+$/.test(location))
    return getCatalogLatestRecipeCosts(...args);
  try {
    const hit = await cached(scope, date);
    if (hit) return hit;
    if (await refreshRecipePrices()) {
      const value = await cached(scope, centralToday());
      if (value) return value;
    }
  } catch (error) {
    warn(error);
  }
  // An upload can commit while another worker is rebuilding. A fallback
  // read started after that commit must never reuse a pre-commit calculation.
  const version = await currentPricingRevision(brandKey).catch(() => null);
  if (!version) return getCatalogLatestRecipeCosts(...args);
  const key = JSON.stringify([version, scope, asOf]);
  let inFlight = pending.get(key);
  if (!inFlight) {
    inFlight = getCatalogLatestRecipeCosts(...args).finally(() =>
      pending.delete(key),
    );
    pending.set(key, inFlight);
  }
  return inFlight;
}

// Only share simultaneous authorized reads with identical inputs. A later
// revision never joins work started before an invoice or a pricing edit.
type ClientLifetime = Pick<
  import("express").Response,
  "once" | "off" | "destroyed"
>;
type ReadJob = {
  promise: Promise<unknown>;
  clients: number;
  abort: AbortController;
};
const reads = new Map<string, ReadJob>();

export async function sharePriceRead<T>(
  lifetime: ClientLifetime,
  brandKey: string,
  params: unknown[],
  read: (...signal: [] | [AbortSignal]) => Promise<T>,
): Promise<T> {
  if (!enabled || brandKey !== brand) return read();
  const version = await currentPricingRevision(brandKey).catch(() => null);
  if (lifetime.destroyed) throw new Error("Client disconnected");
  if (!version) return read();
  const key = JSON.stringify([brandKey, version, ...params]);
  let job = reads.get(key);
  if (!job) {
    const abort = new AbortController();
    const promise = read(abort.signal).finally(() => {
      if (reads.get(key)?.abort === abort) reads.delete(key);
    });
    job = { abort, promise, clients: 0 };
    reads.set(key, job);
  }
  job.clients++;
  const disconnect = () => {
    if (--job.clients === 0 && reads.get(key) === job) {
      reads.delete(key);
      job.abort.abort();
    }
  };
  lifetime.once("close", disconnect);
  try {
    return (await job.promise) as T;
  } finally {
    lifetime.off("close", disconnect);
  }
}
