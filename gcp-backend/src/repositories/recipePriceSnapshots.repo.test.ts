import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { setImmediate as wait } from "node:timers/promises";
import test from "node:test";
import { centralToday } from "../services/dunn/itemSales/validation";

const load = createRequire(__filename);
function stub(name: string, exports: object) {
  const id = load.resolve(name);
  load.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}
let blockLive: Promise<void> | undefined;
let stored: unknown,
  revision = 1,
  valid = true,
  live = 0,
  opened = 0;
let liveHistory = 0;
const sampleHistory = () => ({
  definitionDate: centralToday(),
  histories: [
    {
      storeId: null,
      summary: {
        month: "2026-01",
        asOf: "2026-01-31",
        requiredInputs: 1,
        total: 1.5,
        knownSubtotal: 1.5,
        pricedInputs: 1,
        complete: true,
        priceStart: null,
        priceEnd: null,
        carriedForward: false,
        missing: [],
        opsConfirmations: [],
        componentCosts: [],
        lines: [],
      },
      months: [],
    },
  ],
  scope: "listed_recipe_inputs",
  basis: "latest_available_purchase_prices",
  year: null,
  stores: [],
  asOf: null,
  sourceLoaded: true,
  sourceStart: null,
  sourceEnd: null,
  assumptions: [],
  opsConfirmations: [],
});
const actions: string[] = [];
let published: { scope: string; payload: unknown }[] = [];
const client = {
  async query(q: string, p?: string[]) {
    actions.push(q.split(/\s/)[0]);
    if (q.includes("pg_try_advisory"))
      return {
        rows: [
          { ready: false, revision: String(revision), date: centralToday() },
        ],
      };
    if (q.includes("DELETE FROM recipe_catalog.price_snapshots"))
      assert.match(q, /algorithm=\$4/);
    if (q.includes("INSERT INTO recipe_catalog.price_snapshots"))
      published = JSON.parse(p![4]);
    if (q.includes("FOR SHARE")) return { rowCount: valid ? 1 : 0 };
    return { rows: [] };
  },
  release() {
    actions.push("release");
  },
};
stub("../config/db", {
  pool: {
    connect: async () => {
      opened++;
      return client;
    },
    query: async (q: string) => {
      if (q.includes("AS revision"))
        return { rows: [{ revision: String(revision) }] };
      assert.match(
        q,
        /JOIN recipe_catalog.price_revision r USING\(brand_key,revision\)/,
      );
      return { rows: stored ? [{ payload: stored }] : [] };
    },
  },
});
const make = (location?: string) => ({
  costs: new Map([["recipe", { total: "4.25" }]]),
  componentCounts: new Map([["recipe", 2]]),
  selectedLocationId: location ?? null,
  costLocations: [{ locationId: "250" }],
});
stub("./recipeCatalogCostHistory.repo", {
  getCatalogRecipeCostHistory: async () => {
    liveHistory++;
    return sampleHistory();
  },
  async *catalogCostHistories(brand: string, date: string, db: unknown) {
    assert.equal(brand, "mooyah");
    assert.equal(date, centralToday());
    assert.equal(db, client);
    for (const recipeId of ["r1", "r2"])
      yield { recipeId, history: sampleHistory() };
  },
  loadViewerContext: async (...args: unknown[]) => {
    assert.equal(args[5], client);
    return {
      context: { priceSource: {}, rows: [{}] },
      roster: { costLocations: [{ locationId: "250" }] },
    };
  },
  summarizeCatalogPrices: (_: unknown, location?: string) => make(location),
  getCatalogLatestRecipeCosts: async (_: unknown, location?: string) => {
    live++;
    await blockLive;
    return make(location);
  },
});
const {
  refreshRecipePrices,
  startRecipePriceRefresh,
  readCatalogPrices,
  readRecipeHistoryChart,
  sharePriceRead,
} = load(
  "./recipePriceSnapshots.repo",
) as typeof import("./recipePriceSnapshots.repo");
test("one transaction prepares every store together and rejects a superseded build", async () => {
  assert.deepEqual(
    await Promise.all([refreshRecipePrices(), refreshRecipePrices()]),
    [true, true],
  );
  assert.equal(opened, 1);
  assert.deepEqual(
    published.map((r) => r.scope),
    ["*", "250"],
  );
  assert.deepEqual(actions.slice(-2), ["COMMIT", "release"]);
  valid = false;
  assert.equal(await refreshRecipePrices(), false);
  assert.deepEqual(actions.slice(-2), ["ROLLBACK", "release"]);
  valid = true;
});
test("only matching current store prices are reused, with live fallback for old dates or incorrect data", async () => {
  startRecipePriceRefresh();
  const before = live;
  stored = {
    ...make("250"),
    costs: [...make("250").costs],
    componentCounts: [...make("250").componentCounts],
  };
  assert.deepEqual(await readCatalogPrices("mooyah", "250"), make("250"));
  assert.equal(live, before);
  await readCatalogPrices("mooyah", "250", 2025);
  await readCatalogPrices("mooyah", "250", undefined, "2025-10-01");
  await readCatalogPrices("mooyah", "141");
  assert.equal(live, before + 3);
});
test("overlapping reads honor revision boundaries and only cancel after the last viewer leaves", async () => {
  startRecipePriceRefresh();
  const connection = () =>
    Object.assign(new EventEmitter(), {
      destroyed: false,
    }) as unknown as Parameters<typeof sharePriceRead>[0] & EventEmitter;
  const a = connection(),
    b = connection(),
    c = connection();
  const jobs: AbortSignal[] = [];
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const read = async (signal?: AbortSignal) => {
    jobs.push(signal!);
    await done;
    return 1;
  };
  const request = (res: typeof a) =>
    sharePriceRead(res, "mooyah", ["ingredient", "id"], read);
  const first = request(a),
    second = request(b);
  await wait();
  assert.equal(jobs.length, 1);
  revision++;
  const third = request(c);
  await wait();
  assert.equal(jobs.length, 2);
  a.emit("close");
  assert(!jobs[0].aborted);
  b.emit("close");
  assert(jobs[0].aborted);
  assert(!jobs[1].aborted);
  finish();
  await Promise.all([first, second, third]);
  assert.equal(c.listenerCount("close"), 0);
});

