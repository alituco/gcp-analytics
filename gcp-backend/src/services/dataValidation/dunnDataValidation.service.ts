import { pool } from "../../config/db";
import { runAthenaQuery } from "../athena/athena.service";
import { buildDunnDataValidationQuery } from "./dunnDataValidation.query";

const BRAND_KEY = "dunn_brothers";
const START_DATE = "2026-01-01";
const WEBHOOK_START_DATE = "2026-01-19";
const BUSINESS_TIMEZONE = "America/Los_Angeles";
const ATHENA_TIMEOUT_MS = 300_000;
const CACHE_TTL_MS = Number(
  process.env.DUNN_DATA_VALIDATION_CACHE_TTL_MS ?? 6 * 60 * 60 * 1000,
);

export type DunnDataValidationStatus =
  | "healthy"
  | "pending"
  | "review"
  | "pre_webhook"
  | "no_data";

export type DunnWebhookStoreDay = {
  storeId: string;
  storeName: string;
  businessDate: string;
  closedCheckCount: number;
  closedSalesCents: number;
  excludedGiftCardCents: number;
  adjustedClosedSalesCents: number;
  nonClosedCheckCount: number;
  nonClosedSalesCents: number;
  sourceSystems: string[];
  latestIngestedAt: string | null;
};

export type DunnScrapedStoreDay = {
  storeId: string;
  storeName: string;
  businessDate: string;
  transactions: number;
  salesCents: number;
  noData: boolean;
  source: string;
};

export type DunnDataValidationMetric = {
  scrapedStoreDays: number;
  scrapedPositiveStoreDays: number;
  scrapedNoDataStoreDays: number;
  webhookStoreDays: number;
  matchedStoreDays: number;
  coveredPositiveStoreDays: number;
  missingWebhookStoreDays: number;
  webhookOnlyStoreDays: number;
  coveragePct: number | null;
  exactSalesStoreDays: number;
  exactSalesStoreDayPct: number | null;
  withinOnePctSalesStoreDays: number;
  withinOnePctSalesStoreDayPct: number | null;
  withinOnePctTransactionStoreDays: number;
  withinOnePctTransactionStoreDayPct: number | null;
  scrapedSalesCents: number;
  rawWebhookSalesCents: number;
  excludedGiftCardCents: number;
  webhookSalesCents: number;
  salesDifferenceCents: number;
  salesDifferencePct: number | null;
  salesAccuracyPct: number | null;
  scrapedTransactions: number;
  webhookChecks: number;
  transactionDifference: number;
  transactionDifferencePct: number | null;
  transactionAccuracyPct: number | null;
  nonClosedChecks: number;
  nonClosedSalesCents: number;
  preWebhookStoreDays: number;
  preWebhookSalesCents: number;
  preWebhookTransactions: number;
  sourceSystems: string[];
};

export type DunnDataValidationStore = {
  storeId: string;
  storeName: string;
  status: DunnDataValidationStatus;
  scrapedAvailable: boolean;
  scrapedNoData: boolean;
  scrapedSalesCents: number | null;
  scrapedTransactions: number | null;
  webhookAvailable: boolean;
  rawWebhookSalesCents: number | null;
  excludedGiftCardCents: number;
  webhookSalesCents: number | null;
  webhookChecks: number | null;
  salesDifferenceCents: number | null;
  salesDifferencePct: number | null;
  transactionDifference: number | null;
  transactionDifferencePct: number | null;
  nonClosedChecks: number;
  nonClosedSalesCents: number;
  sourceSystems: string[];
  latestWebhookIngestedAtUtc: string | null;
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
    comparisonStartDate: string;
    endDate: string;
    referenceFirstDate: string | null;
    referenceLastDate: string | null;
    webhookFirstDate: string | null;
    webhookLastDate: string | null;
  };
  freshness: {
    latestWebhookIngestedAtUtc: string | null;
  };
  definitions: {
    reference: string;
    webhook: string;
    comparison: string;
    giftCardExclusion: string;
    transactionComparison: string;
    preWebhookHandling: string;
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
  | "sourceSystems"
> & {
  sourceSystems: Set<string>;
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

function normalizedStoreId(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) return raw;
  return String(Number.parseInt(raw, 10));
}

function storeDayKey(storeId: string, businessDate: string): string {
  return `${normalizedStoreId(storeId)}|${businessDate}`;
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
    scrapedStoreDays: 0,
    scrapedPositiveStoreDays: 0,
    scrapedNoDataStoreDays: 0,
    webhookStoreDays: 0,
    matchedStoreDays: 0,
    coveredPositiveStoreDays: 0,
    missingWebhookStoreDays: 0,
    webhookOnlyStoreDays: 0,
    exactSalesStoreDays: 0,
    withinOnePctSalesStoreDays: 0,
    withinOnePctTransactionStoreDays: 0,
    scrapedSalesCents: 0,
    rawWebhookSalesCents: 0,
    excludedGiftCardCents: 0,
    webhookSalesCents: 0,
    scrapedTransactions: 0,
    webhookChecks: 0,
    nonClosedChecks: 0,
    nonClosedSalesCents: 0,
    preWebhookStoreDays: 0,
    preWebhookSalesCents: 0,
    preWebhookTransactions: 0,
    sourceSystems: new Set<string>(),
  };
}

