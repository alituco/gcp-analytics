import test from "node:test";
import assert from "node:assert/strict";
import {
  comparisonPeriod,
  parseFilters,
  parsePagination,
  lastYear,
} from "./filters";
import { canReadDbacSales, canManageDbacSales } from "./access";

test("date filters reject rolled dates, arrays, reversed and unbounded ranges", () => {
  for (const query of [
    { start: "2026-02-30", end: "2026-03-01" },
    { start: ["2026-02-01"], end: "2026-03-01" },
    { start: "2026-03-01", end: "2026-02-01" },
    { start: "1900-01-01", end: "2026-01-01" },
    { start: "2026-01-01", end: "2026-02-01", source: "draft" },
    { start: "2026-01-01", end: "2026-02-01", payments: "paid,evil" },
  ])
    assert.throws(() => parseFilters(query));
  assert.deepEqual(
    parseFilters({ start: "2026-01-01", end: "2026-02-01", payments: "" })
      .payments,
    [],
  );
  assert.deepEqual(
    parseFilters({
      start: "2026-01-01",
      end: "2026-02-01",
      payments: "paid,paid",
    }).payments,
    ["paid"],
  );
  assert.equal(
    parseFilters({
      start: "2026-01-01",
      end: "2026-02-01",
      source: "draft_orders",
    }).source,
    "draft_orders",
  );
});
test("prior dates use the immediately preceding equal-length inclusive period; leap-year clamps", () => {
  const filters = parseFilters({
    start: "2024-02-28",
    end: "2024-03-01",
    comparison: "prior",
  });
  assert.deepEqual(comparisonPeriod(filters), {
    start: "2024-02-25",
    end: "2024-02-27",
  });
  assert.deepEqual(comparisonPeriod(filters, "yoy"), {
    start: "2023-02-28",
    end: "2023-03-01",
  });
  assert.equal(lastYear("2024-02-29"), "2023-02-28");
});
test("pagination and search cannot bypass bounds", () => {
  assert.deepEqual(parsePagination({}), { page: 1, pageSize: 25, q: "" });
  assert.throws(() => parsePagination({ pageSize: "101" }));
  assert.throws(() => parsePagination({ page: "-1" }));
  assert.throws(() => parsePagination({ q: "a".repeat(101) }));
  assert.deepEqual(parsePagination({ q: "  #123  ", pageSize: "10" }), {
    page: 1,
    pageSize: 10,
    q: "#123",
  });
});
test("DBAC access helpers enforce the capabilities resolved by authorization", () => {
  const restaurantViewer = {
    role: "viewer",
    hasBrandAccess: (brand: string) => brand === "dunn_brothers",
    hasCapability: (capability: string) => capability === "analytics.read",
  };
  assert.equal(canReadDbacSales(restaurantViewer), false);
  assert.equal(canManageDbacSales(restaurantViewer), false);
  const reader = {
    ...restaurantViewer,
    role: "viewer",
    hasBrandAccess: () => false,
    hasCapability: (capability: string) => capability === "dbac.sales.read",
  };
  assert.equal(canReadDbacSales(reader), true);
  assert.equal(canManageDbacSales(reader), false);
  const manager = {
    hasCapability: (capability: string) => capability === "dbac.sales.manage",
  };
  assert.equal(canReadDbacSales(manager), true);
  assert.equal(canManageDbacSales(manager), true);
});
