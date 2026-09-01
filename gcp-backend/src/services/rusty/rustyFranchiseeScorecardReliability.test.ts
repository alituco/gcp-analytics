import assert from "node:assert/strict";
import test from "node:test";

import {
  attachCanonicalSalesToLaborEvidence,
  DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY,
  DEFAULT_SCORECARD_LABOR_POLICY,
  evaluateScorecardInvoicePurchases,
  evaluateScorecardLabor,
  type ScorecardLaborDayEvidence,
} from "./rustyFranchiseeScorecardReliability";

function ymd(day: number): string {
  return new Date(Date.UTC(2026, 7, day)).toISOString().slice(0, 10);
}

function laborDays(count: number): ScorecardLaborDayEvidence[] {
  return Array.from({ length: count }, (_, index) => ({
    businessDate: ymd(index + 1),
    salesDollars: 1_000,
    hasLaborRow: true,
    noData: false,
    sourceSystem: "plum_pos",
    verifiedZero: false,
    laborHours: 10,
    laborCost: 200,
  }));
}

function laborEvidenceWithoutSales(day: ScorecardLaborDayEvidence) {
  return {
    businessDate: day.businessDate,
    hasLaborRow: day.hasLaborRow,
    noData: day.noData,
    sourceSystem: day.sourceSystem,
    verifiedZero: day.verifiedZero,
    laborHours: day.laborHours,
    laborCost: day.laborCost,
  };
}

test("labor is complete at the inclusive 95 percent threshold", () => {
  const days = laborDays(20);
  days[4] = {
    ...days[4]!,
    hasLaborRow: false,
    laborHours: null,
    laborCost: null,
  };

  const result = evaluateScorecardLabor(days);

  assert.equal(result.reliability.qualityStatus, "complete");
  assert.equal(result.reliability.coveragePct, 95);
  assert.equal(result.reliability.expectedUnits, 20);
  assert.equal(result.reliability.validUnits, 19);
  assert.equal(result.reliability.missingUnits, 1);
  assert.equal(result.reliability.benchmarkEligible, true);
});

test("labor from 80 through less than 95 percent is partial and suppressed", () => {
  const days = laborDays(20);
  for (const index of [4, 14]) {
    days[index] = {
      ...days[index]!,
      hasLaborRow: false,
      laborHours: null,
      laborCost: null,
    };
  }

  const result = evaluateScorecardLabor(days);

  assert.equal(result.reliability.qualityStatus, "partial");
  assert.equal(result.reliability.coveragePct, 90);
  assert.equal(result.reliability.officialEligible, false);
  assert.equal(result.reliability.rankEligible, false);
});

test("labor below 80 percent is insufficient", () => {
  const days = laborDays(20);
  for (const index of [1, 4, 7, 10, 13]) {
    days[index] = {
      ...days[index]!,
      hasLaborRow: false,
      laborHours: null,
      laborCost: null,
    };
  }

  const result = evaluateScorecardLabor(days);

  assert.equal(result.reliability.qualityStatus, "insufficient");
  assert.equal(result.reliability.coveragePct, 75);
});

test("no-data labor is excluded and labor uses matching-date sales", () => {
  const days = laborDays(5);
  days[2] = {
    ...days[2]!,
    noData: true,
    laborHours: 500,
    laborCost: 50_000,
  };

  const result = evaluateScorecardLabor(days);

  assert.equal(result.laborHours, 40);
  assert.equal(result.laborCost, 800);
  assert.equal(result.matchedSalesDollars, 4_000);
  assert.equal(result.reliability.noDataUnits, 1);
  assert.equal(result.reliability.coveragePct, 80);
  assert.equal(result.reliability.qualityStatus, "partial");
});

