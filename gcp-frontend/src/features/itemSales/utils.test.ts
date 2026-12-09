import assert from "node:assert/strict";
import test from "node:test";
import {
  addSelection,
  itemKey,
  displayItemId,
  resolvePastedCodes,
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

test("Dunn paste uses xFormity identity even when a saved Plum item has the same number", () => {
  const raw = {
    itemId: "2778",
    itemName: "Legacy",
    buttonNames: ["Legacy"],
    firstSeen: null,
    lastSeen: null,
  };
  const mapped = {
    ...raw,
    itemId: "xf:2778",
    itemName: "Croissant",
    buttonNames: ["Croissant"],
  };
  const withheld = {
    ...raw,
    itemId: "xf:2916",
    mappingStatus: "unmapped" as const,
    buttonNames: [],
  };
  const { additions, unavailable } = resolvePastedCodes(
    ["2778", "2916", "9999"],
    [raw, mapped, withheld],
  );
  assert.deepEqual(additions, [mapped]);
  assert.deepEqual(unavailable, ["2916", "9999"]);
  assert.deepEqual(addSelection([raw], mapped), [raw, mapped]);
  const pendingMapping = { ...mapped, buttonNames: [] };
  assert.equal(sameItems([pendingMapping], [mapped]), false);
  assert.deepEqual(addSelection([raw, pendingMapping], mapped), [raw, mapped]);
  assert.deepEqual(resolvePastedCodes(["2778"], [raw]).additions, []);
  assert.equal(displayItemId(raw.itemId, true), "Unmapped");
  assert.equal(displayItemId(mapped.itemId, true), "2778");
  assert.equal(displayItemId(raw.itemId, false), "2778");
  assert.deepEqual(parsePastedIds("2778 xyz 2778", true), {
    ids: ["2778"],
    invalid: ["xyz"],
    duplicates: 1,
  });
});
