import type {
  MetricAvailability,
  MetricReliability,
  MetricReliabilityStatus,
} from "../../dataQuality/types";

export type ValidationMetric = {
  availability: "complete" | "partial" | "unavailable" | "no_reference";
  expectedStoreDays: number;
  missingStoreDays: number;
  historicalStoreDays: number;
  historicalRows: number;
  historicalOriginalSalesCents: number;
  historicalAdjustedSalesCents: number;
  comparableStoreDays: number;
  coveredPositiveStoreDays: number;
  coveragePct: number | null;
  exactSalesStoreDays: number;
  exactSalesStoreDayPct: number | null;
  withinOnePctSalesStoreDays: number;
  withinOnePctSalesStoreDayPct: number | null;
  originalSalesCents: number | null;
  adjustedSalesCents: number | null;
  differenceCents: number | null;
  differencePct: number | null;
  accuracyPct: number | null;
};

export type DataValidationMonth = {
  month: string;
  reference: {
    available: boolean;
    storeDays: number;
    positiveStoreDays: number;
    netSalesCents: number | null;
    transactions: number | null;
    sources: string[];
  };
  checks: ValidationMetric;
  items: ValidationMetric;
};

export type DataValidationDay = {
  businessDate: string;
  reference: DataValidationMonth["reference"];
  checks: ValidationMetric;
  items: ValidationMetric;
  stores: DataValidationStoreComparison[];
};

export type DataValidationStoreMetric = {
  sourcePresent: boolean;
  adjustedSalesCents: number | null;
  differenceCents: number | null;
  historicalRows: number | null;
  rowDifference: number | null;
  covered: boolean;
};

export type DataValidationStoreComparison = {
  storeId: string;
  storeName: string;
  referenceSalesCents: number;
  referenceTransactions: number;
  checks: DataValidationStoreMetric;
  items: DataValidationStoreMetric;
};

export type RustyDataValidationResponse = {
  brandKey: "rusty_taco";
  generatedAtUtc: string;
  materializedAtUtc: string | null;
  freshness: {
    targetThroughDate: string;
    materializedThroughDate: string | null;
    stale: boolean;
    missingStoreDays: number;
  };
  comparisonScope: {
    includedSources: string[];
    excluded: {
      sources: string[];
      storeDays: number;
      positiveStoreDays: number;
      netSalesCents: number;
      transactions: number;
      firstDate: string | null;
      lastDate: string | null;
    };
  };
  range: {
    startDate: string;
    endDate: string;
    referenceFirstDate: string | null;
    referenceLastDate: string | null;
    historicalFirstDate: string | null;
    historicalLastDate: string | null;
  };
  definitions: {
    reference: string;
    historicalChecks: string;
    historicalItems: string;
    itemReconciliation: string;
    materializedStoreDays: string;
    excludedGiftCardPosIds: string[];
    excludedDispatchTipPosIds: string[];
  };
  summary: {
    referenceSalesCents: number;
    checks: ValidationMetric;
    items: ValidationMetric;
  };
  days: DataValidationDay[];
  months: DataValidationMonth[];
};

export type MetricCoverageSummary = {
  totalStores: number;
  expectedStores: number;
  officialEligibleStores: number;
  benchmarkEligibleStores: number;
  rankEligibleStores: number;
  byAvailability: Record<MetricAvailability, number>;
  byQualityStatus: Record<MetricReliabilityStatus, number>;
};

export type StoreMetricCoverage = {
  storeId: number;
  storeIdNum: number | null;
  storeKey: string;
  storeName: string;
  labor: MetricReliability;
  invoicePurchases: MetricReliability;
};

export type MetricCoverageResponse = {
  brandKey: "rusty_taco" | "dunn_brothers";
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
  stores: StoreMetricCoverage[];
};

