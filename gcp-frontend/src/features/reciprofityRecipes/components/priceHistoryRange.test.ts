import assert from "node:assert/strict";
import test from "node:test";

import { filterPriceHistoryByRange } from "./priceHistoryRange";

const points = [
  { id: "undated", date: null },
  { id: "outside", date: "2022-02-24" },
  { id: "boundary", date: "2022-02-25" },
  { id: "recent", date: "2023-01-15" },
  { id: "latest", date: "2023-02-25" },
];

test("price ranges are anchored to the latest recorded date", () => {
  assert.deepEqual(
    filterPriceHistoryByRange(points, "1Y").map((point) => point.id),
    ["boundary", "recent", "latest"],
  );
});

test("All includes every dated point without inventing an undated date", () => {
  assert.deepEqual(
    filterPriceHistoryByRange(points, "ALL").map((point) => point.id),
    ["outside", "boundary", "recent", "latest"],
  );
});

test("short ranges always retain the latest recorded point", () => {
  assert.deepEqual(
    filterPriceHistoryByRange(points, "3M").map((point) => point.id),
    ["recent", "latest"],
  );
});
