import {
  evaluateInvoiceReliability,
  evaluateLaborReliability,
} from "../dataQuality/metricEligibility.service";
import type { MetricObservationRecord } from "../../repositories/metricQuality.repo";
import type {
  InvoiceHeaderEvidence,
  LaborDailyEvidence,
  MetricAvailability,
  MetricAvailabilityState,
  MetricQualityPolicy,
  MetricReliability,
} from "../dataQuality/metricReliability.types";

export type ScorecardMetricAvailability = MetricAvailabilityState;
export type ScorecardMetricReliability = MetricReliability;

export type ScorecardLaborDayEvidence = LaborDailyEvidence & {
  salesDollars: number;
};

export type ScorecardLaborMetric = {
  laborHours: number;
  laborCost: number;
  matchedSalesDollars: number;
  minimumPeerStores: number;
  minimumQuartileStores: number;
  reliability: MetricReliability;
};

/**
 * Adds the canonical same-day sales denominator without changing which days
 * the shared operating-day evaluator selected. A positive-labor day with no
 * canonical sales row remains expected and receives a zero denominator rather
 * than disappearing from coverage.
 */
export function attachCanonicalSalesToLaborEvidence(
  evidence: LaborDailyEvidence[],
  netSalesByDate: ReadonlyMap<string, number>,
): ScorecardLaborDayEvidence[] {
  return evidence.map((day) => ({
    ...day,
    salesDollars: netSalesByDate.get(day.businessDate) ?? 0,
  }));
}

export type ScorecardInvoicePurchasesMetric = {
  invoicePurchases: number;
  minimumPeerStores: number;
  minimumQuartileStores: number;
  reliability: MetricReliability;
};

type ScorecardMetricPolicyContext = {
  availability: MetricAvailabilityState;
  expectedSource: string | null;
  policyVersion: string;
  configurationReason: string | null;
  configurationReasonCode?: string | null;
  startDate?: string;
  endDate?: string;
  asOfDate?: string;
  minimumPeerStores: number;
  minimumQuartileStores: number;
  observations?: MetricObservationRecord[];
};

export type ScorecardLaborPolicy = ScorecardMetricPolicyContext & {
  completeCoveragePct: number;
  partialCoveragePct: number;
  freshnessLagDays: number;
  maxContiguousGapDays: number;
};

export type ScorecardInvoicePurchasesPolicy = ScorecardMetricPolicyContext & {
  completeCoveragePct: number;
  partialCoveragePct: number;
  invoiceActivityWindowDays: number;
  finalizationLagDays: number;
};

const DEFAULT_POLICY_VERSION = "scorecard-metric-reliability-v1";

export const DEFAULT_SCORECARD_LABOR_POLICY: ScorecardLaborPolicy = {
  availability: "expected",
  expectedSource: "plum_pos",
  policyVersion: DEFAULT_POLICY_VERSION,
  configurationReason: null,
  configurationReasonCode: null,
  completeCoveragePct: 95,
  partialCoveragePct: 80,
  freshnessLagDays: 2,
  maxContiguousGapDays: 2,
  minimumPeerStores: 5,
  minimumQuartileStores: 8,
};

export const DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY: ScorecardInvoicePurchasesPolicy =
  {
    availability: "expected",
    expectedSource: "plum_pos",
    policyVersion: DEFAULT_POLICY_VERSION,
    configurationReason: null,
    configurationReasonCode: null,
    completeCoveragePct: 95,
    partialCoveragePct: 80,
    invoiceActivityWindowDays: 14,
    finalizationLagDays: 5,
    minimumPeerStores: 5,
    minimumQuartileStores: 8,
  };

function dateBounds(
  dates: string[],
  policy: ScorecardMetricPolicyContext,
): { startDate: string; endDate: string; asOfDate: string } {
  const sorted = [...dates].sort();
  const startDate = policy.startDate ?? sorted[0] ?? "1970-01-01";
  const endDate = policy.endDate ?? sorted.at(-1) ?? startDate;
  return {
    startDate,
    endDate,
    asOfDate: policy.asOfDate ?? endDate,
  };
}

function availability(
  policy: ScorecardMetricPolicyContext,
  effectiveStartDate: string,
): MetricAvailability {
  return {
    state: policy.availability,
    sourceSystem: policy.expectedSource,
    effectiveStartDate,
    effectiveEndDate: null,
    reasonCode: policy.configurationReasonCode ?? null,
    reason: policy.configurationReason,
  };
}

