import { pool } from "../../config/db";
import { runAthenaQuery } from "../athena/athena.service";
import { buildDunnDataValidationQuery } from "./dunnDataValidation.query";

const BRAND_KEY = "dunn_brothers";
const START_DATE = "2025-01-01";
const BUSINESS_TIMEZONE = "America/Los_Angeles";
const ATHENA_TIMEOUT_MS = 300_000;
const CACHE_TTL_MS = Number(
  process.env.DUNN_DATA_VALIDATION_CACHE_TTL_MS ?? 6 * 60 * 60 * 1000,
);

export type DunnDataValidationStatus =
  | "healthy"
  | "pending"
  | "review"
  | "missing"
  | "no_data";

export type DunnCanonicalQualityStatus =
  | "healthy"
  | "missing"
  | "review_required"
  | "no_data_expected";

export type DunnCanonicalStoreDay = {
  storeId: string;
  storeName: string;
  businessDate: string;
  controlAvailable: boolean;
  requiredSourceDataset: string;
  authorityReason: string;
  sourceStoreDayPresent: boolean;
  expectedTransactions: number;
  expectedSalesCents: number;
  expectedSalesSource: string;
  expectedTransactionsSource: string;
  actualTransactions: number | null;
  actualSalesCents: number | null;
  rawSalesCents: number | null;
  sourceCheckRows: number;
  nonReportingCheckRows: number;
  latestIngestedAt: string | null;
  transactionDifference: number | null;
  salesDifferenceCents: number | null;
  rawSalesDifferenceCents: number | null;
  salesToleranceCents: number;
  qualityStatus: DunnCanonicalQualityStatus;
  materializedAt: string | null;
};

export type DunnSilverStoreDay = Pick<
  DunnCanonicalStoreDay,
  | "storeId"
  | "storeName"
  | "businessDate"
  | "requiredSourceDataset"
  | "authorityReason"
  | "sourceStoreDayPresent"
  | "actualTransactions"
  | "actualSalesCents"
  | "rawSalesCents"
  | "sourceCheckRows"
  | "nonReportingCheckRows"
  | "latestIngestedAt"
  | "materializedAt"
>;

export type DunnNeonStoreDay = {
  storeId: string;
  storeName: string;
  businessDate: string;
  expectedTransactions: number;
  expectedSalesCents: number;
  expectedSalesSource: string;
  expectedTransactionsSource: string;
  plumStartDate: string | null;
  transitionEvidence: string | null;
};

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
  qualityStatus: DunnCanonicalQualityStatus;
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
  brandKey: typeof BRAND_KEY;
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

type MetricBuilder = Omit<
  DunnDataValidationMetric,
  | "coveragePct"
  | "exactSalesStoreDayPct"
  | "withinOnePctSalesStoreDayPct"
  | "withinOnePctTransactionStoreDayPct"
  | "salesDifferenceCents"
  | "salesDifferencePct"
  | "salesAccuracyPct"
  | "transactionDifference"
  | "transactionDifferencePct"
  | "transactionAccuracyPct"
  | "sourceDatasets"
> & {
  sourceDatasets: Set<string>;
};

type CacheEntry = {
  expiresAt: number;
  value: DunnDataValidationResponse;
};

let cached: CacheEntry | null = null;
let inFlight: Promise<DunnDataValidationResponse> | null = null;

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function integerOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function boolean(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

function normalizedStoreId(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) return raw;
  return String(Number.parseInt(raw, 10));
}

function storeDayKey(storeId: string, businessDate: string): string {
  return `${normalizedStoreId(storeId)}|${businessDate}`;
}

