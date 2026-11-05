import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { ItemSalesInputError } from "../dunn/itemSales/validation";

const testRequire = createRequire(__filename);
const calls: unknown[] = [];
const filename = testRequire.resolve("../../repositories/itemCatalog.repo");
testRequire.cache[filename] = {
  id: filename,
  filename,
  loaded: true,
  exports: {
    searchPublishedItemCatalog: async (input: unknown) => {
      calls.push(input);
      return { items: [], availableThrough: "2026-10-30", truncated: false };
    },
  },
} as NodeModule;
const { searchItemCatalog } = testRequire(
  "./itemCatalog.service",
) as typeof import("./itemCatalog.service");

test.beforeEach(() => {
  calls.length = 0;
});

test("both brands use explicit server-selected scopes and normalized stores", async () => {
  for (const brand of ["dunn_brothers", "rusty_taco"] as const) {
    await searchItemCatalog(brand, {
      storeIds: [536, 3900, 536],
      search: "taco",
      ids: ["123"],
    });
    assert.deepEqual(calls.at(-1), {
      brandKey: brand,
      storeIds: [536, 3900],
      search: "taco",
      ids: ["123"],
    });
  }
});

test("invalid store and catalog inputs fail before querying PostgreSQL", async () => {
  for (const input of [
    { storeIds: [] },
    { storeIds: [-1] },
    { storeIds: [1], search: "a".repeat(101) },
    { storeIds: [1], ids: ["bad'ID"] },
    { storeIds: [1], ids: ["1".repeat(65)] },
    { storeIds: [1], ids: Array.from({ length: 251 }, () => "1") },
  ]) {
    await assert.rejects(
      searchItemCatalog("rusty_taco", input),
      ItemSalesInputError,
    );
  }
  assert.equal(calls.length, 0);
});
