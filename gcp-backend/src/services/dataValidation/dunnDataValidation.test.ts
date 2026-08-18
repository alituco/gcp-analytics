import assert from "node:assert/strict";
import test from "node:test";

import { buildDunnDataValidationQuery } from "./dunnDataValidation.query";
import {
  buildDunnDataValidationResponse,
  dunnDataValidationEndDate,
  mergeDunnValidationStoreDays,
  type DunnCanonicalStoreDay,
  type DunnNeonStoreDay,
  type DunnSilverStoreDay,
} from "./dunnDataValidation.service";

function canonicalRow(
  input: Partial<DunnCanonicalStoreDay> &
    Pick<DunnCanonicalStoreDay, "storeId" | "businessDate">,
): DunnCanonicalStoreDay {
  return {
    storeName: `Store ${input.storeId}`,
    controlAvailable: true,
    requiredSourceDataset: "qu_legacy",
    authorityReason: "Business date precedes the Plum handoff.",
    sourceStoreDayPresent: true,
    expectedTransactions: 10,
    expectedSalesCents: 10_000,
    expectedSalesSource: "plum_daily_scrape",
    expectedTransactionsSource: "plum_daily_scrape",
    actualTransactions: 10,
    actualSalesCents: 10_000,
    rawSalesCents: 10_000,
    sourceCheckRows: 10,
    nonReportingCheckRows: 0,
    latestIngestedAt: "2026-01-21 10:00:00.000",
    transactionDifference: 0,
    salesDifferenceCents: 0,
    rawSalesDifferenceCents: 0,
    salesToleranceCents: 100,
    qualityStatus: "healthy",
    materializedAt: "2026-08-14 20:00:00.000",
    ...input,
  };
}

test("Dunn validation ends on the prior Los Angeles business date", () => {
  assert.equal(
    dunnDataValidationEndDate(new Date("2026-08-13T21:00:00Z")),
    "2026-08-12",
  );
  assert.equal(
    dunnDataValidationEndDate(new Date("2026-08-13T06:30:00Z")),
    "2026-08-11",
  );
});

test("Dunn query reads only required rows from physical Silver validation", () => {
  const sql = buildDunnDataValidationQuery({
    startDate: "2025-01-01",
    endDate: "2026-01-31",
  });
  assert.match(sql, /gcp_silver\.dunn_check_validation_store_day_v1/);
  assert.match(sql, /WHERE is_required_source/);
  assert.match(sql, /required_source_dataset/);
  assert.match(sql, /actual_net_sales_cents/);
  assert.doesNotMatch(sql, /expected_net_sales_cents/);
  assert.doesNotMatch(sql, /dunn_checks_combined_latest/);
  assert.doesNotMatch(sql, /plum_items_latest/);
  assert.throws(() =>
    buildDunnDataValidationQuery({
      startDate: "2025-01-01' OR true",
      endDate: "2026-01-31",
    }),
  );
});

function silverRow(
  input: Partial<DunnSilverStoreDay> &
    Pick<DunnSilverStoreDay, "storeId" | "businessDate">,
): DunnSilverStoreDay {
  return {
    storeName: `Store ${input.storeId}`,
    requiredSourceDataset: "anyconnector_webhook",
    authorityReason: "Business date is in the AnyConnector webhook window.",
    sourceStoreDayPresent: true,
    actualTransactions: 10,
    actualSalesCents: 10_000,
    rawSalesCents: 10_500,
    sourceCheckRows: 10,
    nonReportingCheckRows: 0,
    latestIngestedAt: "2026-08-13 10:00:00.000",
    materializedAt: "2026-08-13 11:00:00.000",
    ...input,
  };
}

function neonRow(
  input: Partial<DunnNeonStoreDay> &
    Pick<DunnNeonStoreDay, "storeId" | "businessDate">,
): DunnNeonStoreDay {
  return {
    storeName: `Store ${input.storeId}`,
    expectedTransactions: 10,
    expectedSalesCents: 10_000,
    expectedSalesSource: "plum_daily_scrape",
    expectedTransactionsSource: "plum_daily_scrape",
    plumStartDate: "2025-11-01",
    transitionEvidence: "validated_transition",
    ...input,
  };
}

test("merges physical Silver results with live Neon controls", () => {
  const rows = mergeDunnValidationStoreDays(
    [silverRow({ storeId: "006", businessDate: "2026-08-12" })],
    [neonRow({ storeId: "6", businessDate: "2026-08-12" })],
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0].storeId, "6");
  assert.equal(rows[0].controlAvailable, true);
  assert.equal(rows[0].qualityStatus, "healthy");
  assert.equal(rows[0].salesDifferenceCents, 0);
  assert.equal(rows[0].rawSalesDifferenceCents, 500);
});

test("surfaces control-only and Silver-only store-days without cross-source fallback", () => {
  const rows = mergeDunnValidationStoreDays(
    [silverRow({ storeId: "7", businessDate: "2026-08-12" })],
    [
      neonRow({
        storeId: "23",
        businessDate: "2025-10-01",
        plumStartDate: "2025-10-18",
      }),
    ],
  );

  const controlOnly = rows.find((row) => row.storeId === "23");
  assert.equal(controlOnly?.requiredSourceDataset, "qu_legacy");
  assert.equal(controlOnly?.sourceStoreDayPresent, false);
  assert.equal(controlOnly?.qualityStatus, "missing");

  const silverOnly = rows.find((row) => row.storeId === "7");
  assert.equal(silverOnly?.controlAvailable, false);
  assert.equal(silverOnly?.qualityStatus, "review_required");
  assert.equal(silverOnly?.salesDifferenceCents, null);
});