test("zero labor on an operating-sales date is suspect and not rankable", () => {
  const days = laborDays(20);
  for (let index = 0; index < days.length; index += 1) {
    days[index] = { ...days[index]!, laborHours: 0, laborCost: 0 };
  }

  const result = evaluateScorecardLabor(days);

  assert.equal(result.reliability.qualityStatus, "suspect_zero");
  assert.equal(result.reliability.valueState, "unverified_zero");
  assert.equal(result.reliability.officialEligible, false);
  assert.equal(result.reliability.rankEligible, false);
});

test("a canonical transaction or gross-only day remains expected when labor is missing", () => {
  const [baseDay] = laborDays(1);
  assert.ok(baseDay);
  const laborEvidence = laborEvidenceWithoutSales(baseDay);
  const evidence = attachCanonicalSalesToLaborEvidence(
    [
      {
        ...laborEvidence,
        hasLaborRow: false,
        laborHours: null,
        laborCost: null,
        sourceSystem: null,
      },
    ],
    new Map([[laborEvidence.businessDate, 0]]),
  );

  const result = evaluateScorecardLabor(evidence);

  assert.equal(result.reliability.expectedUnits, 1);
  assert.equal(result.reliability.validUnits, 0);
  assert.equal(result.reliability.qualityStatus, "missing");
});

test("a positive-labor day without canonical sales remains expected with a zero matched denominator", () => {
  const [baseDay] = laborDays(1);
  assert.ok(baseDay);
  const laborEvidence = laborEvidenceWithoutSales(baseDay);
  const evidence = attachCanonicalSalesToLaborEvidence(
    [laborEvidence],
    new Map(),
  );

  const result = evaluateScorecardLabor(evidence);

  assert.equal(result.reliability.expectedUnits, 1);
  assert.equal(result.reliability.validUnits, 1);
  assert.equal(result.matchedSalesDollars, 0);
  assert.equal(result.laborCost, 200);
});

test("a trailing gap beyond policy is stale", () => {
  const days = laborDays(20);
  for (const index of [17, 18, 19]) {
    days[index] = {
      ...days[index]!,
      hasLaborRow: false,
      laborHours: null,
      laborCost: null,
    };
  }

  const result = evaluateScorecardLabor(days);

  assert.equal(result.reliability.qualityStatus, "stale");
  assert.ok(result.reliability.reasonCodes.includes("LABOR_STALE"));
  assert.ok(result.reliability.reasonCodes.includes("LABOR_CONTIGUOUS_GAP"));
});

test("effective availability overrides otherwise complete labor", () => {
  const result = evaluateScorecardLabor(laborDays(7), {
    ...DEFAULT_SCORECARD_LABOR_POLICY,
    availability: "not_connected",
    expectedSource: null,
    configurationReason: "Labor was disconnected after the POS transition.",
  });

  assert.equal(result.reliability.availability, "not_connected");
  assert.equal(result.reliability.qualityStatus, "not_connected");
  assert.equal(result.reliability.displayEligible, false);
  assert.deepEqual(result.reliability.reasonCodes, ["METRIC_NOT_CONNECTED"]);
});

test("a short scorecard period uses invoice headers from its 13-day lookback", () => {
  const result = evaluateScorecardInvoicePurchases(
    {
      startDate: "2026-08-10",
      endDate: "2026-08-16",
      invoices: [
        {
          invoicePk: "1",
          businessDate: "2026-08-03",
          sourceSystem: "plum_pos",
        },
      ],
      invoicePurchases: 450,
    },
    { ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY, asOfDate: "2026-09-10" },
  );

  assert.equal(result.reliability.qualityStatus, "complete");
  assert.equal(result.reliability.expectedUnits, 7);
  assert.equal(result.reliability.coveredUnits, 7);
  assert.equal(result.reliability.invoiceActivity?.activityWindowDays, 14);
  assert.equal(result.reliability.invoiceActivity?.invoiceCount, 0);
  assert.equal(result.reliability.invoiceActivity?.lookbackInvoiceCount, 1);
});

