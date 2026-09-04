import assert from "node:assert/strict";
import test from "node:test";

import {
  buildHistoricalChecksDefaultFilters,
  buildHistoricalCheckDetailPath,
  buildHistoricalChecksListPath,
  buildHistoricalChecksSummaryPath,
  HISTORICAL_CHECK_STORES_PATH,
  HISTORICAL_CHECK_SUMMARY_PATH,
  validateHistoricalChecksFilters,
} from "./dunnHistoricalChecksApi";

const FILTERS = {
  startDate: "2026-08-01",
  endDate: "2026-08-07",
  storeId: "42",
  checkId: "A/100 2",
};

test("builds an encoded historical-check list request with an opaque cursor", () => {
  const path = buildHistoricalChecksListPath({
    filters: FILTERS,
    cursor: "next/page+token=",
    limit: 25,
  });
  const url = new URL(path, "https://example.test");

  assert.equal(url.pathname, "/api/dunn/historical-checks");
  assert.equal(url.searchParams.get("startDate"), "2026-08-01");
  assert.equal(url.searchParams.get("endDate"), "2026-08-07");
  assert.equal(url.searchParams.get("storeId"), "42");
  assert.equal(url.searchParams.get("checkId"), "A/100 2");
  assert.equal(url.searchParams.get("cursor"), "next/page+token=");
  assert.equal(url.searchParams.get("limit"), "25");
});

test("uses the authorized historical-store options endpoint", () => {
  assert.equal(
    HISTORICAL_CHECK_STORES_PATH,
    "/api/dunn/historical-checks/stores",
  );
});

test("defaults to the latest seven archive days and respects its lower bound", () => {
  assert.deepEqual(
    buildHistoricalChecksDefaultFilters({
      startDate: "2025-01-01",
      endDate: "2025-12-17",
    }),
    {
      startDate: "2025-12-11",
      endDate: "2025-12-17",
      storeId: "",
      checkId: "",
    },
  );
  assert.equal(
    buildHistoricalChecksDefaultFilters({
      startDate: "2025-12-15",
      endDate: "2025-12-17",
    }).startDate,
    "2025-12-15",
  );
});

test("omits empty optional filters from historical-check requests", () => {
  const path = buildHistoricalChecksListPath({
    filters: {
      ...FILTERS,
      storeId: " ",
      checkId: "",
    },
  });
  const url = new URL(path, "https://example.test");

  assert.equal(url.searchParams.has("storeId"), false);
  assert.equal(url.searchParams.has("checkId"), false);
  assert.equal(url.searchParams.get("limit"), "50");
});

test("builds an unpaginated summary request from the same filters", () => {
  assert.equal(
    HISTORICAL_CHECK_SUMMARY_PATH,
    "/api/dunn/historical-checks/summary",
  );
  const url = new URL(
    buildHistoricalChecksSummaryPath(FILTERS),
    "https://example.test",
  );
  assert.equal(url.searchParams.get("startDate"), "2026-08-01");
  assert.equal(url.searchParams.get("endDate"), "2026-08-07");
  assert.equal(url.searchParams.get("storeId"), "42");
  assert.equal(url.searchParams.get("checkId"), "A/100 2");
  assert.equal(url.searchParams.has("cursor"), false);
  assert.equal(url.searchParams.has("limit"), false);
});

test("uses the immutable internal ID for a receipt-detail request", () => {
  const path = buildHistoricalCheckDetailPath({
    historicalCheckId: "9007199254740993",
  });
  const url = new URL(path, "https://example.test");

  assert.equal(url.pathname, "/api/dunn/historical-checks/9007199254740993");
  assert.equal(url.search, "");
});

test("validates required and ordered business dates before requesting", () => {
  assert.equal(validateHistoricalChecksFilters(FILTERS), null);
  assert.equal(
    validateHistoricalChecksFilters({
      ...FILTERS,
      startDate: "2026-08-08",
    }),
    "Start date cannot be after end date.",
  );
  assert.equal(
    validateHistoricalChecksFilters({ ...FILTERS, endDate: "" }),
    "Choose a valid end date.",
  );
  assert.equal(
    validateHistoricalChecksFilters({
      ...FILTERS,
      startDate: "2026-02-29",
    }),
    "Choose a valid start date.",
  );
  assert.equal(
    validateHistoricalChecksFilters({
      ...FILTERS,
      startDate: "2025-01-01",
      endDate: "2026-01-02",
    }),
    "Date range cannot exceed 366 days.",
  );
});
