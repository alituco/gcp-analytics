import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { setImmediate as wait } from "node:timers/promises";
import test from "node:test";
import { recipeServingGroups } from "../services/recipeCatalog/costing/recipeServingGroups";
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
const servingFlag = (recipeId: string) => ({
  id: "portion:" + recipeId,
  kind: "portion",
  recipeId,
  recipeName: recipeId,
  targetName: "shared prep",
  position: 1,
  componentId: "component",
  expectedRevision: "v1",
  subRecipeId: "s",
  question: "How much?",
  allowedUnits: ["oz"],
  recipeSource: { kind: "menu", workbookId: recipeId },
  targetSource: { kind: "prep", workbookId: "s" },
  currentAmount: "1",
  workbookLine: {
    row: "1",
    file: "f",
    sheet: "s",
    quantity: "1",
    unit: "tbsp",
  },
  prepInputs: [{ quantity: "5", id: "x" }],
  servingReview: { ruleId: "r", prepRevision: "p", needsYieldFor: [] },
});
const flagReads: unknown[][] = [];
let sourceFlags = [servingFlag("a"), servingFlag("b")];
stub("./recipeFlags.repo", {
  listRecipeFlags: async (...args: unknown[]) => {
    flagReads.push(args);
    return sourceFlags;
  },
});
const {
  readRecipeFlagQueue,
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

test("flag snapshots preserve the live serving revision through JSONB key reordering", async () => {
  startRecipePriceRefresh();
  const { buildRecipeFlags } = load(
    "./recipeSnapshotStorage",
  ) as typeof import("./recipeSnapshotStorage");
  const date = centralToday();
  assert.equal(await buildRecipeFlags(), true);
  assert.deepEqual(flagReads.at(-1), ["mooyah", date, client]);
  assert.deepEqual(
    published.map((row) => row.scope),
    ["*"],
  );
  const payload = published[0].payload as Awaited<
    ReturnType<typeof readRecipeFlagQueue>
  >;
  assert.deepEqual(Object.keys(payload).sort(), [
    "asOf",
    "flags",
    "servingGroups",
  ]);
  assert.equal(payload.servingGroups.length, 1);
  const reordered = payload.flags.map((f) => ({
    ...f,
    prepInputs: [{ id: "x", quantity: "5" }],
  }));
  stored = { ...payload, flags: reordered };
  const before = flagReads.length;
  const hit = await readRecipeFlagQueue("mooyah", date);
  assert.equal(flagReads.length, before);
  assert.notEqual(
    recipeServingGroups(hit.flags, date)[0].expectedRevision,
    payload.servingGroups[0].expectedRevision,
  );
  assert.deepEqual(hit.servingGroups, payload.servingGroups);
});

test("empty queues are complete and a superseded flag refresh rolls back", async () => {
  startRecipePriceRefresh();
  const { buildRecipeFlags } = load(
    "./recipeSnapshotStorage",
  ) as typeof import("./recipeSnapshotStorage");
  const date = centralToday();
  const previous = sourceFlags;
  try {
    sourceFlags = [];
    assert.equal(await buildRecipeFlags(), true);
    stored = published[0].payload;
    sourceFlags = previous;
    assert.deepEqual(await readRecipeFlagQueue("mooyah", date), {
      asOf: date,
      flags: [],
      servingGroups: [],
    });
    valid = false;
    assert.equal(await buildRecipeFlags(), false);
    assert.deepEqual(actions.slice(-2), ["ROLLBACK", "release"]);
  } finally {
    valid = true;
    sourceFlags = previous;
  }
});

test("flags bypass snapshots for another date, brand or incomplete queue", async () => {
  startRecipePriceRefresh();
  const date = centralToday();
  stored = { asOf: date, flags: [], servingGroups: [] };
  const before = flagReads.length;
  await readRecipeFlagQueue("mooyah", "2025-10-01");
  await readRecipeFlagQueue("dunn_brothers", date);
  for (const invalid of [
    { asOf: "2025-10-01", flags: [], servingGroups: [] },
    { asOf: date, flags: [{}], servingGroups: [] },
    {
      asOf: date,
      flags: [],
      servingGroups: [
        { id: "bad", expectedRevision: "x", memberIds: ["a", "b"] },
      ],
    },
  ]) {
    stored = invalid;
    const queue = await readRecipeFlagQueue("mooyah", date);
    assert.deepEqual(queue.flags, sourceFlags);
    assert.equal(queue.servingGroups.length, 1);
  }
  assert.deepEqual(flagReads.slice(before), [
    ["mooyah", "2025-10-01"],
    ["dunn_brothers", date],
    ...Array(3).fill(["mooyah", date]),
  ]);
});
