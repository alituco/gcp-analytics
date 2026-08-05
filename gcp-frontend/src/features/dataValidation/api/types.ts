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
