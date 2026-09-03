export type MetricReliabilityStatus =
  | "complete"
  | "partial"
  | "insufficient"
  | "missing"
  | "stale"
  | "suspect_zero"
  | "unverified"
  | "not_connected"
  | "not_supported"
  | "not_applicable";

export type MetricAvailability =
  | "expected"
  | "unverified"
  | "not_connected"
  | "not_supported"
  | "not_applicable";

/**
 * Evidence attached to a derived labor or invoice-purchases value.
 *
 * The eligibility flags deliberately remain independent: an incomplete value
 * may be useful for diagnosis while still being unsafe to benchmark or rank.
 */
export type MetricReliability = {
  metricType: MetricReliabilityMetric;
  availability: MetricAvailability;
  qualityStatus: MetricReliabilityStatus;
  finalityStatus: "provisional" | "final";
  valueState: "observed" | "verified_zero" | "unverified_zero" | "none";
  reasonCodes: string[];
  expectedUnits: number;
  coveredUnits: number;
  validUnits: number;
  missingUnits: number;
  noDataUnits: number;
  coveragePct: number | null;
  thresholdPct: number | null;
  expectedSource: string | null;
  observedSources: string[];
  lastObservedDate: string | null;
  lastSuccessfulAt: string | null;
  freshThroughDate: string | null;
  displayEligible: boolean;
  officialEligible: boolean;
  benchmarkEligible: boolean;
  rankEligible: boolean;
  policyVersion: string;
  reason: string | null;
  invoiceActivity?: {
    activityWindowDays: number;
    invoiceCount: number;
    lookbackInvoiceCount?: number;
    evaluatedWindowCount: number;
    coveredWindowCount: number;
    uncoveredWindows: Array<{
      startDate: string;
      endDate: string;
    }>;
  };
  ingestionEvidence?: {
    latestOutcome:
      | "success_data"
      | "success_empty"
      | "source_no_data"
      | "failed"
      | "skipped"
      | null;
    latestAttemptedAt: string | null;
    lastSuccessfulAt: string | null;
    failedAttempts: number;
  };
  /** Transitional aliases accepted while older scorecard deployments roll. */
  status?: MetricReliabilityStatus;
  maxGapDays?: number | null;
};

export type MetricReliabilityMetric = "labor" | "invoice_purchases";
