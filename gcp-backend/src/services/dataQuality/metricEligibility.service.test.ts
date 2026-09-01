import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateInvoiceReliability,
  evaluateLaborReliability,
  invoiceActivityLookbackStartDate,
} from "./metricEligibility.service";
import type {
  LaborDailyEvidence,
  MetricAvailability,
  MetricQualityPolicy,
} from "./metricReliability.types";

const expectedAvailability: MetricAvailability = {
  state: "expected",
  sourceSystem: "plum_pos",
  effectiveStartDate: "2025-01-01",
  effectiveEndDate: null,
  reasonCode: null,
  reason: null,
};

function policy(
  metricType: "labor" | "invoice_purchases",
): MetricQualityPolicy {
  return {
    brandKey: "rusty_taco",
    metricType,
    policyVersion: "v1",
    effectiveStartDate: "2025-01-01",
    effectiveEndDate: null,
    completeCoverageRatio: 0.95,
    partialCoverageRatio: 0.8,
    freshnessLagDays: 2,
    maxContiguousGapDays: 2,
    minimumPeerStores: 5,
    minimumQuartileStores: 8,
    invoiceActivityWindowDays: metricType === "invoice_purchases" ? 14 : null,
    finalizationLagDays: metricType === "invoice_purchases" ? 5 : 0,
  };
}

function ymd(day: number): string {
  return `2026-08-${String(day).padStart(2, "0")}`;
}

function laborDay(
  day: number,
  overrides: Partial<LaborDailyEvidence> = {},
): LaborDailyEvidence {
  return {
    businessDate: ymd(day),
    laborHours: 10,
    laborCost: 200,
    noData: false,
    sourceSystem: "plum_pos",
    hasLaborRow: true,
    verifiedZero: false,
    ...overrides,
  };
}

test("invoice evidence and extraction health share the policy lookback", () => {
  assert.equal(
    invoiceActivityLookbackStartDate("2026-08-01", 14),
    "2026-07-19",
  );
  assert.throws(
    () => invoiceActivityLookbackStartDate("2026-08-01", 0),
    /positive integer/,
  );
});

test("labor is complete at the 95 percent boundary", () => {
  const days = Array.from({ length: 20 }, (_, index) => laborDay(index + 1));
  days[0] = laborDay(1, {
    laborHours: null,
    laborCost: null,
    hasLaborRow: false,
    sourceSystem: null,
  });

  const result = evaluateLaborReliability({
    availability: expectedAvailability,
    policy: policy("labor"),
    startDate: "2026-08-01",
    endDate: "2026-08-20",
    asOfDate: "2026-08-20",
    days,
  });

  assert.equal(result.coveragePct, 95);
  assert.equal(result.qualityStatus, "complete");
  assert.equal(result.officialEligible, true);
});

test("labor is partial from 80 through below 95 percent", () => {
  const days = Array.from({ length: 20 }, (_, index) =>
    laborDay(index + 1, index < 2 ? { noData: true } : {}),
  );

  const result = evaluateLaborReliability({
    availability: expectedAvailability,
    policy: policy("labor"),
    startDate: "2026-08-01",
    endDate: "2026-08-20",
    asOfDate: "2026-08-20",
    days,
  });

  assert.equal(result.coveragePct, 90);
  assert.equal(result.qualityStatus, "partial");
  assert.equal(result.rankEligible, false);
  assert.ok(result.reasonCodes.includes("LABOR_SOURCE_NO_DATA"));
});

test("labor below 80 percent is insufficient", () => {
  const days = Array.from({ length: 20 }, (_, index) =>
    laborDay(index + 1, index < 5 ? { noData: true } : {}),
  );

  const result = evaluateLaborReliability({
    availability: expectedAvailability,
    policy: policy("labor"),
    startDate: "2026-08-01",
    endDate: "2026-08-20",
    asOfDate: "2026-08-20",
    days,
  });

  assert.equal(result.coveragePct, 75);
  assert.equal(result.qualityStatus, "insufficient");
});

