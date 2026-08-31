import assert from "node:assert/strict";
import test from "node:test";

import {
  buildResponse,
  dataValidationEndDate,
} from "./rustyDataValidation.service";

test("uses the prior Los Angeles business date", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-08-03T21:00:00Z")),
    "2026-08-02",
  );
});

test("does not advance early in the UTC day", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-08-03T06:30:00Z")),
    "2026-08-01",
  );
});

test("handles month and year boundaries", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-01-01T20:00:00Z")),
    "2025-12-31",
  );
});

test("excludes Toast-only store-days from validation and discloses their totals", () => {
  const report = buildResponse(
    [
      {
        storeId: "0001",
        businessDate: "2026-08-20",
        checkCount: 10,
        checkSalesCents: 10_000,
        itemRows: 20,
        itemCheckCount: 10,
        itemSalesCents: 10_000,
        reconciledItemSalesCents: 10_000,
        excludedGiftCardCents: 0,
        excludedDispatchTipCents: 0,
        materializedAt: "2026-08-21 13:00:00.000",
      },
      {
        storeId: "0002",
        businessDate: "2026-08-20",
        checkCount: 5,
        checkSalesCents: 5_000,
        itemRows: 10,
        itemCheckCount: 5,
        itemSalesCents: 5_000,
        reconciledItemSalesCents: 5_000,
        excludedGiftCardCents: 0,
        excludedDispatchTipCents: 0,
        materializedAt: "2026-08-21 13:00:00.000",
      },
    ],
    [
      {
        storeId: "0001",
        storeName: "Plum Store",
        businessDate: "2026-08-20",
        transactions: 10,
        salesCents: 10_000,
        source: "plum_pos",
      },
      {
        storeId: "0002",
        storeName: "Altametrics Store",
        businessDate: "2026-08-20",
        transactions: 5,
        salesCents: 5_000,
        source: "altametrics",
      },
      {
        storeId: "3959",
        storeName: "Dulles IAD",
        businessDate: "2026-08-20",
        transactions: 24,
        salesCents: 24_000,
        source: "toast_pos",
      },
      {
        storeId: "3959",
        storeName: "Dulles IAD",
        businessDate: "2026-08-21",
        transactions: 0,
        salesCents: 0,
        source: "toast_pos",
      },
    ],
    "2026-08-21",
  );

  assert.equal(report.summary.referenceSalesCents, 15_000);
  assert.equal(report.summary.checks.coveragePct, 100);
  assert.equal(report.summary.checks.accuracyPct, 100);
  assert.equal(report.summary.items.coveragePct, 100);
  assert.equal(report.summary.items.accuracyPct, 100);
  assert.deepEqual(
    report.days.map((day) => day.businessDate),
    ["2026-08-20"],
  );
  assert.equal(report.days[0].reference.netSalesCents, 15_000);
  assert.equal(report.days[0].reference.transactions, 15);
  assert.deepEqual(report.days[0].reference.sources, [
    "altametrics",
    "plum_pos",
  ]);
  assert.deepEqual(
    report.days[0].stores.map((store) => store.storeId),
    ["0001", "0002"],
  );
  assert.deepEqual(report.comparisonScope, {
    includedSources: ["plum_pos", "altametrics"],
    excluded: {
      sources: ["toast_pos"],
      storeDays: 2,
      positiveStoreDays: 1,
      netSalesCents: 24_000,
      transactions: 24,
      firstDate: "2026-08-20",
      lastDate: "2026-08-21",
    },
  });
});

