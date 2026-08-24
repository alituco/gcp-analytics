import { runAthenaQuery } from "../athena/athena.service";
import {
  dunnDataValidationEndDate,
  type DunnDataValidationStatus,
} from "./dunnDataValidation.service";
import { buildDunnItemReconciliationQuery } from "./dunnItemReconciliation.query";

const BRAND_KEY = "dunn_brothers";
const START_DATE = "2026-01-01";
const ATHENA_TIMEOUT_MS = 300_000;
const CACHE_TTL_MS = Number(
  process.env.DUNN_ITEM_RECONCILIATION_CACHE_TTL_MS ??
    process.env.DUNN_DATA_VALIDATION_CACHE_TTL_MS ??
    6 * 60 * 60 * 1000,
);

type DunnItemReconciliationBaseMetric = {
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
};

export type DunnItemReconciliationMetric = DunnItemReconciliationBaseMetric & {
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

export type DunnItemReconciliationStoreDay =
  DunnItemReconciliationBaseMetric & {
    businessDate: string;
    storeId: string;
    storeName: string;
    latestCheckIngestedAt: string | null;
    latestItemIngestedAt: string | null;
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
  brandKey: typeof BRAND_KEY;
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

type CacheEntry = {
  expiresAt: number;
  value: DunnItemReconciliationResponse;
};

let cached: CacheEntry | null = null;
let inFlight: Promise<DunnItemReconciliationResponse> | null = null;

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function normalizedStoreId(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) return raw;
  return String(Number.parseInt(raw, 10));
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

function emptyMetric(): DunnItemReconciliationBaseMetric {
  return {
    webhookChecks: 0,
    positiveWebhookChecks: 0,
    itemChecks: 0,
    matchedChecks: 0,
    coveredPositiveChecks: 0,
    missingItemChecks: 0,
    missingPositiveItemChecks: 0,
    itemOnlyChecks: 0,
    itemLines: 0,
    checkSalesCents: 0,
    matchedCheckSalesCents: 0,
    missingItemCheckSalesCents: 0,
    grossItemSalesCents: 0,
    ticketDiscountCents: 0,
    itemDiscountCents: 0,
    voidCents: 0,
    compCents: 0,
    adjustedItemSalesCents: 0,
    itemOnlySalesCents: 0,
    exactMatchedChecks: 0,
    withinOnePctMatchedChecks: 0,
  };
}

const METRIC_FIELDS = Object.keys(emptyMetric()) as Array<
  keyof DunnItemReconciliationBaseMetric
>;

function addMetric(
  target: DunnItemReconciliationBaseMetric,
  source: DunnItemReconciliationBaseMetric,
) {
  for (const field of METRIC_FIELDS) target[field] += source[field];
}

function metricOutput(
  metric: DunnItemReconciliationBaseMetric,
): DunnItemReconciliationMetric {
  const totalAdjustmentCents =
    metric.ticketDiscountCents +
    metric.itemDiscountCents +
    metric.voidCents +
    metric.compCents;
  const salesDifferenceCents =
    metric.adjustedItemSalesCents - metric.checkSalesCents;
  const matchedAdjustedItemSalesCents =
    metric.adjustedItemSalesCents - metric.itemOnlySalesCents;
  const matchedSalesDifferenceCents =
    matchedAdjustedItemSalesCents - metric.matchedCheckSalesCents;

  return {
    ...metric,
    totalAdjustmentCents,
    allCheckCoveragePct: percentage(metric.matchedChecks, metric.webhookChecks),
    coveragePct: percentage(
      metric.coveredPositiveChecks,
      metric.positiveWebhookChecks,
    ),
    exactMatchedCheckPct: percentage(
      metric.exactMatchedChecks,
      metric.matchedChecks,
    ),
    withinOnePctMatchedCheckPct: percentage(
      metric.withinOnePctMatchedChecks,
      metric.matchedChecks,
    ),
    salesDifferenceCents,
    salesDifferencePct: percentage(
      salesDifferenceCents,
      metric.checkSalesCents,
    ),
    matchedSalesDifferenceCents,
    matchedSalesDifferencePct: percentage(
      matchedSalesDifferenceCents,
      metric.matchedCheckSalesCents,
    ),
    salesAccuracyPct: accuracy(
      matchedAdjustedItemSalesCents,
      metric.matchedCheckSalesCents,
    ),
  };
}

function statusForMetric(
  metric: DunnItemReconciliationMetric,
  pending = false,
): DunnDataValidationStatus {
  if (pending) return "pending";
  if (metric.webhookChecks === 0 && metric.itemChecks === 0) return "no_data";
  if (metric.missingPositiveItemChecks > 0) return "missing";
  const toleranceCents = Math.max(
    100,
    Math.round(Math.abs(metric.matchedCheckSalesCents) * 0.001),
  );
  if (
    metric.itemOnlySalesCents !== 0 ||
    Math.abs(metric.matchedSalesDifferenceCents) > toleranceCents ||
    (metric.withinOnePctMatchedCheckPct ?? 0) < 99
  ) {
    return "review";
  }
  return "healthy";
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
  const current = new Date(`${startDate.slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(`${endDate.slice(0, 7)}-01T00:00:00Z`);
  const values: string[] = [];
  while (current <= end) {
    values.push(current.toISOString().slice(0, 7));
    current.setUTCMonth(current.getUTCMonth() + 1);
  }
  return values;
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

function statusDetail(
  status: DunnDataValidationStatus,
  summary: DunnItemReconciliationMetric,
): string {
  if (status === "healthy") {
    return "Sales-bearing webhook checks have item coverage and matched item totals are within tolerance.";
  }
  if (status === "missing") {
    return `${summary.missingPositiveItemChecks} sales-bearing webhook checks have no item rows.`;
  }
  if (status === "review") {
    return "Matched item totals or item-only rows require review.";
  }
  if (status === "pending") {
    return "The latest Dunn business date may still receive check and item updates.";
  }
  return "No Dunn webhook checks or item rows were found in this period.";
}

export function buildDunnItemReconciliationResponse(
  rows: DunnItemReconciliationStoreDay[],
  endDate: string,
  now = new Date(),
): DunnItemReconciliationResponse {
  const filteredRows = rows.filter(
    (row) => row.businessDate >= START_DATE && row.businessDate <= endDate,
  );
  const recentDates = dateSequence(START_DATE, endDate).slice(-5).reverse();
  const recentDateSet = new Set(recentDates);
  const summaryBuilder = emptyMetric();
  const monthBuilders = new Map(
    monthKeys(START_DATE, endDate).map((month) => [month, emptyMetric()]),
  );
  const dayBuilders = new Map(
    recentDates.map((businessDate) => [businessDate, emptyMetric()]),
  );
  const dayStores = new Map(
    recentDates.map((businessDate) => [
      businessDate,
      [] as DunnItemReconciliationStore[],
    ]),
  );

  for (const row of filteredRows) {
    addMetric(summaryBuilder, row);
    const monthBuilder = monthBuilders.get(row.businessDate.slice(0, 7));
    if (monthBuilder) addMetric(monthBuilder, row);
    const dayBuilder = dayBuilders.get(row.businessDate);
    if (dayBuilder) addMetric(dayBuilder, row);
    if (recentDateSet.has(row.businessDate)) {
      const metric = metricOutput(row);
      dayStores.get(row.businessDate)?.push({
        storeId: row.storeId,
        storeName: row.storeName,
        status: statusForMetric(metric, row.businessDate === endDate),
        ...metric,
      });
    }
  }

  const summary = metricOutput(summaryBuilder);
  const status = statusForMetric(summary);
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
  const months = [...monthBuilders.entries()].map(([month, builder]) => {
    const metric = metricOutput(builder);
    return { month, status: statusForMetric(metric), ...metric };
  });
  const webhookRange = dateRange(
    filteredRows
      .filter((row) => row.webhookChecks > 0)
      .map((row) => row.businessDate),
  );
  const itemRange = dateRange(
    filteredRows
      .filter((row) => row.itemChecks > 0)
      .map((row) => row.businessDate),
  );

  return {
    brandKey: BRAND_KEY,
    dataset: "items",
    generatedAtUtc: now.toISOString(),
    status,
    statusDetail: statusDetail(status, summary),
    range: {
      startDate: START_DATE,
      endDate,
      webhookFirstDate: webhookRange.firstDate,
      webhookLastDate: webhookRange.lastDate,
      itemFirstDate: itemRange.firstDate,
      itemLastDate: itemRange.lastDate,
    },
    freshness: {
      latestCheckIngestedAtUtc: latestTimestamp(
        filteredRows.map((row) => row.latestCheckIngestedAt),
      ),
      latestItemIngestedAtUtc: latestTimestamp(
        filteredRows.map((row) => row.latestItemIngestedAt),
      ),
    },
    definitions: {
      webhookChecks:
        "AnyConnector webhook checks selected in Athena gcp_silver.dunn_checks_canonical_v1",
      items:
        "Dunn item rows from Athena gcp_bronze.plum_items_latest, the same source used by the Dunn item export",
      adjustedItems:
        "Gross item amount minus ticket discounts, item discounts, explicit voids, and comps",
      comparison:
        "Adjusted item sales compared with raw net sales on the matching store, business date, and check number",
      coverage:
        "Sales-bearing webhook checks with at least one matching item row",
      timing: `Requested from January 1, 2026 through T-1 in America/Los_Angeles; available webhook items begin ${webhookRange.firstDate ?? "after the requested start"}`,
    },
    summary,
    days,
    months,
  };
}

async function fetchStoreDays(
  endDate: string,
  refresh: boolean,
): Promise<DunnItemReconciliationStoreDay[]> {
  const rows = await runAthenaQuery(
    buildDunnItemReconciliationQuery({ startDate: START_DATE, endDate }),
    {
      timeoutMs: ATHENA_TIMEOUT_MS,
      ...(refresh ? { cacheTtlSeconds: 0 } : {}),
    },
  );

  return rows.map((row) => ({
    businessDate: String(row.business_date ?? ""),
    storeId: normalizedStoreId(row.store_id),
    storeName:
      String(row.store_name ?? "").trim() ||
      `Store ${normalizedStoreId(row.store_id)}`,
    webhookChecks: integer(row.webhook_checks),
    positiveWebhookChecks: integer(row.positive_webhook_checks),
    itemChecks: integer(row.item_checks),
    matchedChecks: integer(row.matched_checks),
    coveredPositiveChecks: integer(row.covered_positive_checks),
    missingItemChecks: integer(row.missing_item_checks),
    missingPositiveItemChecks: integer(row.missing_positive_item_checks),
    itemOnlyChecks: integer(row.item_only_checks),
    itemLines: integer(row.item_lines),
    checkSalesCents: integer(row.check_sales_cents),
    matchedCheckSalesCents: integer(row.matched_check_sales_cents),
    missingItemCheckSalesCents: integer(row.missing_item_check_sales_cents),
    grossItemSalesCents: integer(row.gross_item_sales_cents),
    ticketDiscountCents: integer(row.ticket_discount_cents),
    itemDiscountCents: integer(row.item_discount_cents),
    voidCents: integer(row.void_cents),
    compCents: integer(row.comp_cents),
    adjustedItemSalesCents: integer(row.adjusted_item_sales_cents),
    itemOnlySalesCents: integer(row.item_only_sales_cents),
    exactMatchedChecks: integer(row.exact_matched_checks),
    withinOnePctMatchedChecks: integer(row.within_one_pct_matched_checks),
    latestCheckIngestedAt: row.latest_check_ingested_at
      ? String(row.latest_check_ingested_at)
      : null,
    latestItemIngestedAt: row.latest_item_ingested_at
      ? String(row.latest_item_ingested_at)
      : null,
  }));
}

async function loadDunnItemReconciliation(
  refresh: boolean,
): Promise<DunnItemReconciliationResponse> {
  const endDate = dunnDataValidationEndDate();
  const rows = await fetchStoreDays(endDate, refresh);
  return buildDunnItemReconciliationResponse(rows, endDate);
}

export async function getDunnItemReconciliation(input?: {
  refresh?: boolean;
}): Promise<DunnItemReconciliationResponse> {
  const refresh = Boolean(input?.refresh);
  if (!refresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (inFlight) return inFlight;

  inFlight = loadDunnItemReconciliation(refresh)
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