export type MetricQualityPolicy = {
  brandKey: string;
  metricType: "labor" | "invoice_purchases";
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

export type DunnDataValidationStatus =
  | "healthy"
  | "pending"
  | "review"
  | "missing"
  | "no_data";

export type DunnDataValidationMetric = {
  controlStoreDays: number;
  positiveControlStoreDays: number;
  noDataExpectedStoreDays: number;
  canonicalStoreDays: number;
  comparedStoreDays: number;
  coveredPositiveStoreDays: number;
  missingCanonicalStoreDays: number;
  healthyStoreDays: number;
  reviewStoreDays: number;
  coveragePct: number | null;
  exactSalesStoreDays: number;
  exactSalesStoreDayPct: number | null;
  withinOnePctSalesStoreDays: number;
  withinOnePctSalesStoreDayPct: number | null;
  withinOnePctTransactionStoreDays: number;
  withinOnePctTransactionStoreDayPct: number | null;
  controlSalesCents: number;
  rawCanonicalSalesCents: number;
  reportingAdjustmentCents: number;
  canonicalSalesCents: number;
  salesDifferenceCents: number;
  salesDifferencePct: number | null;
  salesAccuracyPct: number | null;
  controlTransactions: number;
  canonicalChecks: number;
  transactionDifference: number;
  transactionDifferencePct: number | null;
  transactionAccuracyPct: number | null;
  sourceCheckRows: number;
  nonReportingChecks: number;
  sourceDatasets: string[];
};

export type DunnDataValidationStore = {
  storeId: string;
  storeName: string;
  status: DunnDataValidationStatus;
  qualityStatus: "healthy" | "missing" | "review_required" | "no_data_expected";
  controlSalesCents: number;
  controlTransactions: number;
  expectedSalesSource: string;
  expectedTransactionsSource: string;
  canonicalAvailable: boolean;
  rawCanonicalSalesCents: number | null;
  reportingAdjustmentCents: number;
  canonicalSalesCents: number | null;
  canonicalChecks: number | null;
  salesDifferenceCents: number | null;
  salesDifferencePct: number | null;
  transactionDifference: number | null;
  transactionDifferencePct: number | null;
  sourceCheckRows: number;
  nonReportingChecks: number;
  sourceDataset: string;
  authorityReason: string;
  latestSourceIngestedAtUtc: string | null;
};

export type DunnDataValidationDay = DunnDataValidationMetric & {
  businessDate: string;
  status: DunnDataValidationStatus;
  stores: DunnDataValidationStore[];
};

export type DunnDataValidationMonth = DunnDataValidationMetric & {
  month: string;
  status: DunnDataValidationStatus;
};

export type DunnDataValidationResponse = {
  brandKey: "dunn_brothers";
  generatedAtUtc: string;
  status: DunnDataValidationStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string;
    targetEndDate: string;
    controlFirstDate: string | null;
    controlLastDate: string | null;
    canonicalFirstDate: string | null;
    canonicalLastDate: string | null;
  };
  freshness: {
    latestSourceIngestedAtUtc: string | null;
    materializedAtUtc: string | null;
    materializedThroughDate: string | null;
    stale: boolean;
  };
  definitions: {
    control: string;
    canonical: string;
    sourceSelection: string;
    comparison: string;
    reportingAdjustment: string;
    transactionComparison: string;
    timing: string;
  };
  summary: DunnDataValidationMetric;
  days: DunnDataValidationDay[];
  months: DunnDataValidationMonth[];
};

export type DunnItemReconciliationMetric = {
  webhookChecks: number;
  positiveWebhookChecks: number;
  itemChecks: number;
  matchedChecks: number;
  coveredPositiveChecks: number;
  missingItemChecks: number;
  missingPositiveItemChecks: number;
  itemOnlyChecks: number;
  itemLines: number;
  checkSalesCents: number;
  matchedCheckSalesCents: number;
  missingItemCheckSalesCents: number;
  grossItemSalesCents: number;
  ticketDiscountCents: number;
  itemDiscountCents: number;
  voidCents: number;
  compCents: number;
  adjustedItemSalesCents: number;
  itemOnlySalesCents: number;
  exactMatchedChecks: number;
  withinOnePctMatchedChecks: number;
  totalAdjustmentCents: number;
  allCheckCoveragePct: number | null;
  coveragePct: number | null;
  exactMatchedCheckPct: number | null;
  withinOnePctMatchedCheckPct: number | null;
  salesDifferenceCents: number;
  salesDifferencePct: number | null;
  matchedSalesDifferenceCents: number;
  matchedSalesDifferencePct: number | null;
  salesAccuracyPct: number | null;
};

export type DunnItemReconciliationStore = DunnItemReconciliationMetric & {
  storeId: string;
  storeName: string;
  status: DunnDataValidationStatus;
};

export type DunnItemReconciliationDay = DunnItemReconciliationMetric & {
  businessDate: string;
  status: DunnDataValidationStatus;
  stores: DunnItemReconciliationStore[];
};

export type DunnItemReconciliationMonth = DunnItemReconciliationMetric & {
  month: string;
  status: DunnDataValidationStatus;
};