function addPreWebhookReference(
  metric: MetricBuilder,
  scraped: DunnScrapedStoreDay | undefined,
) {
  if (!scraped || scraped.noData) return;
  metric.preWebhookStoreDays += 1;
  metric.preWebhookSalesCents += scraped.salesCents;
  metric.preWebhookTransactions += scraped.transactions;
}

function addStoreDay(
  metric: MetricBuilder,
  scraped: DunnScrapedStoreDay | undefined,
  webhook: DunnWebhookStoreDay | undefined,
) {
  const hasScrape = Boolean(scraped && !scraped.noData);
  const positiveScrape = Boolean(
    hasScrape &&
    scraped &&
    (scraped.salesCents !== 0 || scraped.transactions !== 0),
  );

  if (scraped?.noData) metric.scrapedNoDataStoreDays += 1;
  if (hasScrape && scraped) {
    metric.scrapedStoreDays += 1;
    metric.scrapedPositiveStoreDays += positiveScrape ? 1 : 0;
    metric.scrapedSalesCents += scraped.salesCents;
    metric.scrapedTransactions += scraped.transactions;
  }

  if (webhook) {
    metric.webhookStoreDays += 1;
    metric.rawWebhookSalesCents += webhook.closedSalesCents;
    metric.excludedGiftCardCents += webhook.excludedGiftCardCents;
    metric.webhookSalesCents += webhook.adjustedClosedSalesCents;
    metric.webhookChecks += webhook.closedCheckCount;
    metric.nonClosedChecks += webhook.nonClosedCheckCount;
    metric.nonClosedSalesCents += webhook.nonClosedSalesCents;
    for (const source of webhook.sourceSystems) {
      metric.sourceSystems.add(source);
    }
  }

  if (hasScrape && webhook && scraped) {
    metric.matchedStoreDays += 1;
    if (webhook.adjustedClosedSalesCents === scraped.salesCents) {
      metric.exactSalesStoreDays += 1;
    }
    if (withinOnePct(webhook.adjustedClosedSalesCents, scraped.salesCents)) {
      metric.withinOnePctSalesStoreDays += 1;
    }
    if (withinOnePct(webhook.closedCheckCount, scraped.transactions)) {
      metric.withinOnePctTransactionStoreDays += 1;
    }
  }

  const hasClosedWebhook = Boolean(
    webhook &&
    (webhook.closedCheckCount !== 0 || webhook.closedSalesCents !== 0),
  );
  if (positiveScrape && hasClosedWebhook) {
    metric.coveredPositiveStoreDays += 1;
  } else if (positiveScrape) {
    metric.missingWebhookStoreDays += 1;
  }
  if (webhook && !hasScrape) metric.webhookOnlyStoreDays += 1;
}

