export type ValidationMetric = {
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
};

export type RustyDataValidationResponse = {
  brandKey: "rusty_taco";
  generatedAtUtc: string;
  materializedAtUtc: string | null;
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
