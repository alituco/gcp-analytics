import { setImmediate as yieldToRequests } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { pool } from "../config/db";
import { centralToday } from "../services/dunn/itemSales/validation";
import {
  getCatalogLatestRecipeCosts,
  getCatalogRecipeCostHistory,
  loadViewerContext,
  summarizeCatalogPrices,
} from "./recipeCatalogCostHistory.repo";

import {
  brand,
  catalogVersion as algorithm,
  allStores,
  historyVersion,
  historyRefreshNeeded,
  publishSnapshots,
  readSnapshot,
} from "./recipeSnapshotStorage";
import { isRecipeHistoryChart, recipeHistoryChart } from "./recipeHistoryChart";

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
  const value = await readSnapshot<Saved>(algorithm, scope, date);
  return value ? restore(value, scope) : null;
}

function build() {
  return publishSnapshots(algorithm, async function* (client, date) {
    const viewer = await loadViewerContext(
      brand,
      undefined,
      undefined,
      undefined,
      { kind: "current", date },
      client,
    );
    if (
      !viewer.context?.priceSource ||
      !viewer.roster ||
      !viewer.context.rows.length
    ) {
      return;
    }
    const scopes = [
      undefined,
      ...viewer.roster.costLocations.map((s) => s.locationId),
    ];
    for (const location of scopes) {
      const prices = summarizeCatalogPrices(viewer, location);
      if (
        prices.selectedLocationId !== (location ?? null) ||
        prices.costs.size !== viewer.context.rows.length
      )
        throw new Error("Incomplete recipe snapshot");
      yield { scope: location ?? allStores, payload: serialize(prices) };
      await yieldToRequests();
    }
  });
}

export function refreshRecipePrices(): Promise<boolean> {
  if (!building)
    building = build().finally(() => {
      building = undefined;
    });
  return building;
}

// The history job owns one connection in a short-lived worker. The API keeps
// its five connections, and neither history CPU nor GC pauses block readers.
let refreshingHistory: Promise<void> | undefined;

async function refreshHistory() {
  if (!(await historyRefreshNeeded())) return;
  await new Promise<void>((resolve, reject) => {
    const worker = new Worker(require.resolve("./recipeHistory.worker"));
    worker.once("error", reject);
    worker.once("message", (result) => {
      if (result === "superseded") scheduleRecipePrices();
    });
    worker.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error("Recipe history worker failed")),
    );
  });
}

export function refreshRecipeHistories() {
  if (!refreshingHistory)
    refreshingHistory = refreshHistory().finally(() => {
      refreshingHistory = undefined;
    });
  return refreshingHistory;
}

export async function readRecipeHistoryChart(
  ...args: Parameters<typeof getCatalogRecipeCostHistory>
) {
  const [brandKey, recipeId, year, asOf] = args;
  const date = centralToday();
  if (
    enabled &&
    brandKey === brand &&
    year === undefined &&
    (!asOf || asOf === date)
  ) {
    try {
      const hit = await readSnapshot<unknown>(
        historyVersion,
        recipeId.toLowerCase(),
        date,
      );
      if (isRecipeHistoryChart(hit) && hit.definitionDate === date) return hit;
      scheduleRecipePrices();
    } catch (error) {
      warn(error);
    }
  }
  // Never wait for the entire catalog on a miss. A selected historical date
  // still uses the original dated calculation and the same chart projection.
  const history = await getCatalogRecipeCostHistory(...args);
  return history && recipeHistoryChart(history);
}

// Give completed edits a short window to coalesce. Scheduled checks also
// cover external loads, transaction races and Central business-day changes.
export function scheduleRecipePrices() {
  if (!enabled || scheduled) return;
  scheduled = setTimeout(() => {
    scheduled = undefined;
    void refreshRecipePrices()
      .then((ready) => {
        if (ready) return refreshRecipeHistories();
      })
      .catch((error) => {
        if (error?.code === "40001") scheduleRecipePrices();
        else warn(error);
      });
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