export type DunnItemReconciliationResponse = {
  brandKey: "dunn_brothers";
  dataset: "items";
  generatedAtUtc: string;
  status: DunnDataValidationStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string;
    webhookFirstDate: string | null;
    webhookLastDate: string | null;
    itemFirstDate: string | null;
    itemLastDate: string | null;
  };
  freshness: {
    latestCheckIngestedAtUtc: string | null;
    latestItemIngestedAtUtc: string | null;
  };
  definitions: {
    webhookChecks: string;
    items: string;
    adjustedItems: string;
    comparison: string;
    coverage: string;
    timing: string;
  };
  summary: DunnItemReconciliationMetric;
  days: DunnItemReconciliationDay[];
  months: DunnItemReconciliationMonth[];
};

export type OloPipelineStatus = "healthy" | "pending" | "review" | "no_data";

export type OloPipelineValidationDay = {
  landingDate: string;
  status: Exclude<OloPipelineStatus, "no_data">;
  rawEvents: number;
  rawOrders: number;
  supersededEvents: number;
  invalidRawEvents: number;
  bronzeOrders: number;
  missingOrders: number;
  extraBronzeOrders: number;
  lineageMismatches: number;
  missingOrderIds: string[];
  rawSubtotalCents: number;
  bronzeSubtotalCents: number;
  subtotalDifferenceCents: number;
  rawTotalCents: number;
  bronzeTotalCents: number;
  totalDifferenceCents: number;
  expectedItems: number;
  actualItems: number;
  expectedModifiers: number;
  actualModifiers: number;
  expectedPayments: number;
  actualPayments: number;
  unmappedOrders: number;
  unmappedStoreVendorPairs: string[];
  latestRawArrivalUtc: string | null;
  latestBronzeProcessedUtc: string | null;
};

export type OloPipelineValidationResponse = {
  brandKey: "rusty_taco";
  pipelineKey: "olo";
  generatedAtUtc: string;
  status: OloPipelineStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string;
    completedThroughDate: string;
    windowDays: number;
  };
  freshness: {
    latestRawLandingDate: string | null;
    latestRawArrivalUtc: string | null;
    latestBronzeLandingDate: string | null;
    latestBronzeProcessedUtc: string | null;
    landingDateLagDays: number | null;
    processingLagMinutes: number | null;
  };
  summary: {
    rawEvents: number;
    rawOrders: number;
    bronzeOrders: number;
    supersededEvents: number;
    missingOrders: number;
    extraBronzeOrders: number;
    lineageMismatches: number;
    subtotalDifferenceCents: number;
    totalDifferenceCents: number;
    incompleteDates: number;
    pendingDates: number;
    unmappedOrders: number;
  };
  definitions: {
    raw: string;
    bronzeOrders: string;
    bronzeItems: string;
    bronzeModifiers: string;
    bronzePayments: string;
    comparison: string;
  };
  days: OloPipelineValidationDay[];
};

export type OloPosReconciliationMetric = {
  oloOrders: number;
  posChecks: number;
  exactMatches: number;
  inferredMatches: number;
  dateShiftedMatches: number;
  ambiguousOrders: number;
  oloOnly: number;
  posOnly: number;
  oloSalesCents: number;
  posSalesCents: number;
  differenceCents: number;
  matchRatePct: number | null;
};

export type OloPosReconciliationStore = OloPosReconciliationMetric & {
  storeId: string;
};

export type OloPosReconciliationChannel = OloPosReconciliationMetric & {
  channel: string;
  stores: OloPosReconciliationStore[];
};

export type OloPosReconciliationDay = OloPosReconciliationMetric & {
  businessDate: string;
  status: Exclude<OloPipelineStatus, "no_data">;
  channels: OloPosReconciliationChannel[];
};

export type OloPosReconciliationResponse = {
  brandKey: "rusty_taco";
  pipelineKey: "olo_pos_reconciliation";
  generatedAtUtc: string;
  queriedAtUtc: string;
  status: OloPipelineStatus;
  statusDetail: string;
  range: {
    startDate: string;
    endDate: string;
    completedThroughDate: string;
    windowDays: number;
  };
  summary: OloPosReconciliationMetric & {
    completedIssueDates: number;
    pendingDates: number;
  };
  definitions: {
    comparisonMode: string;
    oloSource: string;
    posSource: string;
    exactMatch: string;
    inferredMatch: string;
    comparableSales: string;
  };
  days: OloPosReconciliationDay[];
};