function sourceAuthorityForControl(control: DunnNeonStoreDay): {
  requiredSourceDataset: string;
  authorityReason: string;
} {
  if (control.businessDate >= "2026-01-19") {
    return {
      requiredSourceDataset: "anyconnector_webhook",
      authorityReason: "Business date is in the AnyConnector webhook window.",
    };
  }
  if (!control.plumStartDate || control.businessDate < control.plumStartDate) {
    return {
      requiredSourceDataset: "qu_legacy",
      authorityReason: control.plumStartDate
        ? "Business date precedes the registered per-store Plum handoff."
        : "No Plum handoff is registered; QU remains authoritative.",
    };
  }
  return {
    requiredSourceDataset: "plum_historical_tlog",
    authorityReason:
      "Business date is in the direct historical Plum transition window.",
  };
}

function mergedQualityStatus(input: {
  controlAvailable: boolean;
  sourceStoreDayPresent: boolean;
  expectedTransactions: number;
  expectedSalesCents: number;
  actualTransactions: number | null;
  actualSalesCents: number | null;
  salesToleranceCents: number;
}): DunnCanonicalQualityStatus {
  if (!input.controlAvailable) return "review_required";
  if (!input.sourceStoreDayPresent) {
    return input.expectedTransactions === 0 && input.expectedSalesCents === 0
      ? "no_data_expected"
      : "missing";
  }
  const transactionDifference =
    (input.actualTransactions ?? 0) - input.expectedTransactions;
  const salesDifference =
    (input.actualSalesCents ?? 0) - input.expectedSalesCents;
  return Math.abs(transactionDifference) <= 1 &&
    Math.abs(salesDifference) <= input.salesToleranceCents
    ? "healthy"
    : "review_required";
}

export function mergeDunnValidationStoreDays(
  silverRows: DunnSilverStoreDay[],
  neonRows: DunnNeonStoreDay[],
): DunnCanonicalStoreDay[] {
  const silverByStoreDay = new Map(
    silverRows.map((row) => [storeDayKey(row.storeId, row.businessDate), row]),
  );
  const merged: DunnCanonicalStoreDay[] = [];

  for (const control of neonRows) {
    const key = storeDayKey(control.storeId, control.businessDate);
    const silver = silverByStoreDay.get(key);
    silverByStoreDay.delete(key);
    const fallbackAuthority = sourceAuthorityForControl(control);
    const actualTransactions = silver?.actualTransactions ?? null;
    const actualSalesCents = silver?.actualSalesCents ?? null;
    const rawSalesCents = silver?.rawSalesCents ?? null;
    const sourceStoreDayPresent = Boolean(
      silver?.sourceStoreDayPresent && actualTransactions !== null,
    );
    const salesToleranceCents = Math.max(
      100,
      Math.round(Math.abs(control.expectedSalesCents) * 0.001),
    );
    const transactionDifference = sourceStoreDayPresent
      ? (actualTransactions ?? 0) - control.expectedTransactions
      : null;
    const salesDifferenceCents = sourceStoreDayPresent
      ? (actualSalesCents ?? 0) - control.expectedSalesCents
      : null;
    const rawSalesDifferenceCents = sourceStoreDayPresent
      ? (rawSalesCents ?? 0) - control.expectedSalesCents
      : null;

    merged.push({
      storeId: normalizedStoreId(control.storeId),
      storeName:
        control.storeName || silver?.storeName || `Store ${control.storeId}`,
      businessDate: control.businessDate,
      controlAvailable: true,
      requiredSourceDataset:
        silver?.requiredSourceDataset ??
        fallbackAuthority.requiredSourceDataset,
      authorityReason:
        silver?.authorityReason ?? fallbackAuthority.authorityReason,
      sourceStoreDayPresent,
      expectedTransactions: control.expectedTransactions,
      expectedSalesCents: control.expectedSalesCents,
      expectedSalesSource: control.expectedSalesSource,
      expectedTransactionsSource: control.expectedTransactionsSource,
      actualTransactions,
      actualSalesCents,
      rawSalesCents,
      sourceCheckRows: silver?.sourceCheckRows ?? 0,
      nonReportingCheckRows: silver?.nonReportingCheckRows ?? 0,
      latestIngestedAt: silver?.latestIngestedAt ?? null,
      transactionDifference,
      salesDifferenceCents,
      rawSalesDifferenceCents,
      salesToleranceCents,
      qualityStatus: mergedQualityStatus({
        controlAvailable: true,
        sourceStoreDayPresent,
        expectedTransactions: control.expectedTransactions,
        expectedSalesCents: control.expectedSalesCents,
        actualTransactions,
        actualSalesCents,
        salesToleranceCents,
      }),
      materializedAt: silver?.materializedAt ?? null,
    });
  }

  for (const silver of silverByStoreDay.values()) {
    merged.push({
      ...silver,
      storeId: normalizedStoreId(silver.storeId),
      controlAvailable: false,
      expectedTransactions: 0,
      expectedSalesCents: 0,
      expectedSalesSource: "missing_neon_control",
      expectedTransactionsSource: "missing_neon_control",
      transactionDifference: null,
      salesDifferenceCents: null,
      rawSalesDifferenceCents: null,
      salesToleranceCents: 100,
      qualityStatus: "review_required",
    });
  }

  return merged.sort(
    (left, right) =>
      left.businessDate.localeCompare(right.businessDate) ||
      Number(left.storeId) - Number(right.storeId),
  );
}

