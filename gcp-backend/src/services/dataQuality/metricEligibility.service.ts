import {
  listInvoiceHeaderEvidence,
  listLaborDailyEvidence,
  listMetricCoverageStores,
  listMetricIngestionObservations,
  listMetricQualityPolicies,
  type MetricObservationRecord,
} from "../../repositories/metricQuality.repo";
import {
  METRIC_AVAILABILITY_STATES,
  METRIC_QUALITY_STATUSES,
  type InvoiceHeaderEvidence,
  type LaborDailyEvidence,
  type MetricAvailability,
  type MetricAvailabilityState,
  type MetricCoverageReport,
  type MetricCoverageSummary,
  type MetricFinalityStatus,
  type MetricIngestionEvidence,
  type MetricQualityPolicy,
  type MetricQualityStatus,
  type MetricReliability,
  type MetricType,
  type MetricValueState,
} from "./metricReliability.types";

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function epochDay(value: string): number {
  if (!YMD_RE.test(value)) {
    throw new Error(`Invalid metric reliability date: ${value}`);
  }
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) {
    throw new Error(`Invalid metric reliability date: ${value}`);
  }
  const normalized = new Date(timestamp).toISOString().slice(0, 10);
  if (normalized !== value) {
    throw new Error(`Invalid metric reliability date: ${value}`);
  }
  return Math.trunc(timestamp / DAY_MS);
}

function dayString(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function addDays(value: string, days: number): string {
  return dayString(epochDay(value) + days);
}

export function invoiceActivityLookbackStartDate(
  startDate: string,
  activityWindowDays: number,
): string {
  if (!Number.isInteger(activityWindowDays) || activityWindowDays < 1) {
    throw new Error("Invoice activity window must be a positive integer");
  }
  return addDays(startDate, -(activityWindowDays - 1));
}

function inclusiveDays(startDate: string, endDate: string): string[] {
  const start = epochDay(startDate);
  const end = epochDay(endDate);
  if (end < start) {
    throw new Error("Metric reliability endDate must be on or after startDate");
  }
  if (end - start > 3_660) {
    throw new Error("Metric reliability ranges cannot exceed 10 years");
  }
  return Array.from({ length: end - start + 1 }, (_, index) =>
    dayString(start + index),
  );
}

function roundPct(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10_000) / 100;
}

function uniqueSorted(values: Array<string | null>): string[] {
  return [
    ...new Set(values.filter((value): value is string => Boolean(value))),
  ].sort();
}

function maxDate(values: string[]): string | null {
  return values.length === 0 ? null : ([...values].sort().at(-1) ?? null);
}

function finalityFor(
  endDate: string,
  asOfDate: string,
  policy: MetricQualityPolicy,
): MetricFinalityStatus {
  return epochDay(endDate) <= epochDay(asOfDate) - policy.finalizationLagDays
    ? "final"
    : "provisional";
}

function ingestionEvidence(
  observations: MetricObservationRecord[],
): MetricIngestionEvidence {
  const sorted = [...observations].sort((a, b) =>
    b.attemptedAt.localeCompare(a.attemptedAt),
  );
  const latest = sorted[0] ?? null;
  const lastSuccess = sorted.find((observation) =>
    ["success_data", "success_empty", "source_no_data"].includes(
      observation.outcome,
    ),
  );
  return {
    latestOutcome: latest?.outcome ?? null,
    latestAttemptedAt: latest?.attemptedAt ?? null,
    lastSuccessfulAt:
      lastSuccess?.completedAt ?? lastSuccess?.attemptedAt ?? null,
    failedAttempts: sorted.filter((entry) => entry.outcome === "failed").length,
  };
}

function unavailableQuality(
  availability: MetricAvailabilityState,
): MetricQualityStatus {
  switch (availability) {
    case "unverified":
      return "unverified";
    case "not_connected":
      return "not_connected";
    case "not_supported":
      return "not_supported";
    case "not_applicable":
      return "not_applicable";
    case "expected":
      return "missing";
  }
}

