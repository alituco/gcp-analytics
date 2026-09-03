export const METRIC_TYPES = ["labor", "invoice_purchases"] as const;
export type MetricType = (typeof METRIC_TYPES)[number];

export const METRIC_AVAILABILITY_STATES = [
  "expected",
  "unverified",
  "not_connected",
  "not_supported",
  "not_applicable",
] as const;
export type MetricAvailabilityState =
  (typeof METRIC_AVAILABILITY_STATES)[number];

export const METRIC_QUALITY_STATUSES = [
  "complete",
  "partial",
  "insufficient",
  "missing",
  "stale",
  "suspect_zero",
  "unverified",
  "not_connected",
  "not_supported",
  "not_applicable",
] as const;
export type MetricQualityStatus = (typeof METRIC_QUALITY_STATUSES)[number];

export type MetricFinalityStatus = "provisional" | "final";
export type MetricValueState =
  | "observed"
  | "verified_zero"
  | "unverified_zero"
  | "none";

export type MetricIngestionOutcome =
  | "success_data"
  | "success_empty"
  | "source_no_data"
  | "failed"
  | "skipped";

export type MetricQualityPolicy = {
  brandKey: string;
  metricType: MetricType;
  policyVersion: string;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  completeCoverageRatio: number;
  partialCoverageRatio: number;
  freshnessLagDays: number;
  maxContiguousGapDays: number;
  minimumPeerStores: number;
  minimumQuartileStores: number;
  invoiceActivityWindowDays: number | null;
  finalizationLagDays: number;
};

export type MetricAvailability = {
  state: MetricAvailabilityState;
  sourceSystem: string | null;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  reasonCode: string | null;
  reason: string | null;
};

export type MetricIngestionEvidence = {
  latestOutcome: MetricIngestionOutcome | null;
  latestAttemptedAt: string | null;
  lastSuccessfulAt: string | null;
  failedAttempts: number;
};

export type InvoiceActivityWindow = {
  startDate: string;
  endDate: string;
};

export type InvoiceActivityEvidence = {
  activityWindowDays: number;
  /** Distinct qualifying invoice headers dated inside the requested range. */
  invoiceCount: number;
  /** Qualifying headers in the preceding lookback that support boundary windows. */
  lookbackInvoiceCount: number;
  evaluatedWindowCount: number;
  coveredWindowCount: number;
  uncoveredWindows: InvoiceActivityWindow[];
};

export type MetricReliability = {
  metricType: MetricType;
  availability: MetricAvailabilityState;
  qualityStatus: MetricQualityStatus;
  finalityStatus: MetricFinalityStatus;
  valueState: MetricValueState;
  expectedUnits: number;
  coveredUnits: number;
  validUnits: number;
  missingUnits: number;
  noDataUnits: number;
  /** Longest consecutive invalid operating-day run; currently labor-only. */
  maxGapDays?: number;
  coveragePct: number | null;
  thresholdPct: number | null;
  expectedSource: string | null;
  observedSources: string[];
  lastObservedDate: string | null;
  lastSuccessfulAt: string | null;
  freshThroughDate: string | null;
  policyVersion: string;
  reasonCodes: string[];
  reason: string | null;
  displayEligible: boolean;
  officialEligible: boolean;
  benchmarkEligible: boolean;
  rankEligible: boolean;
  ingestionEvidence: MetricIngestionEvidence;
  invoiceActivity?: InvoiceActivityEvidence;
};

export type LaborDailyEvidence = {
  businessDate: string;
  laborHours: number | null;
  laborCost: number | null;
  noData: boolean;
  sourceSystem: string | null;
  hasLaborRow: boolean;
  verifiedZero: boolean;
};

export type InvoiceHeaderEvidence = {
  invoicePk: string;
  businessDate: string;
  sourceSystem: string;
};

export type MetricCoverageStore = {
  storeId: number;
  storeIdNum: number | null;
  storeKey: string;
  storeName: string;
  labor: MetricReliability;
  invoicePurchases: MetricReliability;
};

export type MetricCoverageSummary = {
  totalStores: number;
  expectedStores: number;
  officialEligibleStores: number;
  benchmarkEligibleStores: number;
  rankEligibleStores: number;
  byAvailability: Record<MetricAvailabilityState, number>;
  byQualityStatus: Record<MetricQualityStatus, number>;
};

export type MetricCoverageReport = {
  brandKey: string;
  generatedAtUtc: string;
  range: {
    startDate: string;
    endDate: string;
    asOfDate: string;
  };
  policies: {
    labor: MetricQualityPolicy;
    invoicePurchases: MetricQualityPolicy;
  };
  summary: {
    labor: MetricCoverageSummary;
    invoicePurchases: MetricCoverageSummary;
  };
  stores: MetricCoverageStore[];
};