function metricOutput(metric: MetricBuilder): DunnDataValidationMetric {
  const salesDifferenceCents =
    metric.webhookSalesCents - metric.scrapedSalesCents;
  const transactionDifference =
    metric.webhookChecks - metric.scrapedTransactions;
  return {
    ...metric,
    sourceSystems: [...metric.sourceSystems].sort(),
    coveragePct: percentage(
      metric.coveredPositiveStoreDays,
      metric.scrapedPositiveStoreDays,
    ),
    exactSalesStoreDayPct: percentage(
      metric.exactSalesStoreDays,
      metric.matchedStoreDays,
    ),
    withinOnePctSalesStoreDayPct: percentage(
      metric.withinOnePctSalesStoreDays,
      metric.matchedStoreDays,
    ),
    withinOnePctTransactionStoreDayPct: percentage(
      metric.withinOnePctTransactionStoreDays,
      metric.matchedStoreDays,
    ),
    salesDifferenceCents,
    salesDifferencePct: percentage(
      salesDifferenceCents,
      metric.scrapedSalesCents,
    ),
    salesAccuracyPct: accuracy(
      metric.webhookSalesCents,
      metric.scrapedSalesCents,
    ),
    transactionDifference,
    transactionDifferencePct: percentage(
      transactionDifference,
      metric.scrapedTransactions,
    ),
    transactionAccuracyPct: accuracy(
      metric.webhookChecks,
      metric.scrapedTransactions,
    ),
  };
}

function statusForMetric(
  metric: DunnDataValidationMetric,
  input: { pending?: boolean; preWebhookOnly?: boolean } = {},
): DunnDataValidationStatus {
  if (input.preWebhookOnly) return "pre_webhook";
  if (input.pending) return "pending";
  if (metric.scrapedStoreDays === 0 && metric.webhookStoreDays === 0) {
    return "no_data";
  }
  const salesWithinTolerance =
    metric.salesDifferencePct !== null &&
    Math.abs(metric.salesDifferencePct) <= 1;
  const transactionsWithinTolerance =
    metric.transactionDifferencePct !== null &&
    Math.abs(metric.transactionDifferencePct) <= 1;
  if (
    metric.missingWebhookStoreDays === 0 &&
    metric.webhookOnlyStoreDays === 0 &&
    salesWithinTolerance &&
    transactionsWithinTolerance
  ) {
    return "healthy";
  }
  return "review";
}

function storeStatus(
  businessDate: string,
  endDate: string,
  scraped: DunnScrapedStoreDay | undefined,
  webhook: DunnWebhookStoreDay | undefined,
): DunnDataValidationStatus {
  if (businessDate < WEBHOOK_START_DATE) return "pre_webhook";
  if (businessDate === endDate) return "pending";
  const hasScrape = Boolean(scraped && !scraped.noData);
  if (!hasScrape && !webhook) return "no_data";
  if (hasScrape && scraped && !webhook) {
    return scraped.salesCents === 0 && scraped.transactions === 0
      ? "healthy"
      : "review";
  }
  if (!hasScrape || !scraped || !webhook) return "review";
  return withinOnePct(webhook.adjustedClosedSalesCents, scraped.salesCents) &&
    withinOnePct(webhook.closedCheckCount, scraped.transactions)
    ? "healthy"
    : "review";
}

function storeOutput(
  businessDate: string,
  endDate: string,
  scraped: DunnScrapedStoreDay | undefined,
  webhook: DunnWebhookStoreDay | undefined,
): DunnDataValidationStore {
  const scrapedAvailable = Boolean(scraped && !scraped.noData);
  const scrapedSalesCents = scrapedAvailable
    ? (scraped?.salesCents ?? 0)
    : null;
  const scrapedTransactions = scrapedAvailable
    ? (scraped?.transactions ?? 0)
    : null;
  const rawWebhookSalesCents = webhook?.closedSalesCents ?? null;
  const excludedGiftCardCents = webhook?.excludedGiftCardCents ?? 0;
  const webhookSalesCents = webhook?.adjustedClosedSalesCents ?? null;
  const webhookChecks = webhook?.closedCheckCount ?? null;
  const salesDifferenceCents =
    scrapedSalesCents === null && webhookSalesCents === null
      ? null
      : (webhookSalesCents ?? 0) - (scrapedSalesCents ?? 0);
  const transactionDifference =
    scrapedTransactions === null && webhookChecks === null
      ? null
      : (webhookChecks ?? 0) - (scrapedTransactions ?? 0);
  return {
    storeId: normalizedStoreId(scraped?.storeId ?? webhook?.storeId ?? ""),
    storeName:
      scraped?.storeName || webhook?.storeName || "Unknown Dunn Brothers store",
    status: storeStatus(businessDate, endDate, scraped, webhook),
    scrapedAvailable,
    scrapedNoData: Boolean(scraped?.noData),
    scrapedSalesCents,
    scrapedTransactions,
    webhookAvailable: Boolean(webhook),
    rawWebhookSalesCents,
    excludedGiftCardCents,
    webhookSalesCents,
    webhookChecks,
    salesDifferenceCents,
    salesDifferencePct:
      salesDifferenceCents === null || scrapedSalesCents === null
        ? null
        : percentage(salesDifferenceCents, scrapedSalesCents),
    transactionDifference,
    transactionDifferencePct:
      transactionDifference === null || scrapedTransactions === null
        ? null
        : percentage(transactionDifference, scrapedTransactions),
    nonClosedChecks: webhook?.nonClosedCheckCount ?? 0,
    nonClosedSalesCents: webhook?.nonClosedSalesCents ?? 0,
    sourceSystems: webhook?.sourceSystems ?? [],
    latestWebhookIngestedAtUtc: webhook?.latestIngestedAt ?? null,
  };
}