function percentage(numerator: number, denominator: number): number | null {
  if (denominator === 0) return numerator === 0 ? 0 : null;
  return (numerator / denominator) * 100;
}

function accuracy(actual: number, expected: number): number | null {
  if (expected === 0) return actual === 0 ? 100 : null;
  return Math.max(
    0,
    100 - (Math.abs(actual - expected) / Math.abs(expected)) * 100,
  );
}

function withinOnePct(actual: number, expected: number): boolean {
  if (expected === 0) return actual === 0;
  return Math.abs((actual - expected) / expected) <= 0.01;
}

function dateInTimezone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

export function dunnDataValidationEndDate(now = new Date()): string {
  const today = new Date(`${dateInTimezone(now, BUSINESS_TIMEZONE)}T00:00:00Z`);
  today.setUTCDate(today.getUTCDate() - 1);
  return today.toISOString().slice(0, 10);
}

function dateSequence(startDate: string, endDate: string): string[] {
  const current = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const values: string[] = [];
  while (current <= end) {
    values.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return values;
}

function monthKeys(startDate: string, endDate: string): string[] {
  const start = `${startDate.slice(0, 7)}-01`;
  const end = `${endDate.slice(0, 7)}-01`;
  return dateSequence(start, end).filter((date) => date.endsWith("-01"));
}

function dateRange(values: string[]) {
  const sorted = values.filter(Boolean).sort();
  return {
    firstDate: sorted[0] ?? null,
    lastDate: sorted.at(-1) ?? null,
  };
}

function latestTimestamp(values: Array<string | null>): string | null {
  return (
    values
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null
  );
}

function emptyMetric(): MetricBuilder {
  return {
    controlStoreDays: 0,
    positiveControlStoreDays: 0,
    noDataExpectedStoreDays: 0,
    canonicalStoreDays: 0,
    comparedStoreDays: 0,
    coveredPositiveStoreDays: 0,
    missingCanonicalStoreDays: 0,
    healthyStoreDays: 0,
    reviewStoreDays: 0,
    exactSalesStoreDays: 0,
    withinOnePctSalesStoreDays: 0,
    withinOnePctTransactionStoreDays: 0,
    controlSalesCents: 0,
    rawCanonicalSalesCents: 0,
    reportingAdjustmentCents: 0,
    canonicalSalesCents: 0,
    controlTransactions: 0,
    canonicalChecks: 0,
    sourceCheckRows: 0,
    nonReportingChecks: 0,
    sourceDatasets: new Set<string>(),
  };
}

function addStoreDay(metric: MetricBuilder, row: DunnCanonicalStoreDay) {
  const positiveControl =
    row.controlAvailable &&
    (row.expectedSalesCents !== 0 || row.expectedTransactions !== 0);
  const actualSales = row.actualSalesCents ?? 0;
  const rawSales = row.rawSalesCents ?? 0;
  const actualTransactions = row.actualTransactions ?? 0;

  metric.controlStoreDays += row.controlAvailable ? 1 : 0;
  metric.positiveControlStoreDays += positiveControl ? 1 : 0;
  metric.noDataExpectedStoreDays +=
    row.controlAvailable && row.qualityStatus === "no_data_expected" ? 1 : 0;
  metric.controlSalesCents += row.controlAvailable ? row.expectedSalesCents : 0;
  metric.controlTransactions += row.controlAvailable
    ? row.expectedTransactions
    : 0;
  metric.sourceDatasets.add(row.requiredSourceDataset);

  if (row.sourceStoreDayPresent) {
    metric.canonicalStoreDays += 1;
    metric.sourceCheckRows += row.sourceCheckRows;
    metric.nonReportingChecks += row.nonReportingCheckRows;
    if (row.controlAvailable) {
      metric.comparedStoreDays += 1;
      metric.rawCanonicalSalesCents += rawSales;
      metric.reportingAdjustmentCents += rawSales - actualSales;
      metric.canonicalSalesCents += actualSales;
      metric.canonicalChecks += actualTransactions;
      metric.exactSalesStoreDays +=
        actualSales === row.expectedSalesCents ? 1 : 0;
      metric.withinOnePctSalesStoreDays += withinOnePct(
        actualSales,
        row.expectedSalesCents,
      )
        ? 1
        : 0;
      metric.withinOnePctTransactionStoreDays += withinOnePct(
        actualTransactions,
        row.expectedTransactions,
      )
        ? 1
        : 0;
    }
  }

  metric.coveredPositiveStoreDays +=
    positiveControl && row.sourceStoreDayPresent ? 1 : 0;
  metric.missingCanonicalStoreDays += row.qualityStatus === "missing" ? 1 : 0;
  metric.healthyStoreDays += row.qualityStatus === "healthy" ? 1 : 0;
  metric.reviewStoreDays += row.qualityStatus === "review_required" ? 1 : 0;
}

function metricOutput(metric: MetricBuilder): DunnDataValidationMetric {
  const salesDifferenceCents =
    metric.canonicalSalesCents - metric.controlSalesCents;
  const transactionDifference =
    metric.canonicalChecks - metric.controlTransactions;
  return {
    ...metric,
    sourceDatasets: [...metric.sourceDatasets].sort(),
    coveragePct: percentage(
      metric.coveredPositiveStoreDays,
      metric.positiveControlStoreDays,
    ),
    exactSalesStoreDayPct: percentage(
      metric.exactSalesStoreDays,
      metric.comparedStoreDays,
    ),
    withinOnePctSalesStoreDayPct: percentage(
      metric.withinOnePctSalesStoreDays,
      metric.comparedStoreDays,
    ),
    withinOnePctTransactionStoreDayPct: percentage(
      metric.withinOnePctTransactionStoreDays,
      metric.comparedStoreDays,
    ),
    salesDifferenceCents,
    salesDifferencePct: percentage(
      salesDifferenceCents,
      metric.controlSalesCents,
    ),
    salesAccuracyPct: accuracy(
      metric.canonicalSalesCents,
      metric.controlSalesCents,
    ),
    transactionDifference,
    transactionDifferencePct: percentage(
      transactionDifference,
      metric.controlTransactions,
    ),
    transactionAccuracyPct: accuracy(
      metric.canonicalChecks,
      metric.controlTransactions,
    ),
  };
}

function statusForMetric(
  metric: DunnDataValidationMetric,
  pending = false,
): DunnDataValidationStatus {
  if (pending) return "pending";
  if (metric.missingCanonicalStoreDays > 0) return "missing";
  if (metric.reviewStoreDays > 0) return "review";
  if (metric.controlStoreDays === 0 && metric.canonicalStoreDays === 0) {
    return "no_data";
  }
  return "healthy";
}

function storeStatus(
  row: DunnCanonicalStoreDay,
  endDate: string,
): DunnDataValidationStatus {
  if (row.businessDate === endDate) return "pending";
  if (row.qualityStatus === "missing") return "missing";
  if (row.qualityStatus === "review_required") return "review";
  if (row.qualityStatus === "no_data_expected") return "no_data";
  return "healthy";
}

function storeOutput(
  row: DunnCanonicalStoreDay,
  endDate: string,
): DunnDataValidationStore {
  const reportingAdjustmentCents =
    row.rawSalesCents === null || row.actualSalesCents === null
      ? 0
      : row.rawSalesCents - row.actualSalesCents;
  return {
    storeId: row.storeId,
    storeName: row.storeName,
    status: storeStatus(row, endDate),
    qualityStatus: row.qualityStatus,
    controlSalesCents: row.expectedSalesCents,
    controlTransactions: row.expectedTransactions,
    expectedSalesSource: row.expectedSalesSource,
    expectedTransactionsSource: row.expectedTransactionsSource,
    canonicalAvailable: row.sourceStoreDayPresent,
    rawCanonicalSalesCents: row.rawSalesCents,
    reportingAdjustmentCents,
    canonicalSalesCents: row.actualSalesCents,
    canonicalChecks: row.actualTransactions,
    salesDifferenceCents: row.salesDifferenceCents,
    salesDifferencePct:
      row.salesDifferenceCents === null
        ? null
        : percentage(row.salesDifferenceCents, row.expectedSalesCents),
    transactionDifference: row.transactionDifference,
    transactionDifferencePct:
      row.transactionDifference === null
        ? null
        : percentage(row.transactionDifference, row.expectedTransactions),
    sourceCheckRows: row.sourceCheckRows,
    nonReportingChecks: row.nonReportingCheckRows,
    sourceDataset: row.requiredSourceDataset,
    authorityReason: row.authorityReason,
    latestSourceIngestedAtUtc: row.latestIngestedAt,
  };
}

function reportStatusDetail(
  status: DunnDataValidationStatus,
  summary: DunnDataValidationMetric,
  stale: boolean,
): string {
  if (stale) {
    return "The Silver validation snapshot is behind T-1 and needs to be refreshed.";
  }
  if (status === "healthy") {
    return "All authoritative Dunn source store-days are within validation tolerance.";
  }
  if (status === "no_data") {
    return "No Dunn validation rows were found for the selected period.";
  }
  if (status === "missing") {
    return `${summary.missingCanonicalStoreDays} positive control store-days are missing from their authoritative source.`;
  }
  if (status === "pending") {
    return "The latest Dunn business date may still receive source updates.";
  }
  return `${summary.reviewStoreDays} authoritative source store-days are outside validation tolerance.`;
}

export function buildDunnDataValidationResponse(
  rows: DunnCanonicalStoreDay[],
  endDate: string,
  now = new Date(),
  targetEndDate = endDate,
): DunnDataValidationResponse {
  const filteredRows = rows.filter(
    (row) => row.businessDate >= START_DATE && row.businessDate <= endDate,
  );
  const recentDates = dateSequence(START_DATE, endDate).slice(-5).reverse();
  const recentDateSet = new Set(recentDates);
  const monthBuilders = new Map(
    monthKeys(START_DATE, endDate).map((month) => [
      month.slice(0, 7),
      emptyMetric(),
    ]),
  );
  const dayBuilders = new Map(
    recentDates.map((businessDate) => [businessDate, emptyMetric()]),
  );
  const dayStores = new Map(
    recentDates.map((businessDate) => [
      businessDate,
      [] as DunnDataValidationStore[],
    ]),
  );
  const summaryBuilder = emptyMetric();

  for (const row of filteredRows) {
    addStoreDay(summaryBuilder, row);
    const month = monthBuilders.get(row.businessDate.slice(0, 7));
    if (month) addStoreDay(month, row);
    const day = dayBuilders.get(row.businessDate);
    if (day) addStoreDay(day, row);
    if (recentDateSet.has(row.businessDate)) {
      dayStores.get(row.businessDate)?.push(storeOutput(row, endDate));
    }
  }

  const summary = metricOutput(summaryBuilder);
  const materializedRows = filteredRows.filter((row) => row.materializedAt);
  const materializedThroughDate = dateRange(
    materializedRows.map((row) => row.businessDate),
  ).lastDate;
  const stale =
    !materializedThroughDate || materializedThroughDate < targetEndDate;
  const status = statusForMetric(summary);
  const months = [...monthBuilders.entries()].map(([month, builder]) => {
    const metric = metricOutput(builder);
    return { month, status: statusForMetric(metric), ...metric };
  });
  const days = recentDates.map((businessDate) => {
    const metric = metricOutput(dayBuilders.get(businessDate) ?? emptyMetric());
    return {
      businessDate,
      status: statusForMetric(metric, businessDate === endDate),
      ...metric,
      stores: (dayStores.get(businessDate) ?? []).sort(
        (left, right) => Number(left.storeId) - Number(right.storeId),
      ),
    };
  });
  const controlRows = filteredRows.filter((row) => row.controlAvailable);
  const controlRange = dateRange(controlRows.map((row) => row.businessDate));
  const canonicalRows = filteredRows.filter((row) => row.sourceStoreDayPresent);
  const canonicalRange = dateRange(
    canonicalRows.map((row) => row.businessDate),
  );

  return {
    brandKey: BRAND_KEY,
    generatedAtUtc: now.toISOString(),
    status,
    statusDetail: reportStatusDetail(status, summary, stale),
    range: {
      startDate: START_DATE,
      endDate,
      targetEndDate,
      controlFirstDate: controlRange.firstDate,
      controlLastDate: controlRange.lastDate,
      canonicalFirstDate: canonicalRange.firstDate,
      canonicalLastDate: canonicalRange.lastDate,
    },
    freshness: {
      latestSourceIngestedAtUtc: latestTimestamp(
        canonicalRows.map((row) => row.latestIngestedAt),
      ),
      materializedAtUtc: latestTimestamp(
        materializedRows.map((row) => row.materializedAt),
      ),
      materializedThroughDate,
      stale,
    },
    definitions: {
      control:
        "Live Neon public.dunn_daily_store_sales (direct Plum scrape with audited overrides)",
      canonical: "Athena gcp_silver.dunn_checks_canonical_v1",
      sourceSelection:
        "QU before each store's Plum handoff, historical Plum through January 18, 2026, then AnyConnector webhook",
      comparison:
        "Store and business-date control sales and transactions compared with the required canonical check source",
      reportingAdjustment:
        "Canonical report sales exclude gift-card issuance and reload activity while retaining raw check sales for lineage",
      transactionComparison:
        "Direct Plum transactions compared with report-eligible canonical checks",
      timing:
        "Runs through the latest materialized Silver date, with T-1 in America/Los_Angeles as the target",
    },
    summary,
    days,
    months,
  };
}

async function fetchSilverStoreDays(
  endDate: string,
  refresh: boolean,
): Promise<DunnSilverStoreDay[]> {
  const rows = await runAthenaQuery(
    buildDunnDataValidationQuery({ startDate: START_DATE, endDate }),
    {
      timeoutMs: ATHENA_TIMEOUT_MS,
      ...(refresh ? { cacheTtlSeconds: 0 } : {}),
    },
  );
  return rows.map((row) => ({
    storeId: normalizedStoreId(row.store_id),
    storeName: String(row.store_name ?? ""),
    businessDate: String(row.business_date ?? ""),
    requiredSourceDataset: String(row.required_source_dataset ?? "unknown"),
    authorityReason: String(row.authority_reason ?? ""),
    sourceStoreDayPresent: boolean(row.source_store_day_present),
    actualTransactions: integerOrNull(row.actual_transactions),
    actualSalesCents: integerOrNull(row.actual_net_sales_cents),
    rawSalesCents: integerOrNull(row.raw_net_sales_cents),
    sourceCheckRows: integer(row.source_check_rows),
    nonReportingCheckRows: integer(row.non_reporting_check_rows),
    latestIngestedAt: row.latest_ingested_at
      ? String(row.latest_ingested_at)
      : null,
    materializedAt: row.materialized_at ? String(row.materialized_at) : null,
  }));
}

async function fetchNeonStoreDays(
  endDate: string,
): Promise<DunnNeonStoreDay[]> {
  const result = await pool.query(
    `
      SELECT
        stores.store_key AS store_id,
        stores.display_name AS store_name,
        sales.business_date::text AS business_date,
        sales.trans_count AS expected_transactions,
        round(sales.net_sales * 100)::bigint AS expected_sales_cents,
        sales.net_sales_source AS expected_sales_source,
        sales.trans_count_source AS expected_transactions_source,
        transitions.plum_start_date::text AS plum_start_date,
        transitions.evidence AS transition_evidence
      FROM public.dunn_daily_store_sales sales
      INNER JOIN public.stores stores
        ON stores.brand_key = sales.brand_key
       AND stores.id = sales.store_id
      LEFT JOIN public.dunn_store_source_transitions transitions
        ON transitions.brand_key = sales.brand_key
       AND transitions.store_id = sales.store_id
      WHERE sales.brand_key = $1
        AND sales.business_date BETWEEN $2::date AND $3::date
      ORDER BY sales.business_date, stores.id
    `,
    [BRAND_KEY, START_DATE, endDate],
  );

  return result.rows.map((row) => ({
    storeId: normalizedStoreId(row.store_id),
    storeName: String(row.store_name ?? ""),
    businessDate: String(row.business_date ?? ""),
    expectedTransactions: integer(row.expected_transactions),
    expectedSalesCents: integer(row.expected_sales_cents),
    expectedSalesSource: String(row.expected_sales_source ?? ""),
    expectedTransactionsSource: String(row.expected_transactions_source ?? ""),
    plumStartDate: row.plum_start_date ? String(row.plum_start_date) : null,
    transitionEvidence: row.transition_evidence
      ? String(row.transition_evidence)
      : null,
  }));
}

async function loadDunnDataValidation(
  refresh: boolean,
): Promise<DunnDataValidationResponse> {
  const targetEndDate = dunnDataValidationEndDate();
  const [silverRows, neonRows] = await Promise.all([
    fetchSilverStoreDays(targetEndDate, refresh),
    fetchNeonStoreDays(targetEndDate),
  ]);
  const rows = mergeDunnValidationStoreDays(silverRows, neonRows);
  return buildDunnDataValidationResponse(
    rows,
    targetEndDate,
    new Date(),
    targetEndDate,
  );
}

export async function getDunnDataValidation(input?: {
  refresh?: boolean;
}): Promise<DunnDataValidationResponse> {
  const refresh = Boolean(input?.refresh);
  if (!refresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (inFlight) return inFlight;

  inFlight = loadDunnDataValidation(refresh)
    .then((value) => {
      cached = {
        expiresAt:
          Date.now() +
          (Number.isFinite(CACHE_TTL_MS) && CACHE_TTL_MS > 0
            ? CACHE_TTL_MS
            : 6 * 60 * 60 * 1000),
        value,
      };
      return value;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
