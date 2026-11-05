import assert from "node:assert/strict";
import test from "node:test";
import {
  addSelection,
  itemKey,
  parsePastedIds,
  rangeDays,
  sameItems,
  sameStores,
} from "./utils";

test("pasted IDs preserve leading zeroes, remove duplicates, and report invalid IDs", () => {
  assert.deepEqual(parsePastedIds('"0012", 0012; NEW-3\n42\n=SUM(A1)'), {
    ids: ["0012", "NEW-3", "42"],
    invalid: ["=SUM(A1)"],
    duplicates: 1,
  });
});

test("different item names under the same ID stay distinct; alias ordering does not matter", () => {
  const one = {
    itemId: "12",
    itemName: "Muffin",
    buttonNames: ["Muffin", "MUFFIN"],
  };
  const reordered = { ...one, buttonNames: ["MUFFIN", "Muffin"] };
  const other = { ...one, buttonNames: ["Large Muffin"] };
  assert.equal(itemKey(one), itemKey(reordered));
  assert.equal(sameItems([one], [reordered]), true);
  assert.equal(sameItems([one], [other]), false);
  assert.equal(addSelection([one], other).length, 2);
});

test("choosing an observed match replaces a planned ID and does not add duplicates", () => {
  const pending = { itemId: "12", itemName: "Item 12", buttonNames: [] };
  const observed = { ...pending, itemName: "Muffin", buttonNames: ["Muffin"] };
  assert.deepEqual(addSelection([pending], observed), [observed]);
  assert.deepEqual(addSelection([observed], observed), [observed]);
});

test("date validation handles invalid calendar dates and cross-year inclusive ranges", () => {
  assert.equal(rangeDays("2026-02-30", "2026-03-02"), null);
  assert.equal(rangeDays("2026-11-09", "2027-01-03"), 56);
  assert.equal(rangeDays("2026-10-01", "2026-11-08"), 39);
  assert.equal(rangeDays("2026-10-31", "2026-10-30"), null);
  assert.equal(sameStores([3, 1], [1, 3]), true);
});