function reportStatusDetail(
  status: DunnDataValidationStatus,
  summary: DunnDataValidationMetric,
): string {
  if (status === "healthy") {
    return "Completed Dunn business dates are within the validation tolerance.";
  }
  if (status === "no_data") {
    return "No comparable Dunn scrape or webhook rows were found.";
  }
  if (status === "pending") {
    return "The latest Dunn business date may still receive webhook updates.";
  }
  if (status === "pre_webhook") {
    return "The selected period predates the Dunn webhook feed.";
  }
  return `${summary.missingWebhookStoreDays} positive scraped store-days have no closed webhook checks.`;
}

export function buildDunnDataValidationResponse(
  webhookRows: DunnWebhookStoreDay[],
  scrapedRows: DunnScrapedStoreDay[],
  endDate: string,
  now = new Date(),
): DunnDataValidationResponse {
  const webhookByStoreDay = new Map(
    webhookRows.map((row) => [storeDayKey(row.storeId, row.businessDate), row]),
  );
  const scrapedByStoreDay = new Map(
    scrapedRows.map((row) => [storeDayKey(row.storeId, row.businessDate), row]),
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
  const allKeys = new Set([
    ...webhookByStoreDay.keys(),
    ...scrapedByStoreDay.keys(),
  ]);

  for (const key of allKeys) {
    const webhook = webhookByStoreDay.get(key);
    const scraped = scrapedByStoreDay.get(key);
    const businessDate = scraped?.businessDate ?? webhook?.businessDate ?? "";
    if (!businessDate || businessDate > endDate) continue;
    const month = monthBuilders.get(businessDate.slice(0, 7));
    const day = dayBuilders.get(businessDate);

    if (businessDate < WEBHOOK_START_DATE) {
      addPreWebhookReference(summaryBuilder, scraped);
      if (month) addPreWebhookReference(month, scraped);
      if (day) addPreWebhookReference(day, scraped);
    } else {
      addStoreDay(summaryBuilder, scraped, webhook);
      if (month) addStoreDay(month, scraped, webhook);
      if (day) addStoreDay(day, scraped, webhook);
    }

    if (recentDateSet.has(businessDate)) {
      dayStores
        .get(businessDate)
        ?.push(storeOutput(businessDate, endDate, scraped, webhook));
    }
  }

  const summary = metricOutput(summaryBuilder);
  const status = statusForMetric(summary);
  const months = [...monthBuilders.entries()].map(([month, builder]) => {
    const metric = metricOutput(builder);
    return {
      month,
      status: statusForMetric(metric),
      ...metric,
    };
  });
  const days = recentDates.map((businessDate) => {
    const metric = metricOutput(dayBuilders.get(businessDate) ?? emptyMetric());
    const preWebhookOnly = businessDate < WEBHOOK_START_DATE;
    return {
      businessDate,
      status: statusForMetric(metric, {
        pending: businessDate === endDate && !preWebhookOnly,
        preWebhookOnly,
      }),
      ...metric,
      stores: (dayStores.get(businessDate) ?? []).sort(
        (left, right) => Number(left.storeId) - Number(right.storeId),
      ),
    };
  });
  const referenceRange = dateRange(scrapedRows.map((row) => row.businessDate));
  const webhookRange = dateRange(webhookRows.map((row) => row.businessDate));

  return {
    brandKey: BRAND_KEY,
    generatedAtUtc: now.toISOString(),
    status,
    statusDetail: reportStatusDetail(status, summary),
    range: {
      startDate: START_DATE,
      comparisonStartDate: WEBHOOK_START_DATE,
      endDate,
      referenceFirstDate: referenceRange.firstDate,
      referenceLastDate: referenceRange.lastDate,
      webhookFirstDate: webhookRange.firstDate,
      webhookLastDate: webhookRange.lastDate,
    },
    freshness: {
      latestWebhookIngestedAtUtc: latestTimestamp(
        webhookRows.map((row) => row.latestIngestedAt),
      ),
    },
    definitions: {
      reference: "Neon public.plum_daily_store_sales (dunn_brothers, plum_pos)",
      webhook: "Athena gcp_bronze.dunn_checks_combined_latest",
      comparison:
        "Store and business-date net sales using closed webhook checks after gift-card exclusions",
      giftCardExclusion:
        "Subtracts GiftCardActivate, GiftCardAddValue, and BulkGiftCard item amounts; raw webhook sales remain available for audit",
      transactionComparison:
        "Direct Plum transactions compared with closed webhook check count",
      preWebhookHandling:
        "January 1-18 scrape rows are shown as pre-webhook and excluded from accuracy",
      timing: "Runs through T-1 in America/Los_Angeles; T-1 remains pending",
    },
    summary,
    days,
    months,
  };
}

async function fetchWebhookStoreDays(
  endDate: string,
  refresh: boolean,
): Promise<DunnWebhookStoreDay[]> {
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
    closedCheckCount: integer(row.closed_check_count),
    closedSalesCents: integer(row.closed_sales_cents),
    excludedGiftCardCents: integer(row.excluded_gift_card_cents),
    adjustedClosedSalesCents: integer(row.adjusted_closed_sales_cents),
    nonClosedCheckCount: integer(row.non_closed_check_count),
    nonClosedSalesCents: integer(row.non_closed_sales_cents),
    sourceSystems: String(row.source_systems ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    latestIngestedAt: row.latest_ingested_at
      ? String(row.latest_ingested_at)
      : null,
  }));
}