test("an invoice commit splits in-flight fallbacks for the same scope", async () => {
  startRecipePriceRefresh();
  stored = { invalid: true };
  const count = live;
  let unblock!: () => void;
  blockLive = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const one = readCatalogPrices("mooyah");
  const duplicate = readCatalogPrices("mooyah");
  await wait();
  assert.equal(live, count + 1);
  revision++;
  const afterCommit = readCatalogPrices("mooyah");
  await wait();
  unblock();
  await Promise.all([one, duplicate, afterCommit]);
  blockLive = undefined;
  assert.equal(live, count + 2);
});

test("histories publish as one generation keyed by recipe and reject stale results", async () => {
  const { buildRecipeHistories, publishSnapshots, historyVersion } = load(
    "./recipeSnapshotStorage",
  ) as typeof import("./recipeSnapshotStorage");
  assert.equal(await buildRecipeHistories(), true);
  assert.deepEqual(
    published.map((row) => row.scope),
    ["r1", "r2", "*"],
  );
  assert.deepEqual(published.at(-1)?.payload, { count: 2 });
  assert.deepEqual(actions.slice(-2), ["COMMIT", "release"]);
  valid = false;
  assert.equal(await buildRecipeHistories(), false);
  assert.deepEqual(actions.slice(-2), ["ROLLBACK", "release"]);
  valid = true;
  await assert.rejects(
    publishSnapshots(historyVersion, async function* () {
      yield { scope: "a", payload: "x".repeat(2 * 1024 * 1024) };
      throw new Error("incomplete");
    }),
    /incomplete/,
  );
  assert.deepEqual(actions.slice(-3), ["INSERT", "ROLLBACK", "release"]);
});

test("current MOOYAH charts reuse a valid snapshot and fall back for other dates, years, brands or broken data", async () => {
  startRecipePriceRefresh();
  stored = sampleHistory();
  assert.deepEqual(await readRecipeHistoryChart("mooyah", "r1"), stored);
  assert.deepEqual(
    await readRecipeHistoryChart("mooyah", "r1", undefined, centralToday()),
    stored,
  );
  assert.equal(liveHistory, 0);
  await readRecipeHistoryChart("mooyah", "r1", 2025);
  await readRecipeHistoryChart("mooyah", "r1", undefined, "2025-10-01");
  await readRecipeHistoryChart("dunn_brothers", "r1");
  for (const value of [
    undefined,
    { histories: [] },
    { ...sampleHistory(), definitionDate: "2025-01-01" },
  ]) {
    stored = value;
    assert.deepEqual(
      await readRecipeHistoryChart("mooyah", "r1"),
      sampleHistory(),
    );
  }
  assert.equal(liveHistory, 6);
});