function laborPolicy(policy: ScorecardLaborPolicy): MetricQualityPolicy {
  return {
    brandKey: "rusty_taco",
    metricType: "labor",
    policyVersion: policy.policyVersion,
    effectiveStartDate: policy.startDate ?? "1970-01-01",
    effectiveEndDate: null,
    completeCoverageRatio: policy.completeCoveragePct / 100,
    partialCoverageRatio: policy.partialCoveragePct / 100,
    freshnessLagDays: policy.freshnessLagDays,
    maxContiguousGapDays: policy.maxContiguousGapDays,
    minimumPeerStores: policy.minimumPeerStores,
    minimumQuartileStores: policy.minimumQuartileStores,
    invoiceActivityWindowDays: null,
    finalizationLagDays: 0,
  };
}

function invoicePolicy(
  policy: ScorecardInvoicePurchasesPolicy,
): MetricQualityPolicy {
  return {
    brandKey: "rusty_taco",
    metricType: "invoice_purchases",
    policyVersion: policy.policyVersion,
    effectiveStartDate: policy.startDate ?? "1970-01-01",
    effectiveEndDate: null,
    completeCoverageRatio: policy.completeCoveragePct / 100,
    partialCoverageRatio: policy.partialCoveragePct / 100,
    freshnessLagDays: 0,
    maxContiguousGapDays: 0,
    minimumPeerStores: policy.minimumPeerStores,
    minimumQuartileStores: policy.minimumQuartileStores,
    invoiceActivityWindowDays: policy.invoiceActivityWindowDays,
    finalizationLagDays: policy.finalizationLagDays,
  };
}

function isMatchedLaborDay(
  day: ScorecardLaborDayEvidence,
  expectedSource: string | null,
): boolean {
  if (!day.hasLaborRow || day.noData) return false;
  if (expectedSource !== null && day.sourceSystem !== expectedSource) {
    return false;
  }
  const bothPositive =
    day.laborHours !== null &&
    day.laborHours > 0 &&
    day.laborCost !== null &&
    day.laborCost > 0;
  const verifiedZero =
    day.verifiedZero && day.laborHours === 0 && day.laborCost === 0;
  return bothPositive || verifiedZero;
}

/**
 * Scorecard adapter around the shared reliability policy engine. It adds the
 * matched sales denominator needed for labor %, but does not make an
 * independent quality decision.
 */
export function evaluateScorecardLabor(
  evidence: ScorecardLaborDayEvidence[],
  policy: ScorecardLaborPolicy = DEFAULT_SCORECARD_LABOR_POLICY,
): ScorecardLaborMetric {
  const bounds = dateBounds(
    evidence.map((day) => day.businessDate),
    policy,
  );
  const reliability = evaluateLaborReliability({
    availability: availability(policy, bounds.startDate),
    policy: laborPolicy({ ...policy, startDate: bounds.startDate }),
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    asOfDate: bounds.asOfDate,
    days: evidence,
    observations: policy.observations,
  });
  const matchedDays = evidence.filter((day) =>
    isMatchedLaborDay(day, policy.expectedSource),
  );

  return {
    laborHours: matchedDays.reduce(
      (sum, day) => sum + (day.laborHours ?? 0),
      0,
    ),
    laborCost: matchedDays.reduce((sum, day) => sum + (day.laborCost ?? 0), 0),
    matchedSalesDollars: matchedDays.reduce(
      (sum, day) => sum + day.salesDollars,
      0,
    ),
    minimumPeerStores: policy.minimumPeerStores,
    minimumQuartileStores: policy.minimumQuartileStores,
    reliability,
  };
}

/** Scorecard amount adapter around the shared invoice activity evaluator. */
export function evaluateScorecardInvoicePurchases(
  input: {
    startDate: string;
    endDate: string;
    invoices: InvoiceHeaderEvidence[];
    invoicePurchases: number;
  },
  policy: ScorecardInvoicePurchasesPolicy = DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY,
): ScorecardInvoicePurchasesMetric {
  const bounds = dateBounds(
    input.invoices.map((invoice) => invoice.businessDate),
    {
      ...policy,
      startDate: input.startDate,
      endDate: input.endDate,
    },
  );
  const reliability = evaluateInvoiceReliability({
    availability: availability(policy, bounds.startDate),
    policy: invoicePolicy({ ...policy, startDate: bounds.startDate }),
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    asOfDate: bounds.asOfDate,
    invoices: input.invoices,
    observations: policy.observations,
  });

  return {
    invoicePurchases: input.invoicePurchases,
    minimumPeerStores: policy.minimumPeerStores,
    minimumQuartileStores: policy.minimumQuartileStores,
    reliability,
  };
}