async function fetchScrapedStoreDays(
  endDate: string,
): Promise<DunnScrapedStoreDay[]> {
  const result = await pool.query<{
    store_id: string;
    store_name: string;
    business_date: string;
    transactions: number;
    sales_cents: string;
    no_data: boolean;
    source: string;
  }>(
    `
      SELECT
        CAST(
          COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
          AS text
        ) AS store_id,
        COALESCE(NULLIF(s.display_name, ''), s.store_key) AS store_name,
        d.business_date::text AS business_date,
        d.trans_count::int AS transactions,
        round(d.net_sales::numeric * 100)::bigint::text AS sales_cents,
        COALESCE(d.no_data, false) AS no_data,
        d.source
      FROM public.plum_daily_store_sales AS d
      INNER JOIN public.stores AS s
        ON s.id = d.store_id
       AND s.brand_key = d.brand_key
      WHERE d.brand_key = $1
        AND d.source = 'plum_pos'
        AND s.store_key ~ '^[0-9]+$'
        AND d.business_date BETWEEN $2::date AND $3::date
      ORDER BY d.business_date, store_id
    `,
    [BRAND_KEY, START_DATE, endDate],
  );

  return result.rows.map((row) => ({
    storeId: normalizedStoreId(row.store_id),
    storeName: row.store_name,
    businessDate: row.business_date,
    transactions: integer(row.transactions),
    salesCents: integer(row.sales_cents),
    noData: Boolean(row.no_data),
    source: row.source,
  }));
}

async function loadDunnDataValidation(
  refresh: boolean,
): Promise<DunnDataValidationResponse> {
  const endDate = dunnDataValidationEndDate();
  const [webhookRows, scrapedRows] = await Promise.all([
    fetchWebhookStoreDays(endDate, refresh),
    fetchScrapedStoreDays(endDate),
  ]);
  return buildDunnDataValidationResponse(webhookRows, scrapedRows, endDate);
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
