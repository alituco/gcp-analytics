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