test("includes January 2025 QU rows in canonical accuracy", () => {
  const businessDate = "2025-01-10";
  const report = buildDunnDataValidationResponse(
    [canonicalRow({ storeId: "6", businessDate })],
    "2025-01-11",
    new Date("2025-01-12T12:00:00Z"),
  );

  assert.equal(report.range.startDate, "2025-01-01");
  assert.equal(report.summary.controlStoreDays, 1);
  assert.equal(report.summary.canonicalStoreDays, 1);
  assert.equal(report.summary.controlSalesCents, 10_000);
  assert.equal(report.summary.canonicalSalesCents, 10_000);
  assert.equal(report.summary.salesAccuracyPct, 100);
  assert.deepEqual(report.summary.sourceDatasets, ["qu_legacy"]);
  assert.equal(report.status, "healthy");
  assert.equal(
    report.months.find((month) => month.month === "2025-01")?.status,
    "healthy",
  );
});

test("uses adjusted canonical sales while retaining raw lineage", () => {
  const businessDate = "2026-07-20";
  const report = buildDunnDataValidationResponse(
    [
      canonicalRow({
        storeId: "1",
        businessDate,
        requiredSourceDataset: "anyconnector_webhook",
        rawSalesCents: 11_500,
        actualSalesCents: 10_000,
        rawSalesDifferenceCents: 1_500,
      }),
    ],
    "2026-07-21",
  );

  assert.equal(report.summary.rawCanonicalSalesCents, 11_500);
  assert.equal(report.summary.reportingAdjustmentCents, 1_500);
  assert.equal(report.summary.canonicalSalesCents, 10_000);
  assert.equal(report.summary.salesDifferenceCents, 0);
  assert.equal(report.summary.salesAccuracyPct, 100);

  const store = report.days
    .find((day) => day.businessDate === businessDate)
    ?.stores.at(0);
  assert.equal(store?.rawCanonicalSalesCents, 11_500);
  assert.equal(store?.reportingAdjustmentCents, 1_500);
  assert.equal(store?.canonicalSalesCents, 10_000);
});

test("reports authoritative missing rows without falling back", () => {
  const businessDate = "2025-11-07";
  const report = buildDunnDataValidationResponse(
    [
      canonicalRow({
        storeId: "7",
        businessDate,
        requiredSourceDataset: "plum_historical_tlog",
      }),
      canonicalRow({
        storeId: "23",
        businessDate,
        requiredSourceDataset: "plum_historical_tlog",
        sourceStoreDayPresent: false,
        expectedTransactions: 5,
        expectedSalesCents: 5_000,
        actualTransactions: null,
        actualSalesCents: null,
        rawSalesCents: null,
        sourceCheckRows: 0,
        latestIngestedAt: null,
        transactionDifference: null,
        salesDifferenceCents: null,
        rawSalesDifferenceCents: null,
        qualityStatus: "missing",
      }),
    ],
    "2025-11-08",
  );

  assert.equal(report.summary.positiveControlStoreDays, 2);
  assert.equal(report.summary.coveredPositiveStoreDays, 1);
  assert.equal(report.summary.missingCanonicalStoreDays, 1);
  assert.equal(report.summary.coveragePct, 50);
  assert.equal(report.summary.controlSalesCents, 15_000);
  assert.equal(report.summary.canonicalSalesCents, 10_000);
  assert.equal(report.status, "missing");
  const missingStore = report.days
    .find((day) => day.businessDate === businessDate)
    ?.stores.find((store) => store.storeId === "23");
  assert.equal(missingStore?.canonicalAvailable, false);
  assert.equal(missingStore?.canonicalSalesCents, null);
  assert.equal(missingStore?.sourceDataset, "plum_historical_tlog");
});

test("returns five recent dates and marks the latest materialized date pending", () => {
  const endDate = "2026-08-12";
  const report = buildDunnDataValidationResponse(
    [canonicalRow({ storeId: "1", businessDate: endDate })],
    endDate,
  );

  assert.deepEqual(
    report.days.map((day) => day.businessDate),
    ["2026-08-12", "2026-08-11", "2026-08-10", "2026-08-09", "2026-08-08"],
  );
  assert.equal(report.days[0].status, "pending");
  assert.equal(report.days[0].stores[0].status, "pending");
});

test("marks a Silver snapshot stale when it is behind the T-1 target", () => {
  const report = buildDunnDataValidationResponse(
    [canonicalRow({ storeId: "1", businessDate: "2026-08-12" })],
    "2026-08-12",
    new Date("2026-08-14T12:00:00Z"),
    "2026-08-13",
  );

  assert.equal(report.freshness.materializedThroughDate, "2026-08-12");
  assert.equal(report.freshness.stale, true);
  assert.match(report.statusDetail, /behind T-1/);
});