function unavailableResult(input: {
  metricType: MetricType;
  availability: MetricAvailability;
  policy: MetricQualityPolicy;
  finalityStatus: MetricFinalityStatus;
  observations: MetricObservationRecord[];
}): MetricReliability {
  const evidence = ingestionEvidence(input.observations);
  const reasonCode = input.availability.reasonCode
    ? input.availability.reasonCode.toUpperCase()
    : `METRIC_${input.availability.state.toUpperCase()}`;
  return {
    metricType: input.metricType,
    availability: input.availability.state,
    qualityStatus: unavailableQuality(input.availability.state),
    finalityStatus: input.finalityStatus,
    valueState: "none",
    expectedUnits: 0,
    coveredUnits: 0,
    validUnits: 0,
    missingUnits: 0,
    noDataUnits: 0,
    coveragePct: null,
    thresholdPct: input.policy.completeCoverageRatio * 100,
    expectedSource: input.availability.sourceSystem,
    observedSources: [],
    lastObservedDate: null,
    lastSuccessfulAt: evidence.lastSuccessfulAt,
    freshThroughDate: null,
    policyVersion: input.policy.policyVersion,
    reasonCodes: [reasonCode],
    reason:
      input.availability.reason ??
      `Metric availability is ${input.availability.state.replaceAll("_", " ")}.`,
    displayEligible: false,
    officialEligible: false,
    benchmarkEligible: false,
    rankEligible: false,
    ingestionEvidence: evidence,
  };
}

type LaborEvaluatedDay = LaborDailyEvidence & {
  valid: boolean;
  covered: boolean;
  suspectZero: boolean;
  inconsistent: boolean;
  sourceMismatch: boolean;
};

function evaluateLaborDay(
  day: LaborDailyEvidence,
  expectedSource: string | null,
): LaborEvaluatedDay {
  const hours = day.laborHours;
  const cost = day.laborCost;
  const sourceMismatch =
    day.hasLaborRow &&
    expectedSource !== null &&
    day.sourceSystem !== expectedSource;
  const covered = day.hasLaborRow && !day.noData && !sourceMismatch;
  const bothZero = hours === 0 && cost === 0;
  const verifiedZero = covered && bothZero && day.verifiedZero;
  const suspectZero = covered && bothZero && !day.verifiedZero;
  const positive =
    covered && hours !== null && cost !== null && hours > 0 && cost > 0;
  const inconsistent =
    covered && !bothZero && !positive && (hours !== null || cost !== null);

  return {
    ...day,
    covered,
    sourceMismatch,
    suspectZero,
    inconsistent,
    valid: positive || verifiedZero,
  };
}

function maxInvalidRun(days: LaborEvaluatedDay[]): number {
  let current = 0;
  let maximum = 0;
  for (const day of days) {
    current = day.valid ? 0 : current + 1;
    maximum = Math.max(maximum, current);
  }
  return maximum;
}