test("a 15-day invoice activity gap makes the metric partial", () => {
  const result = evaluateScorecardInvoicePurchases(
    {
      startDate: "2026-08-01",
      endDate: "2026-08-30",
      invoices: ["2026-07-19", "2026-08-02", "2026-08-17"].map(
        (businessDate, index) => ({
          invoicePk: String(index + 1),
          businessDate,
          sourceSystem: "plum_pos",
        }),
      ),
      invoicePurchases: 1_000,
    },
    { ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY, asOfDate: "2026-09-10" },
  );

  assert.equal(result.reliability.qualityStatus, "partial");
  assert.equal(result.reliability.officialEligible, false);
  assert.equal(result.reliability.rankEligible, false);
  assert.ok(
    (result.reliability.invoiceActivity?.uncoveredWindows.length ?? 0) > 0,
  );
});

test("invoice activity every 14 days is complete", () => {
  const result = evaluateScorecardInvoicePurchases(
    {
      startDate: "2026-08-01",
      endDate: "2026-08-30",
      invoices: ["2026-07-19", "2026-08-02", "2026-08-16", "2026-08-30"].map(
        (businessDate, index) => ({
          invoicePk: String(index + 1),
          businessDate,
          sourceSystem: "plum_pos",
        }),
      ),
      invoicePurchases: 1_200,
    },
    { ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY, asOfDate: "2026-09-10" },
  );

  assert.equal(result.reliability.qualityStatus, "complete");
  assert.equal(result.reliability.coveragePct, 100);
  assert.equal(result.reliability.rankEligible, true);
});

test("a latest failed extraction keeps business coverage separate but withholds official use", () => {
  const result = evaluateScorecardInvoicePurchases(
    {
      startDate: "2026-08-01",
      endDate: "2026-08-14",
      invoices: [
        {
          invoicePk: "1",
          businessDate: "2026-08-01",
          sourceSystem: "plum_pos",
        },
      ],
      invoicePurchases: 800,
    },
    {
      ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY,
      asOfDate: "2026-08-31",
      observations: [
        {
          storeId: 1,
          metricType: "invoice_purchases",
          outcome: "failed",
          attemptedAt: "2026-08-15T12:00:00.000Z",
          completedAt: "2026-08-15T12:01:00.000Z",
        },
      ],
    },
  );

  assert.equal(result.reliability.qualityStatus, "complete");
  assert.equal(result.reliability.officialEligible, false);
  assert.equal(result.reliability.benchmarkEligible, false);
  assert.ok(
    result.reliability.reasonCodes.includes("LATEST_SOURCE_EXTRACTION_FAILED"),
  );
});

test("no active invoice header is missing, not zero purchases", () => {
  const result = evaluateScorecardInvoicePurchases(
    {
      startDate: "2026-08-10",
      endDate: "2026-08-16",
      invoices: [],
      invoicePurchases: 0,
    },
    { ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY, asOfDate: "2026-09-10" },
  );

  assert.equal(result.reliability.qualityStatus, "missing");
  assert.equal(result.reliability.valueState, "none");
  assert.equal(result.reliability.displayEligible, false);
  assert.equal(result.reliability.rankEligible, false);
});

test("unverified invoice enrollment cannot expose or rank a purchase value", () => {
  const result = evaluateScorecardInvoicePurchases(
    {
      startDate: "2026-08-10",
      endDate: "2026-08-16",
      invoices: [
        {
          invoicePk: "1",
          businessDate: "2026-08-10",
          sourceSystem: "plum_pos",
        },
      ],
      invoicePurchases: 700,
    },
    {
      ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY,
      availability: "unverified",
      configurationReason: "Invoice enrollment requires confirmation.",
      asOfDate: "2026-09-10",
    },
  );

  assert.equal(result.reliability.qualityStatus, "unverified");
  assert.equal(result.reliability.displayEligible, false);
  assert.equal(result.reliability.benchmarkEligible, false);
  assert.equal(result.reliability.valueState, "none");
});
