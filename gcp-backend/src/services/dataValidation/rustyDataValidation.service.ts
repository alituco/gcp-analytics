import { pool } from "../../config/db";
import { runAthenaQuery } from "../athena/athena.service";

const BRAND_KEY = "rusty_taco";
const START_DATE = "2024-07-01";
const BUSINESS_TIMEZONE = "America/Los_Angeles";
const ATHENA_TIMEOUT_MS = 300_000;
export type RustyDataValidationComparisonSource = "plum_pos" | "altametrics";
const COMPARISON_SOURCE_SYSTEMS = [
  "plum_pos",
  "altametrics",
] as const satisfies readonly RustyDataValidationComparisonSource[];
const COMPARISON_SOURCE_SYSTEM_SET = new Set<string>(COMPARISON_SOURCE_SYSTEMS);
const MATERIALIZED_STORE_DAY_TABLE = athenaTableName(
  process.env.DATA_VALIDATION_ATHENA_STORE_DAY_TABLE ??
    "gcp_silver.rusty_validation_store_day_v1",
);
const CACHE_TTL_MS = Number(
  process.env.DATA_VALIDATION_CACHE_TTL_MS ?? 6 * 60 * 60 * 1000,
);

type AthenaStoreDay = {
  storeId: string;
  businessDate: string;
  checkCount: number;
  checkSalesCents: number;
  itemRows: number;
  itemCheckCount: number;
  itemSalesCents: number;
  reconciledItemSalesCents: number;
  excludedGiftCardCents: number;
  excludedDispatchTipCents: number;
  materializedAt: string;
};

type NeonStoreDay = {
  storeId: string;
  storeName: string;
  businessDate: string;
  transactions: number;
  salesCents: number;
  source: string;
};

type MetricBuilder = {
  historicalStoreDays: number;
  historicalRows: number;
  historicalOriginalSalesCents: number;
  historicalAdjustedSalesCents: number;
  comparableStoreDays: number;
  coveredPositiveStoreDays: number;
  exactSalesStoreDays: number;
  withinOnePctSalesStoreDays: number;
  originalSalesCents: number;
  adjustedSalesCents: number;
};

type MonthBuilder = {
  month: string;
  reference: {
    storeDays: number;
    positiveStoreDays: number;
    netSalesCents: number;
    transactions: number;
    sources: Set<string>;
  };
  checks: MetricBuilder;
  items: MetricBuilder;
};

export type ValidationAvailability =
  | "complete"
  | "partial"
  | "unavailable"
  | "no_reference";