export function evaluateLaborReliability(input: {
  availability: MetricAvailability;
  policy: MetricQualityPolicy;
  startDate: string;
  endDate: string;
  asOfDate: string;
  days: LaborDailyEvidence[];
  observations?: MetricObservationRecord[];
}): MetricReliability {
  inclusiveDays(input.startDate, input.endDate);
  const finalityStatus = finalityFor(
    input.endDate,
    input.asOfDate,
    input.policy,
  );
  const observations = input.observations ?? [];
  if (input.availability.state !== "expected") {
    return unavailableResult({
      metricType: "labor",
      availability: input.availability,
      policy: input.policy,
      finalityStatus,
      observations,
    });
  }

  const evaluated = [...input.days]
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate))
    .map((day) => evaluateLaborDay(day, input.availability.sourceSystem));
  const expectedUnits = evaluated.length;
  const coveredUnits = evaluated.filter((day) => day.covered).length;
  const validUnits = evaluated.filter((day) => day.valid).length;
  const noDataUnits = evaluated.filter(
    (day) => day.hasLaborRow && day.noData,
  ).length;
  const missingUnits = expectedUnits - validUnits;
  const coveragePct = roundPct(validUnits, expectedUnits);
  const coverageRatio = expectedUnits === 0 ? 0 : validUnits / expectedUnits;
  const suspectZero = evaluated.some((day) => day.suspectZero);
  const inconsistent = evaluated.some((day) => day.inconsistent);
  const sourceMismatch = evaluated.some((day) => day.sourceMismatch);
  const gap = maxInvalidRun(evaluated);
  const validDates = evaluated
    .filter((day) => day.valid)
    .map((day) => day.businessDate);
  const observedDates = evaluated
    .filter((day) => day.hasLaborRow)
    .map((day) => day.businessDate);
  const freshThroughDate = maxDate(validDates);
  const stale =
    freshThroughDate !== null &&
    epochDay(input.endDate) - epochDay(freshThroughDate) >
      input.policy.freshnessLagDays;

  let qualityStatus: MetricQualityStatus;
  if (suspectZero) {
    qualityStatus = "suspect_zero";
  } else if (validUnits === 0) {
    qualityStatus = "missing";
  } else if (coverageRatio < input.policy.partialCoverageRatio) {
    qualityStatus = "insufficient";
  } else if (stale) {
    qualityStatus = "stale";
  } else if (
    coverageRatio < input.policy.completeCoverageRatio ||
    gap > input.policy.maxContiguousGapDays ||
    inconsistent ||
    sourceMismatch
  ) {
    qualityStatus = "partial";
  } else {
    qualityStatus = "complete";
  }

  const reasonCodes: string[] = [];
  if (expectedUnits === 0) reasonCodes.push("NO_EXPECTED_OPERATING_DAYS");
  if (evaluated.some((day) => !day.hasLaborRow))
    reasonCodes.push("LABOR_ROW_MISSING");
  if (noDataUnits > 0) reasonCodes.push("LABOR_SOURCE_NO_DATA");
  if (sourceMismatch) reasonCodes.push("LABOR_SOURCE_MISMATCH");
  if (suspectZero) reasonCodes.push("LABOR_ZERO_UNVERIFIED");
  if (inconsistent) reasonCodes.push("LABOR_VALUES_INCONSISTENT");
  if (
    coverageRatio >= input.policy.partialCoverageRatio &&
    coverageRatio < input.policy.completeCoverageRatio
  ) {
    reasonCodes.push("LABOR_COVERAGE_BELOW_COMPLETE");
  }
  if (coverageRatio < input.policy.partialCoverageRatio)
    reasonCodes.push("LABOR_COVERAGE_INSUFFICIENT");
  if (gap > input.policy.maxContiguousGapDays)
    reasonCodes.push("LABOR_CONTIGUOUS_GAP");
  if (stale) reasonCodes.push("LABOR_STALE");
  if (finalityStatus === "provisional") reasonCodes.push("PERIOD_PROVISIONAL");

  const evidence = ingestionEvidence(observations);
  if (evidence.latestOutcome === "failed")
    reasonCodes.push("LATEST_SOURCE_EXTRACTION_FAILED");

  const hasPositive = evaluated.some(
    (day) =>
      day.valid && (Number(day.laborHours) > 0 || Number(day.laborCost) > 0),
  );
  const hasVerifiedZero = evaluated.some(
    (day) => day.valid && day.laborHours === 0 && day.laborCost === 0,
  );
  const valueState: MetricValueState = hasPositive
    ? "observed"
    : hasVerifiedZero
      ? "verified_zero"
      : suspectZero
        ? "unverified_zero"
        : "none";
  const officialEligible =
    qualityStatus === "complete" &&
    finalityStatus === "final" &&
    evidence.latestOutcome !== "failed";

  return {
    metricType: "labor",
    availability: input.availability.state,
    qualityStatus,
    finalityStatus,
    valueState,
    expectedUnits,
    coveredUnits,
    validUnits,
    missingUnits,
    noDataUnits,
    maxGapDays: gap,
    coveragePct,
    thresholdPct: input.policy.completeCoverageRatio * 100,
    expectedSource: input.availability.sourceSystem,
    observedSources: uniqueSorted(evaluated.map((day) => day.sourceSystem)),
    lastObservedDate: maxDate(observedDates),
    lastSuccessfulAt: evidence.lastSuccessfulAt,
    freshThroughDate,
    policyVersion: input.policy.policyVersion,
    reasonCodes: uniqueSorted(reasonCodes),
    reason:
      qualityStatus === "complete"
        ? null
        : `Labor reliability is ${qualityStatus.replaceAll("_", " ")} (${validUnits}/${expectedUnits} expected operating days valid).`,
    displayEligible: validUnits > 0,
    officialEligible,
    benchmarkEligible: officialEligible,
    rankEligible: officialEligible,
    ingestionEvidence: evidence,
  };
}