test("returns the five newest business days with adjusted daily metrics", () => {
  const dates = [
    "2026-07-29",
    "2026-07-30",
    "2026-07-31",
    "2026-08-01",
    "2026-08-02",
    "2026-08-03",
  ];
  const neonRows = dates.map((businessDate, index) => ({
    storeId: "0001",
    storeName: "Test Store",
    businessDate,
    transactions: 10 + index,
    salesCents: 10_000 + index,
    source: "plum_pos",
  }));
  const athenaRows = dates.map((businessDate, index) => ({
    storeId: "0001",
    businessDate,
    checkCount: 10 + index,
    checkSalesCents: 10_500 + index,
    itemRows: 20 + index,
    itemCheckCount: 10 + index,
    itemSalesCents: 10_600 + index,
    reconciledItemSalesCents: 10_500 + index,
    excludedGiftCardCents: 495,
    excludedDispatchTipCents: 5,
    materializedAt: "2026-08-04 13:00:00.000",
  }));

  const report = buildResponse(athenaRows, neonRows, "2026-08-03");

  assert.deepEqual(
    report.days.map((day) => day.businessDate),
    ["2026-08-03", "2026-08-02", "2026-08-01", "2026-07-31", "2026-07-30"],
  );
  assert.equal(report.days[0].checks.adjustedSalesCents, 10_005);
  assert.equal(report.days[0].checks.differenceCents, 0);
  assert.equal(report.days[0].items.originalSalesCents, 10_605);
  assert.equal(report.days[0].items.adjustedSalesCents, 10_005);
  assert.equal(report.days[0].items.differenceCents, 0);
  assert.equal(report.days[0].reference.transactions, 15);
  assert.equal(report.days[0].stores[0].storeName, "Test Store");
  assert.equal(report.days[0].stores[0].checks.rowDifference, 0);
});

test("a genuine missing Plum store-day still penalizes accuracy and coverage", () => {
  const report = buildResponse(
    [
      {
        storeId: "0001",
        businessDate: "2026-08-03",
        checkCount: 8,
        checkSalesCents: 8_500,
        itemRows: 16,
        itemCheckCount: 8,
        itemSalesCents: 8_500,
        reconciledItemSalesCents: 8_500,
        excludedGiftCardCents: 500,
        excludedDispatchTipCents: 0,
        materializedAt: "2026-08-04 13:00:00.000",
      },
    ],
    [
      {
        storeId: "0001",
        storeName: "Covered Store",
        businessDate: "2026-08-03",
        transactions: 10,
        salesCents: 10_000,
        source: "plum_pos",
      },
      {
        storeId: "0002",
        storeName: "Missing Store",
        businessDate: "2026-08-03",
        transactions: 4,
        salesCents: 4_000,
        source: "plum_pos",
      },
    ],
    "2026-08-03",
  );

  assert.deepEqual(report.days[0].stores, [
    {
      storeId: "0001",
      storeName: "Covered Store",
      referenceSalesCents: 10_000,
      referenceTransactions: 10,
      checks: {
        adjustedSalesCents: 8_000,
        differenceCents: -2_000,
        historicalRows: 8,
        rowDifference: -2,
        covered: true,
      },
      items: {
        adjustedSalesCents: 8_000,
        differenceCents: -2_000,
        historicalRows: 8,
        rowDifference: -2,
        covered: true,
      },
    },
    {
      storeId: "0002",
      storeName: "Missing Store",
      referenceSalesCents: 4_000,
      referenceTransactions: 4,
      checks: {
        adjustedSalesCents: 0,
        differenceCents: -4_000,
        historicalRows: 0,
        rowDifference: -4,
        covered: false,
      },
      items: {
        adjustedSalesCents: 0,
        differenceCents: -4_000,
        historicalRows: 0,
        rowDifference: -4,
        covered: false,
      },
    },
  ]);
  assert.equal(report.summary.referenceSalesCents, 14_000);
  assert.equal(report.summary.checks.coveragePct, 50);
  assert.equal(report.summary.items.coveragePct, 50);
  assert.ok(
    Math.abs((report.summary.checks.accuracyPct ?? 0) - 57.142857142857146) <
      1e-9,
  );
  assert.ok(
    Math.abs((report.summary.items.accuracyPct ?? 0) - 57.142857142857146) <
      1e-9,
  );
});