export type ValidationMetric = {
  availability: ValidationAvailability;
  // Only reference rows with sales or transactions require source activity.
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

export type RustyDataValidationMonth = {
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

export type RustyDataValidationDay = {
  businessDate: string;
  reference: RustyDataValidationMonth["reference"];
  checks: ValidationMetric;
  items: ValidationMetric;
  stores: RustyDataValidationStoreComparison[];
};

export type RustyDataValidationStoreMetric = {
  adjustedSalesCents: number | null;
  differenceCents: number | null;
  historicalRows: number | null;
  rowDifference: number | null;
  sourcePresent: boolean;
  covered: boolean;
};

export type RustyDataValidationStoreComparison = {
  storeId: string;
  storeName: string;
  referenceSalesCents: number;
  referenceTransactions: number;
  checks: RustyDataValidationStoreMetric;
  items: RustyDataValidationStoreMetric;
};

export type RustyDataValidationResponse = {
  brandKey: typeof BRAND_KEY;
  generatedAtUtc: string;
  materializedAtUtc: string | null;
  freshness: {
    targetThroughDate: string;
    materializedThroughDate: string | null;
    stale: boolean;
    missingStoreDays: number;
  };
  comparisonScope: {
    includedSources: RustyDataValidationComparisonSource[];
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
  days: RustyDataValidationDay[];
  months: RustyDataValidationMonth[];
};

type CacheEntry = {
  expiresAt: number;
  value: RustyDataValidationResponse;
};

let cached: CacheEntry | null = null;
let inFlight: Promise<RustyDataValidationResponse> | null = null;
let inFlightRefresh = false;

function athenaTableName(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(normalized)) {
    throw new Error(`Invalid Athena table name: ${value}`);
  }
  return normalized;
}

function integer(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function percentage(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return (numerator / denominator) * 100;
}

function accuracy(actual: number, expected: number): number | null {
  if (expected === 0) return null;
  return Math.max(
    0,
    100 - (Math.abs(actual - expected) / Math.abs(expected)) * 100,
  );
}

function normalizedStoreId(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) return raw;
  return String(Number.parseInt(raw, 10)).padStart(4, "0");
}

function storeDayKey(storeId: string, businessDate: string): string {
  return `${storeId}|${businessDate}`;
}

function referenceHasActivity(reference: NeonStoreDay): boolean {
  return reference.salesCents !== 0 || reference.transactions !== 0;
}

function emptyMetric(): MetricBuilder {
  return {
    historicalStoreDays: 0,
    historicalRows: 0,
    historicalOriginalSalesCents: 0,
    historicalAdjustedSalesCents: 0,
    comparableStoreDays: 0,
    coveredPositiveStoreDays: 0,
    exactSalesStoreDays: 0,
    withinOnePctSalesStoreDays: 0,
    originalSalesCents: 0,
    adjustedSalesCents: 0,
  };
}

function emptyMonth(month: string): MonthBuilder {
  return {
    month,
    reference: {
      storeDays: 0,
      positiveStoreDays: 0,
      netSalesCents: 0,
      transactions: 0,
      sources: new Set<string>(),
    },
    checks: emptyMetric(),
    items: emptyMetric(),
  };
}

function monthKeys(startDate: string, endDate: string): string[] {
  const start = new Date(`${startDate.slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(`${endDate.slice(0, 7)}-01T00:00:00Z`);
  const result: string[] = [];
  for (
    const cursor = new Date(start);
    cursor <= end;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  ) {
    result.push(cursor.toISOString().slice(0, 7));
  }
  return result;
}

export function dataValidationEndDate(now = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const localToday = new Date(
    Date.UTC(value("year"), value("month") - 1, value("day")),
  );
  localToday.setUTCDate(localToday.getUTCDate() - 1);
  return localToday.toISOString().slice(0, 10);
}

function dateRange(values: string[]): {
  firstDate: string | null;
  lastDate: string | null;
} {
  const sorted = values.filter(Boolean).sort();
  return {
    firstDate: sorted[0] ?? null,
    lastDate: sorted.at(-1) ?? null,
  };
}

function excludedComparisonScope(
  rows: NeonStoreDay[],
): RustyDataValidationResponse["comparisonScope"]["excluded"] {
  const range = dateRange(rows.map((row) => row.businessDate));
  return {
    sources: [...new Set(rows.map((row) => row.source))].sort(),
    storeDays: rows.length,
    positiveStoreDays: rows.filter(
      (row) => row.salesCents !== 0 || row.transactions !== 0,
    ).length,
    netSalesCents: rows.reduce((sum, row) => sum + row.salesCents, 0),
    transactions: rows.reduce((sum, row) => sum + row.transactions, 0),
    firstDate: range.firstDate,
    lastDate: range.lastDate,
  };
}

function athenaUtcTimestamp(value: string | null | undefined): string | null {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }
  return trimmed;
}

function toValidationMetric(
  metric: MetricBuilder,
  reference: MonthBuilder["reference"],
): ValidationMetric {
  const hasReference = reference.storeDays > 0;
  const hasSource = metric.comparableStoreDays > 0;
  const missingStoreDays = Math.max(
    0,
    reference.positiveStoreDays - metric.coveredPositiveStoreDays,
  );
  const availability: ValidationAvailability = !hasReference
    ? "no_reference"
    : !hasSource
      ? "unavailable"
      : missingStoreDays > 0
        ? "partial"
        : "complete";
  const complete = availability === "complete";
  const differenceCents = complete
    ? metric.adjustedSalesCents - reference.netSalesCents
    : null;
  return {
    availability,
    expectedStoreDays: reference.positiveStoreDays,
    missingStoreDays,
    historicalStoreDays: metric.historicalStoreDays,
    historicalRows: metric.historicalRows,
    historicalOriginalSalesCents: metric.historicalOriginalSalesCents,
    historicalAdjustedSalesCents: metric.historicalAdjustedSalesCents,
    comparableStoreDays: metric.comparableStoreDays,
    coveredPositiveStoreDays: metric.coveredPositiveStoreDays,
    coveragePct: percentage(
      metric.coveredPositiveStoreDays,
      reference.positiveStoreDays,
    ),
    exactSalesStoreDays: metric.exactSalesStoreDays,
    exactSalesStoreDayPct: complete
      ? percentage(metric.exactSalesStoreDays, metric.comparableStoreDays)
      : null,
    withinOnePctSalesStoreDays: metric.withinOnePctSalesStoreDays,
    withinOnePctSalesStoreDayPct: complete
      ? percentage(
          metric.withinOnePctSalesStoreDays,
          metric.comparableStoreDays,
        )
      : null,
    originalSalesCents: hasSource ? metric.originalSalesCents : null,
    adjustedSalesCents: hasSource ? metric.adjustedSalesCents : null,
    differenceCents,
    differencePct:
      differenceCents === null
        ? null
        : percentage(differenceCents, reference.netSalesCents),
    accuracyPct: complete
      ? accuracy(metric.adjustedSalesCents, reference.netSalesCents)
      : null,
  };
}

async function fetchAthenaStoreDays(
  endDate: string,
  refresh = false,
): Promise<AthenaStoreDay[]> {
  const sql = `
SELECT
  store_id,
  CAST(business_date AS VARCHAR) AS business_date,
  check_count,
  check_sales_cents,
  item_rows,
  item_check_count,
  item_sales_cents,
  reconciled_item_sales_cents,
  excluded_gift_card_cents,
  excluded_dispatch_tip_cents,
  CAST(materialized_at AS VARCHAR) AS materialized_at
FROM ${MATERIALIZED_STORE_DAY_TABLE}
WHERE brand_key = '${BRAND_KEY}'
  AND business_date BETWEEN DATE '${START_DATE}' AND DATE '${endDate}'
ORDER BY 1, 2
  `.trim();

  const rows = await runAthenaQuery(sql, {
    timeoutMs: ATHENA_TIMEOUT_MS,
    ...(refresh ? { cacheTtlSeconds: 0 } : {}),
  });
  return rows.map((row) => ({
    storeId: normalizedStoreId(row.store_id),
    businessDate: String(row.business_date ?? ""),
    checkCount: integer(row.check_count),
    checkSalesCents: integer(row.check_sales_cents),
    itemRows: integer(row.item_rows),
    itemCheckCount: integer(row.item_check_count),
    itemSalesCents: integer(row.item_sales_cents),
    reconciledItemSalesCents: integer(row.reconciled_item_sales_cents),
    excludedGiftCardCents: integer(row.excluded_gift_card_cents),
    excludedDispatchTipCents: integer(row.excluded_dispatch_tip_cents),
    materializedAt: String(row.materialized_at ?? ""),
  }));
}

async function fetchNeonComparisonStoreDays(
  endDate: string,
): Promise<NeonStoreDay[]> {
  const result = await pool.query<{
    store_id: string;
    store_name: string;
    business_date: string;
    transactions: number;
    sales_cents: string;
    source: string;
  }>(
    `
      SELECT
        lpad(
          CAST(
            COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
            AS text
          ),
          4,
          '0'
        ) AS store_id,
        s.display_name AS store_name,
        d.business_date::text AS business_date,
        d.trans_count::int AS transactions,
        round(d.net_sales::numeric * 100)::bigint::text AS sales_cents,
        d.source
      FROM public.plum_daily_store_sales AS d
      INNER JOIN public.stores AS s
        ON s.id = d.store_id
      WHERE d.brand_key = $1
        AND s.brand_key = $1
        AND s.store_key ~ '^[0-9]+$'
        AND d.business_date BETWEEN $2::date AND $3::date
        AND COALESCE(d.no_data, false) = false
        AND d.source IN ('plum_pos', 'altametrics')
      ORDER BY 1, 2
    `,
    [BRAND_KEY, START_DATE, endDate],
  );

  return result.rows.map((row) => ({
    storeId: normalizedStoreId(row.store_id),
    storeName: String(row.store_name ?? "Unknown store"),
    businessDate: row.business_date,
    transactions: integer(row.transactions),
    salesCents: integer(row.sales_cents),
    source: String(row.source ?? "unknown"),
  }));
}

async function fetchExcludedNeonStoreDays(
  endDate: string,
): Promise<NeonStoreDay[]> {
  const result = await pool.query<{
    store_id: string;
    store_name: string;
    business_date: string;
    transactions: number;
    sales_cents: string;
    source: string;
  }>(
    `
      SELECT
        lpad(
          CAST(
            COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int
            AS text
          ),
          4,
          '0'
        ) AS store_id,
        s.display_name AS store_name,
        d.business_date::text AS business_date,
        d.trans_count::int AS transactions,
        round(d.net_sales::numeric * 100)::bigint::text AS sales_cents,
        d.source
      FROM public.plum_daily_store_sales AS d
      INNER JOIN public.stores AS s
        ON s.id = d.store_id
      WHERE d.brand_key = $1
        AND s.brand_key = $1
        AND s.store_key ~ '^[0-9]+$'
        AND d.business_date BETWEEN $2::date AND $3::date
        AND COALESCE(d.no_data, false) = false
        AND d.source NOT IN ('plum_pos', 'altametrics')
      ORDER BY 1, 2
    `,
    [BRAND_KEY, START_DATE, endDate],
  );

  return result.rows.map((row) => ({
    storeId: normalizedStoreId(row.store_id),
    storeName: String(row.store_name ?? "Unknown store"),
    businessDate: row.business_date,
    transactions: integer(row.transactions),
    salesCents: integer(row.sales_cents),
    source: String(row.source ?? "unknown"),
  }));
}

function addHistoricalTotals(month: MonthBuilder, row: AthenaStoreDay): void {
  const excluded = row.excludedGiftCardCents + row.excludedDispatchTipCents;
  if (row.checkCount > 0) {
    month.checks.historicalStoreDays += 1;
    month.checks.historicalRows += row.checkCount;
    month.checks.historicalOriginalSalesCents += row.checkSalesCents;
    month.checks.historicalAdjustedSalesCents += row.checkSalesCents - excluded;
  }
  if (row.itemRows > 0) {
    month.items.historicalStoreDays += 1;
    month.items.historicalRows += row.itemRows;
    month.items.historicalOriginalSalesCents += row.itemSalesCents;
    month.items.historicalAdjustedSalesCents +=
      row.reconciledItemSalesCents - excluded;
  }
}

function addComparableMetric(
  metric: MetricBuilder,
  input: {
    covered: boolean;
    positiveReference: boolean;
    originalSalesCents: number;
    adjustedSalesCents: number;
    referenceSalesCents: number;
  },
): void {
  if (!input.covered) return;
  metric.comparableStoreDays += 1;
  if (input.positiveReference) metric.coveredPositiveStoreDays += 1;
  metric.originalSalesCents += input.originalSalesCents;
  metric.adjustedSalesCents += input.adjustedSalesCents;
  if (input.adjustedSalesCents === input.referenceSalesCents) {
    metric.exactSalesStoreDays += 1;
  }
  const withinOnePct =
    input.referenceSalesCents === 0
      ? input.adjustedSalesCents === 0
      : Math.abs(
          (input.adjustedSalesCents - input.referenceSalesCents) /
            input.referenceSalesCents,
        ) <= 0.01;
  if (withinOnePct) metric.withinOnePctSalesStoreDays += 1;
}

function addReferenceComparison(
  period: MonthBuilder,
  reference: NeonStoreDay,
  historical: AthenaStoreDay | undefined,
) {
  const positiveReference = referenceHasActivity(reference);
  period.reference.storeDays += 1;
  period.reference.positiveStoreDays += positiveReference ? 1 : 0;
  period.reference.netSalesCents += reference.salesCents;
  period.reference.transactions += reference.transactions;
  period.reference.sources.add(reference.source);

  if (!historical) return;
  const excluded =
    historical.excludedGiftCardCents + historical.excludedDispatchTipCents;
  addComparableMetric(period.checks, {
    covered: historical.checkCount > 0,
    positiveReference,
    originalSalesCents: historical.checkSalesCents,
    adjustedSalesCents: historical.checkSalesCents - excluded,
    referenceSalesCents: reference.salesCents,
  });
  addComparableMetric(period.items, {
    covered: historical.itemCheckCount > 0,
    positiveReference,
    originalSalesCents: historical.itemSalesCents,
    adjustedSalesCents: historical.reconciledItemSalesCents - excluded,
    referenceSalesCents: reference.salesCents,
  });
}

function periodOutput(period: MonthBuilder) {
  const available = period.reference.storeDays > 0;
  return {
    reference: {
      available,
      storeDays: period.reference.storeDays,
      positiveStoreDays: period.reference.positiveStoreDays,
      netSalesCents: available ? period.reference.netSalesCents : null,
      transactions: available ? period.reference.transactions : null,
      sources: [...period.reference.sources].sort(),
    },
    checks: toValidationMetric(period.checks, period.reference),
    items: toValidationMetric(period.items, period.reference),
  };
}

function storeMetric(
  reference: NeonStoreDay,
  historical: AthenaStoreDay | undefined,
  mode: "checks" | "items",
): RustyDataValidationStoreMetric {
  const excluded = historical
    ? historical.excludedGiftCardCents + historical.excludedDispatchTipCents
    : 0;
  const sourceRows = historical
    ? mode === "checks"
      ? historical.checkCount
      : historical.itemCheckCount
    : 0;
  // An aggregate can exist solely because the other dataset has facts. Its
  // presence must not turn absent check/item facts into an observed zero.
  const sourcePresent = sourceRows > 0;
  const historicalRows = sourcePresent ? sourceRows : null;
  const adjustedSalesCents =
    sourcePresent && historical
      ? mode === "checks"
        ? historical.checkSalesCents - excluded
        : historical.reconciledItemSalesCents - excluded
      : null;

  return {
    adjustedSalesCents,
    differenceCents:
      adjustedSalesCents === null
        ? null
        : adjustedSalesCents - reference.salesCents,
    historicalRows,
    rowDifference:
      historicalRows === null ? null : historicalRows - reference.transactions,
    sourcePresent,
    covered: sourcePresent,
  };
}

function storeComparison(
  reference: NeonStoreDay,
  historical: AthenaStoreDay | undefined,
): RustyDataValidationStoreComparison {
  return {
    storeId: reference.storeId,
    storeName: reference.storeName,
    referenceSalesCents: reference.salesCents,
    referenceTransactions: reference.transactions,
    checks: storeMetric(reference, historical, "checks"),
    items: storeMetric(reference, historical, "items"),
  };
}

export function buildResponse(
  athenaRows: AthenaStoreDay[],
  neonRows: NeonStoreDay[],
  endDate: string,
): RustyDataValidationResponse {
  const scopedNeonRows = neonRows.filter(
    (row) => row.businessDate >= START_DATE && row.businessDate <= endDate,
  );
  const comparisonRows = scopedNeonRows.filter((row) =>
    COMPARISON_SOURCE_SYSTEM_SET.has(row.source),
  );
  const excludedRows = scopedNeonRows.filter(
    (row) => !COMPARISON_SOURCE_SYSTEM_SET.has(row.source),
  );
  const months = new Map(
    monthKeys(START_DATE, endDate).map((month) => [month, emptyMonth(month)]),
  );
  const recentDates = [
    ...new Set(comparisonRows.map((row) => row.businessDate)),
  ]
    .filter((date) => date <= endDate)
    .sort()
    .reverse()
    .slice(0, 5);
  const days = new Map(
    recentDates.map((businessDate) => [businessDate, emptyMonth(businessDate)]),
  );
  const recentStoreComparisons = new Map(
    recentDates.map((businessDate) => [
      businessDate,
      [] as RustyDataValidationStoreComparison[],
    ]),
  );
  const athenaByStoreDay = new Map<string, AthenaStoreDay>();
  const completeComparisonDates = new Map<string, boolean>();

  for (const row of athenaRows) {
    athenaByStoreDay.set(storeDayKey(row.storeId, row.businessDate), row);
    const month = months.get(row.businessDate.slice(0, 7));
    if (month) addHistoricalTotals(month, row);
    const day = days.get(row.businessDate);
    if (day) addHistoricalTotals(day, row);
  }

  for (const reference of comparisonRows) {
    const month = months.get(reference.businessDate.slice(0, 7));
    if (!month) continue;
    const historical = athenaByStoreDay.get(
      storeDayKey(reference.storeId, reference.businessDate),
    );
    completeComparisonDates.set(
      reference.businessDate,
      (completeComparisonDates.get(reference.businessDate) ?? true) &&
        Boolean(
          !referenceHasActivity(reference) ||
          (historical &&
            historical.checkCount > 0 &&
            historical.itemCheckCount > 0),
        ),
    );
    addReferenceComparison(month, reference, historical);
    const day = days.get(reference.businessDate);
    if (day) {
      addReferenceComparison(day, reference, historical);
      recentStoreComparisons
        .get(reference.businessDate)
        ?.push(storeComparison(reference, historical));
    }
  }

  const outputMonths = [...months.values()].map((month) => {
    return {
      month: month.month,
      ...periodOutput(month),
    };
  });
  const outputDays = recentDates.map((businessDate) => ({
    businessDate,
    ...periodOutput(days.get(businessDate) ?? emptyMonth(businessDate)),
    stores: (recentStoreComparisons.get(businessDate) ?? []).sort((a, b) =>
      a.storeId.localeCompare(b.storeId),
    ),
  }));

  const summaryBuilder = emptyMonth("all");
  for (const month of months.values()) {
    summaryBuilder.reference.storeDays += month.reference.storeDays;
    summaryBuilder.reference.positiveStoreDays +=
      month.reference.positiveStoreDays;
    summaryBuilder.reference.netSalesCents += month.reference.netSalesCents;
    summaryBuilder.reference.transactions += month.reference.transactions;
    for (const key of ["checks", "items"] as const) {
      for (const field of Object.keys(month[key]) as Array<
        keyof MetricBuilder
      >) {
        summaryBuilder[key][field] += month[key][field];
      }
    }
  }

  const referenceRange = dateRange(
    comparisonRows.map((row) => row.businessDate),
  );
  const historicalRange = dateRange(athenaRows.map((row) => row.businessDate));
  const materializedRange = dateRange(
    athenaRows.map((row) => row.materializedAt),
  );
  // Judge freshness against the same recent comparison window shown in the UI.
  // A single current store must not hide missing stores or gaps on other dates;
  // old historical gaps remain visible in period coverage instead.
  const missingRecentStoreDays = outputDays.reduce(
    (sum, day) =>
      sum +
      day.stores.filter(
        (store) =>
          (store.referenceSalesCents !== 0 ||
            store.referenceTransactions !== 0) &&
          (!store.checks.sourcePresent || !store.items.sourcePresent),
      ).length,
    0,
  );
  const materializedThroughDate =
    [...completeComparisonDates]
      .filter(([, complete]) => complete)
      .map(([businessDate]) => businessDate)
      .sort()
      .at(-1) ?? null;

  return {
    brandKey: BRAND_KEY,
    generatedAtUtc: new Date().toISOString(),
    materializedAtUtc: athenaUtcTimestamp(materializedRange.lastDate),
    freshness: {
      targetThroughDate: endDate,
      materializedThroughDate,
      stale:
        outputDays.length > 0 &&
        (missingRecentStoreDays > 0 ||
          materializedThroughDate === null ||
          materializedThroughDate < endDate),
      missingStoreDays: missingRecentStoreDays,
    },
    comparisonScope: {
      includedSources: [...COMPARISON_SOURCE_SYSTEMS],
      excluded: excludedComparisonScope(excludedRows),
    },
    range: {
      startDate: START_DATE,
      endDate,
      referenceFirstDate: referenceRange.firstDate,
      referenceLastDate: referenceRange.lastDate,
      historicalFirstDate: historicalRange.firstDate,
      historicalLastDate: historicalRange.lastDate,
    },
    definitions: {
      reference:
        "Neon public.plum_daily_store_sales limited to plum_pos and altametrics",
      historicalChecks: "Athena gcp_silver.rusty_checks_materialized_v1",
      historicalItems: "Athena gcp_silver.rusty_items_materialized_v1",
      itemReconciliation:
        "Check net sales for checks represented in the materialized item facts",
      materializedStoreDays: `Athena ${MATERIALIZED_STORE_DAY_TABLE}`,
      excludedGiftCardPosIds: ["2569", "2571"],
      excludedDispatchTipPosIds: ["2247", "9999993"],
    },
    summary: {
      referenceSalesCents: summaryBuilder.reference.netSalesCents,
      checks: toValidationMetric(
        summaryBuilder.checks,
        summaryBuilder.reference,
      ),
      items: toValidationMetric(summaryBuilder.items, summaryBuilder.reference),
    },
    days: outputDays,
    months: outputMonths,
  };
}

async function loadRustyDataValidation(
  refresh = false,
): Promise<RustyDataValidationResponse> {
  const endDate = dataValidationEndDate();
  const [athenaRows, comparisonRows, excludedRows] = await Promise.all([
    fetchAthenaStoreDays(endDate, refresh),
    fetchNeonComparisonStoreDays(endDate),
    fetchExcludedNeonStoreDays(endDate),
  ]);
  return buildResponse(
    athenaRows,
    [...comparisonRows, ...excludedRows],
    endDate,
  );
}

export async function getRustyDataValidation(input?: {
  refresh?: boolean;
}): Promise<RustyDataValidationResponse> {
  if (!input?.refresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (inFlight) {
    if (!input?.refresh || inFlightRefresh) return inFlight;
    // A normal load can still return Athena's cached rows. An explicit refresh
    // waits for that request, then coalesces onto a fresh uncached load.
    await inFlight.catch(() => undefined);
    return getRustyDataValidation({ refresh: true });
  }

  inFlightRefresh = input?.refresh === true;
  inFlight = loadRustyDataValidation(inFlightRefresh)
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
      inFlightRefresh = false;
    });
  return inFlight;
}