export function evaluateInvoiceReliability(input: {
  availability: MetricAvailability;
  policy: MetricQualityPolicy;
  startDate: string;
  endDate: string;
  asOfDate: string;
  invoices: InvoiceHeaderEvidence[];
  observations?: MetricObservationRecord[];
}): MetricReliability {
  const evaluationDates = inclusiveDays(input.startDate, input.endDate);
  const finalityStatus = finalityFor(
    input.endDate,
    input.asOfDate,
    input.policy,
  );
  const observations = input.observations ?? [];
  const activityWindowDays = input.policy.invoiceActivityWindowDays;
  if (activityWindowDays === null || activityWindowDays < 1) {
    throw new Error("Invoice policy must define invoiceActivityWindowDays");
  }

  const lookbackStartDate = invoiceActivityLookbackStartDate(
    input.startDate,
    activityWindowDays,
  );
  const distinctInvoices = [
    ...new Map(
      input.invoices
        .filter(
          (invoice) =>
            invoice.businessDate >= lookbackStartDate &&
            invoice.businessDate <= input.endDate,
        )
        .map((invoice) => [invoice.invoicePk, invoice]),
    ).values(),
  ];
  const invoiceDates = new Set(
    distinctInvoices.map((invoice) => invoice.businessDate),
  );
  const uncoveredWindows = evaluationDates
    .map((endDate) => ({
      startDate: addDays(endDate, -(activityWindowDays - 1)),
      endDate,
    }))
    .filter((window) => {
      for (
        let day = epochDay(window.startDate);
        day <= epochDay(window.endDate);
        day += 1
      ) {
        if (invoiceDates.has(dayString(day))) return false;
      }
      return true;
    });
  const expectedUnits = evaluationDates.length;
  const coveredUnits = expectedUnits - uncoveredWindows.length;
  const coverageRatio = expectedUnits === 0 ? 0 : coveredUnits / expectedUnits;
  const coveragePct = roundPct(coveredUnits, expectedUnits);
  const periodInvoiceCount = distinctInvoices.filter(
    (invoice) => invoice.businessDate >= input.startDate,
  ).length;
  const lookbackInvoiceCount = distinctInvoices.length - periodInvoiceCount;

  let qualityStatus: MetricQualityStatus;
  if (uncoveredWindows.length === 0) {
    qualityStatus = "complete";
  } else if (distinctInvoices.length === 0) {
    qualityStatus = "missing";
  } else if (coverageRatio < input.policy.partialCoverageRatio) {
    qualityStatus = "insufficient";
  } else {
    qualityStatus = "partial";
  }

  const evidence = ingestionEvidence(observations);
  const reasonCodes: string[] = [];
  if (uncoveredWindows.length > 0)
    reasonCodes.push("INVOICE_ACTIVITY_WINDOW_UNCOVERED");
  if (distinctInvoices.length === 0)
    reasonCodes.push("NO_QUALIFYING_INVOICE_IN_LOOKBACK");
  if (evidence.latestOutcome === "failed")
    reasonCodes.push("LATEST_SOURCE_EXTRACTION_FAILED");
  if (finalityStatus === "provisional") reasonCodes.push("PERIOD_PROVISIONAL");

  if (input.availability.state !== "expected") {
    return {
      ...unavailableResult({
        metricType: "invoice_purchases",
        availability: input.availability,
        policy: input.policy,
        finalityStatus,
        observations,
      }),
      observedSources: uniqueSorted(
        distinctInvoices.map((invoice) => invoice.sourceSystem),
      ),
      lastObservedDate: maxDate(
        distinctInvoices.map((invoice) => invoice.businessDate),
      ),
      invoiceActivity: {
        activityWindowDays,
        invoiceCount: periodInvoiceCount,
        lookbackInvoiceCount,
        evaluatedWindowCount: expectedUnits,
        coveredWindowCount: coveredUnits,
        uncoveredWindows,
      },
    };
  }

  const officialEligible =
    qualityStatus === "complete" &&
    finalityStatus === "final" &&
    evidence.latestOutcome !== "failed";
  const lastInvoiceDate = maxDate(
    distinctInvoices.map((invoice) => invoice.businessDate),
  );
  const coveredDates = evaluationDates.filter(
    (date) => !uncoveredWindows.some((window) => window.endDate === date),
  );
  return {
    metricType: "invoice_purchases",
    availability: input.availability.state,
    qualityStatus,
    finalityStatus,
    valueState: distinctInvoices.length > 0 ? "observed" : "none",
    expectedUnits,
    coveredUnits,
    validUnits: coveredUnits,
    missingUnits: uncoveredWindows.length,
    noDataUnits: 0,
    coveragePct,
    thresholdPct: 100,
    expectedSource: input.availability.sourceSystem,
    observedSources: uniqueSorted(
      distinctInvoices.map((invoice) => invoice.sourceSystem),
    ),
    lastObservedDate: lastInvoiceDate,
    lastSuccessfulAt: evidence.lastSuccessfulAt,
    freshThroughDate: maxDate(coveredDates),
    policyVersion: input.policy.policyVersion,
    reasonCodes: uniqueSorted(reasonCodes),
    reason:
      qualityStatus === "complete"
        ? null
        : `${uncoveredWindows.length} rolling ${activityWindowDays}-day invoice activity window(s) have no qualifying invoice.`,
    displayEligible: distinctInvoices.length > 0,
    officialEligible,
    benchmarkEligible: officialEligible,
    rankEligible: officialEligible,
    ingestionEvidence: evidence,
    invoiceActivity: {
      activityWindowDays,
      invoiceCount: periodInvoiceCount,
      lookbackInvoiceCount,
      evaluatedWindowCount: expectedUnits,
      coveredWindowCount: coveredUnits,
      uncoveredWindows,
    },
  };
}

