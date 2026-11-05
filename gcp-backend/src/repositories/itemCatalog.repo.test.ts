import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { ItemCatalogUnavailableError } from "../services/itemCatalog/errors";

const testRequire = createRequire(__filename);
let calls: { sql: string; values: unknown[] }[] = [];
let ready = true;
let failure: unknown;
let items: Record<string, unknown>[] = [];
let availableThrough: string | null = "2026-10-30";
const dbFilename = testRequire.resolve("../config/db");
testRequire.cache[dbFilename] = {
  id: dbFilename,
  filename: dbFilename,
  loaded: true,
  exports: {
    pool: {
      query: async (sql: string, values: unknown[]) => {
        calls.push({ sql, values });
        if (failure) throw failure;
        return {
          rows: [{ ready, available_through: availableThrough, items }],
        };
      },
    },
  },
} as NodeModule;
const { searchPublishedItemCatalog } = testRequire(
  "./itemCatalog.repo",
) as typeof import("./itemCatalog.repo");
const selection = { brandKey: "rusty_taco" as const, storeIds: [536] };
const match = {
  pos_item_id: "123",
  exact_name: " Taco 100%_ ",
  first_seen: "2026-01-19",
  last_seen: "2026-10-30",
  store_count: 1,
};

test.beforeEach(() => {
  calls = [];
  ready = true;
  failure = undefined;
  items = [match];
  availableThrough = "2026-10-30";
});

test("literal substring and ID inputs remain parameters; wildcard characters are escaped", async () => {
  await searchPublishedItemCatalog({
    ...selection,
    search: "  100%_\\  ",
    ids: ["123", "123"],
  });
  assert.deepEqual(calls[0].values, [
    "rusty_taco",
    ["536"],
    "100%_\\",
    ["123"],
    "%100\\%\\_\\\\%",
  ]);
  assert.ok(!calls[0].sql.includes("100%"));
  assert.match(calls[0].sql, /JOIN authorized_stores/);
  assert.match(calls[0].sql, /c\.brand_key = \$1/);
  assert.match(calls[0].sql, /LIMIT 201/);
  assert.equal(calls.length, 1);
});

test("search returns exact source names and scoped dates/counts without normalization", async () => {
  const result = await searchPublishedItemCatalog(selection);
  assert.deepEqual(result, {
    items: [
      {
        itemId: "123",
        itemName: " Taco 100%_ ",
        buttonNames: [" Taco 100%_ "],
        firstSeen: "2026-01-19",
        lastSeen: "2026-10-30",
        storeCount: 1,
      },
    ],
    availableThrough: "2026-10-30",
    truncated: false,
  });
});

test("the extra grouped result reports truncation without exposing row201", async () => {
  items = Array.from({ length: 201 }, (_, index) => ({
    ...match,
    pos_item_id: String(index),
  }));
  const result = await searchPublishedItemCatalog(selection);
  assert.equal(result.items.length, 200);
  assert.equal(result.truncated, true);
  assert.equal(result.items.at(-1)?.itemId, "199");
});

test("initialized empty store scope is distinct from an unseeded catalog", async () => {
  items = [];
  availableThrough = null;
  assert.deepEqual(await searchPublishedItemCatalog(selection), {
    items: [],
    availableThrough: null,
    truncated: false,
  });
  ready = false;
  await assert.rejects(
    searchPublishedItemCatalog(selection),
    ItemCatalogUnavailableError,
  );
});

test("missing migration is unavailable while unrelated database failures retain their cause", async () => {
  failure = { code: "42P01" };
  await assert.rejects(
    searchPublishedItemCatalog(selection),
    ItemCatalogUnavailableError,
  );
  failure = new Error("connection failed");
  await assert.rejects(
    searchPublishedItemCatalog(selection),
    (error) => error === failure,
  );
});
