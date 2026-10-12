import assert from "node:assert/strict";
import test from "node:test";
import type { DbacItem } from "./types";
import {
  rankedPerformanceItems,
  unitComparison,
} from "./itemPerformancePresentation";

function item(
  id: string,
  quantity: number | null,
  variantTitle: string | null = null,
): DbacItem {
  return {
    id,
    productId: null,
    variantId: null,
    title: "Coffee",
    variantTitle,
    sku: null,
    quantity,
    comparisonQuantity: null,
    netSales: null,
    comparisonNetSales: null,
    series: [],
  };
}

test("leaderboard preserves custom items and variants and ranks signed units, with missing values last", () => {
  const items = [
    item("financial:adjustments", 999),
    item("missing", null),
    item("returns", -2),
    item("5lb", 2, "5 lb bag"),
    item("12oz", 8, "12 oz bag"),
    item("custom", 0),
    item("invalid", NaN),
  ];
  assert.deepEqual(
    rankedPerformanceItems(items, "").map((row) => row.id),
    ["12oz", "5lb", "custom", "returns", "invalid", "missing"],
  );
  assert.equal(items[0].id, "financial:adjustments");
  assert.deepEqual(
    rankedPerformanceItems(items, "5 lb").map((row) => row.id),
    ["5lb"],
  );
  assert.equal(
    rankedPerformanceItems([{ ...item("sku", 1), sku: "ABC-12" }], "abc-12")
      .length,
    1,
  );
});

test("unit comparisons distinguish new units from unavailable history without inventing percentages", () => {
  assert.deepEqual(unitComparison(3, 0), {
    label: "No prior units",
    direction: "flat",
    description: "No net units last year",
  });
  assert.equal(unitComparison(0, 0).label, "—");
  assert.equal(unitComparison(-3, 0).label, "—");
  assert.equal(unitComparison(3, null).label, "—");
  assert.equal(unitComparison(NaN, 3).label, "—");
  assert.equal(unitComparison(6, 3).label, "▲ 100.0%");
  assert.equal(unitComparison(0, 3).label, "▼ 100.0%");
  assert.equal(unitComparison(-2, -4).label, "—");
  assert.equal(unitComparison(-2, 4).label, "—");
});