function blankAvailability(
  metricType: MetricType,
  startDate: string,
): MetricAvailability {
  return {
    state: "unverified",
    sourceSystem: null,
    effectiveStartDate: startDate,
    effectiveEndDate: null,
    reasonCode: "metric_source_configuration_missing",
    reason: `No ${metricType.replaceAll("_", " ")} source configuration exists for this store.`,
  };
}

function buildSummary(metrics: MetricReliability[]): MetricCoverageSummary {
  const byAvailability = Object.fromEntries(
    METRIC_AVAILABILITY_STATES.map((state) => [state, 0]),
  ) as Record<MetricAvailabilityState, number>;
  const byQualityStatus = Object.fromEntries(
    METRIC_QUALITY_STATUSES.map((status) => [status, 0]),
  ) as Record<MetricQualityStatus, number>;
  for (const metric of metrics) {
    byAvailability[metric.availability] += 1;
    byQualityStatus[metric.qualityStatus] += 1;
  }
  return {
    totalStores: metrics.length,
    expectedStores: byAvailability.expected,
    officialEligibleStores: metrics.filter((metric) => metric.officialEligible)
      .length,
    benchmarkEligibleStores: metrics.filter(
      (metric) => metric.benchmarkEligible,
    ).length,
    rankEligibleStores: metrics.filter((metric) => metric.rankEligible).length,
    byAvailability,
    byQualityStatus,
  };
}