test("unverified zero labor is distinct from missing and verified zero", () => {
  const suspect = evaluateLaborReliability({
    availability: expectedAvailability,
    policy: policy("labor"),
    startDate: "2026-08-01",
    endDate: "2026-08-01",
    asOfDate: "2026-08-01",
    days: [laborDay(1, { laborHours: 0, laborCost: 0 })],
  });
  const verified = evaluateLaborReliability({
    availability: expectedAvailability,
    policy: policy("labor"),
    startDate: "2026-08-01",
    endDate: "2026-08-01",
    asOfDate: "2026-08-01",
    days: [laborDay(1, { laborHours: 0, laborCost: 0, verifiedZero: true })],
  });

  assert.equal(suspect.qualityStatus, "suspect_zero");
  assert.equal(suspect.valueState, "unverified_zero");
  assert.equal(suspect.validUnits, 0);
  assert.equal(verified.qualityStatus, "complete");
  assert.equal(verified.valueState, "verified_zero");
  assert.equal(verified.validUnits, 1);
});

test("a short range uses invoice activity from the preceding week", () => {
  const result = evaluateInvoiceReliability({
    availability: expectedAvailability,
    policy: policy("invoice_purchases"),
    startDate: "2026-08-10",
    endDate: "2026-08-12",
    asOfDate: "2026-08-20",
    invoices: [
      {
        invoicePk: "100",
        businessDate: "2026-07-31",
        sourceSystem: "plum_pos",
      },
    ],
  });

  assert.equal(result.qualityStatus, "complete");
  assert.equal(result.invoiceActivity?.invoiceCount, 0);
  assert.equal(result.invoiceActivity?.lookbackInvoiceCount, 1);
  assert.equal(result.invoiceActivity?.coveredWindowCount, 3);
  assert.deepEqual(result.invoiceActivity?.uncoveredWindows, []);
});

test("the rolling invoice window is inclusive and catches the day-14 expiry", () => {
  const withoutReplacement = evaluateInvoiceReliability({
    availability: expectedAvailability,
    policy: policy("invoice_purchases"),
    startDate: "2026-08-01",
    endDate: "2026-08-15",
    asOfDate: "2026-08-25",
    invoices: [
      {
        invoicePk: "100",
        businessDate: "2026-08-01",
        sourceSystem: "plum_pos",
      },
    ],
  });
  const withReplacement = evaluateInvoiceReliability({
    availability: expectedAvailability,
    policy: policy("invoice_purchases"),
    startDate: "2026-08-01",
    endDate: "2026-08-15",
    asOfDate: "2026-08-25",
    invoices: [
      {
        invoicePk: "100",
        businessDate: "2026-08-01",
        sourceSystem: "plum_pos",
      },
      {
        invoicePk: "101",
        businessDate: "2026-08-15",
        sourceSystem: "plum_pos",
      },
    ],
  });

  assert.equal(withoutReplacement.qualityStatus, "partial");
  assert.deepEqual(withoutReplacement.invoiceActivity?.uncoveredWindows, [
    { startDate: "2026-08-02", endDate: "2026-08-15" },
  ]);
  assert.equal(withReplacement.qualityStatus, "complete");
});

test("failed extraction remains separate evidence from invoice completeness", () => {
  const result = evaluateInvoiceReliability({
    availability: expectedAvailability,
    policy: policy("invoice_purchases"),
    startDate: "2026-08-10",
    endDate: "2026-08-12",
    asOfDate: "2026-08-20",
    invoices: [
      {
        invoicePk: "100",
        businessDate: "2026-08-10",
        sourceSystem: "plum_pos",
      },
    ],
    observations: [
      {
        storeId: 1,
        metricType: "invoice_purchases",
        outcome: "failed",
        attemptedAt: "2026-08-13T10:00:00.000Z",
        completedAt: "2026-08-13T10:01:00.000Z",
      },
    ],
  });

  assert.equal(result.qualityStatus, "complete");
  assert.equal(result.officialEligible, false);
  assert.equal(result.ingestionEvidence.latestOutcome, "failed");
  assert.ok(result.reasonCodes.includes("LATEST_SOURCE_EXTRACTION_FAILED"));
});

test("unsupported availability never becomes missing or zero", () => {
  const result = evaluateInvoiceReliability({
    availability: {
      ...expectedAvailability,
      state: "not_supported",
      sourceSystem: null,
      reason: "Dunn invoices are not ingested.",
    },
    policy: {
      ...policy("invoice_purchases"),
      brandKey: "dunn_brothers",
    },
    startDate: "2026-08-01",
    endDate: "2026-08-14",
    asOfDate: "2026-08-31",
    invoices: [],
  });

  assert.equal(result.qualityStatus, "not_supported");
  assert.equal(result.valueState, "none");
  assert.equal(result.displayEligible, false);
});
