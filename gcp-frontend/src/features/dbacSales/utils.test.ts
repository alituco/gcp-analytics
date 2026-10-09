import assert from "node:assert/strict";
import test from "node:test";
import type { DbacFilters, DbacItem } from "./types";
import {
  filterAndSortItems,
  formatMoney,
  formatShare,
  percentChange,
  presetRange,
  salesQuery,
  todayInTimezone,
  validDateRange,
} from "./utils";

test("presets use inclusive shop calendar dates across leap day and DST", () => {
  assert.equal(todayInTimezone(new Date("2026-10-01T01:00:00Z")), "2026-09-30");
  assert.deepEqual(presetRange("1M", "2024-02-29"), {
    start: "2024-01-31",
    end: "2024-02-29",
  });
  assert.deepEqual(presetRange("1W", "2026-03-08"), {
    start: "2026-03-02",
    end: "2026-03-08",
  });
  assert.deepEqual(presetRange("1D", "2026-10-01"), {
    start: "2026-10-01",
    end: "2026-10-01",
  });
  assert.deepEqual(presetRange("YTD", "2026-10-01"), {
    start: "2026-01-01",
    end: "2026-10-01",
  });
});

test("custom dates reject normalized impossible dates and reversed ranges", () => {
  assert.equal(validDateRange("2026-02-30", "2026-03-03"), false);
  assert.equal(validDateRange("2026-10-01", "2026-09-30"), false);
  assert.equal(validDateRange("", "2026-10-01"), false);
  assert.equal(validDateRange("2024-02-29", "2024-02-29"), true);
});

test("invoice values changes the request key so exclusions refresh sales and order queries", () => {
  const filters: DbacFilters = {
    start: "2026-07-01",
    end: "2026-07-31",
    comparison: "yoy",
    source: "all",
    payments: ["paid"],
  };
  assert.equal(salesQuery(filters).has("invoiceValues"), false);
  assert.equal(
    salesQuery({ ...filters, invoiceValues: true }).get("invoiceValues"),
    "true",
  );
  assert.equal(
    salesQuery({ ...filters, invoiceValues: false }).toString(),
    salesQuery(filters).toString(),
  );
});

test("missing money and comparison values stay unavailable; shares are fractions", () => {
  assert.equal(formatMoney(null), "—");
  assert.equal(formatMoney(20, null), "—");
  assert.equal(formatMoney(0), "$0.00");
  assert.equal(formatShare(0.209), "20.9%");
  assert.equal(formatShare(1), "100.0%");
  assert.equal(formatShare(null), "—");
  assert.equal(percentChange(25, null), null);
  assert.equal(percentChange(25, 0), null);
  assert.equal(percentChange(25, 20), 25);
  assert.equal(percentChange(-5, -10), 50);
});

function item(
  id: string,
  quantity: number,
  netSales: number | null,
  variantTitle: string,
): DbacItem {
  return {
    id,
    sku: "same-sku",
    title: "Coffee",
    variantTitle,
    productId: "p",
    variantId: id,
    quantity,
    netSales,
    comparisonQuantity: 1,
    comparisonNetSales: 10,
    series: [],
  };
}

test("item sort retains separate variants, sorts unavailable values last, and never mutates API data", () => {
  const rows = [
    item("ground", 3, null, "Ground"),
    item("whole", 5, 50, "Whole bean"),
    item("espresso", 2, 20, "Espresso"),
  ];
  assert.deepEqual(
    filterAndSortItems(rows, "", "netSales", true).map((row) => row.id),
    ["whole", "espresso", "ground"],
  );
  assert.deepEqual(
    filterAndSortItems(rows, "", "netSales", false).map((row) => row.id),
    ["espresso", "whole", "ground"],
  );
  assert.deepEqual(
    filterAndSortItems(rows, "whole", "quantity", true).map((row) => row.id),
    ["whole"],
  );
  assert.equal(
    filterAndSortItems(rows, "same-sku", "quantity", true).length,
    3,
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ["ground", "whole", "espresso"],
  );
});

test("empty payment selection is explicit and request keys ignore payment order", () => {
  const filters: DbacFilters = {
    start: "2026-09-01",
    end: "2026-09-30",
    source: "all",
    comparison: "prior",
    payments: [],
  };
  assert.equal(salesQuery(filters).get("payments"), "");
  assert.equal(
    salesQuery({ ...filters, payments: ["refunded", "paid"] }).toString(),
    salesQuery({ ...filters, payments: ["paid", "refunded"] }).toString(),
  );
});