export async function getMetricCoverage(input: {
  brandKey: "rusty_taco" | "dunn_brothers";
  startDate: string;
  endDate: string;
  storeIdNums?: number[];
  asOfDate?: string;
}): Promise<MetricCoverageReport> {
  inclusiveDays(input.startDate, input.endDate);
  const asOfDate = input.asOfDate ?? new Date().toISOString().slice(0, 10);
  epochDay(asOfDate);

  const [policies, records] = await Promise.all([
    listMetricQualityPolicies({
      brandKey: input.brandKey,
      effectiveDate: input.endDate,
    }),
    listMetricCoverageStores({
      brandKey: input.brandKey,
      effectiveDate: input.endDate,
      storeIdNums: input.storeIdNums,
    }),
  ]);
  const laborPolicy = policies.find((policy) => policy.metricType === "labor");
  const invoicePolicy = policies.find(
    (policy) => policy.metricType === "invoice_purchases",
  );
  if (!laborPolicy || !invoicePolicy) {
    throw new Error(
      `Missing active metric quality policy for ${input.brandKey} on ${input.endDate}`,
    );
  }

  const stores = new Map<
    number,
    {
      storeId: number;
      storeKey: string;
      storeIdNum: number | null;
      storeName: string;
      availability: Partial<Record<MetricType, MetricAvailability>>;
    }
  >();
  for (const record of records) {
    const store = stores.get(record.storeId) ?? {
      storeId: record.storeId,
      storeKey: record.storeKey,
      storeIdNum: record.storeIdNum,
      storeName: record.storeName,
      availability: {},
    };
    store.availability[record.metricType] = record.availability;
    stores.set(record.storeId, store);
  }

  const storeIds = [...stores.keys()];
  if (invoicePolicy.invoiceActivityWindowDays === null) {
    throw new Error("Invoice policy must define invoiceActivityWindowDays");
  }
  const invoiceLookbackStart = invoiceActivityLookbackStartDate(
    input.startDate,
    invoicePolicy.invoiceActivityWindowDays,
  );
  const [laborByStore, invoicesByStore, observationsByStore] =
    storeIds.length === 0
      ? [
          new Map<number, LaborDailyEvidence[]>(),
          new Map<number, InvoiceHeaderEvidence[]>(),
          new Map<number, MetricObservationRecord[]>(),
        ]
      : await Promise.all([
          listLaborDailyEvidence({
            brandKey: input.brandKey,
            startDate: input.startDate,
            endDate: input.endDate,
            storeIds,
          }),
          listInvoiceHeaderEvidence({
            brandKey: input.brandKey,
            startDate: invoiceLookbackStart,
            endDate: input.endDate,
            storeIds,
          }),
          listMetricIngestionObservations({
            brandKey: input.brandKey,
            startDate: invoiceLookbackStart,
            endDate: input.endDate,
            storeIds,
          }),
        ]);

  const coverageStores = [...stores.values()].map((store) => {
    const observations = observationsByStore.get(store.storeId) ?? [];
    const labor = evaluateLaborReliability({
      availability:
        store.availability.labor ?? blankAvailability("labor", input.startDate),
      policy: laborPolicy,
      startDate: input.startDate,
      endDate: input.endDate,
      asOfDate,
      days: laborByStore.get(store.storeId) ?? [],
      observations: observations.filter(
        (observation) => observation.metricType === "labor",
      ),
    });
    const invoicePurchases = evaluateInvoiceReliability({
      availability:
        store.availability.invoice_purchases ??
        blankAvailability("invoice_purchases", input.startDate),
      policy: invoicePolicy,
      startDate: input.startDate,
      endDate: input.endDate,
      asOfDate,
      invoices: invoicesByStore.get(store.storeId) ?? [],
      observations: observations.filter(
        (observation) => observation.metricType === "invoice_purchases",
      ),
    });
    return {
      storeId: store.storeId,
      storeIdNum: store.storeIdNum,
      storeKey: store.storeKey,
      storeName: store.storeName,
      labor,
      invoicePurchases,
    };
  });

  return {
    brandKey: input.brandKey,
    generatedAtUtc: new Date().toISOString(),
    range: {
      startDate: input.startDate,
      endDate: input.endDate,
      asOfDate,
    },
    policies: {
      labor: laborPolicy,
      invoicePurchases: invoicePolicy,
    },
    summary: {
      labor: buildSummary(coverageStores.map((store) => store.labor)),
      invoicePurchases: buildSummary(
        coverageStores.map((store) => store.invoicePurchases),
      ),
    },
    stores: coverageStores,
  };
}

export const metricEligibilityTestUtils = {
  addDays,
  inclusiveDays,
};
