import { pool } from "../../config/db";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import {
  listLaborDailyEvidence,
  listMetricIngestionObservations,
} from "../../repositories/metricQuality.repo";
import { invoiceActivityLookbackStartDate } from "../dataQuality/metricEligibility.service";
import { getMomosRatingsMap } from "../momos/momos.service";
import {
  attachCanonicalSalesToLaborEvidence,
  evaluateScorecardInvoicePurchases,
  evaluateScorecardLabor,
  DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY,
  DEFAULT_SCORECARD_LABOR_POLICY,
  type ScorecardInvoicePurchasesMetric,
  type ScorecardInvoicePurchasesPolicy,
  type ScorecardLaborMetric,
  type ScorecardLaborPolicy,
  type ScorecardMetricAvailability,
  type ScorecardMetricReliability,
} from "./rustyFranchiseeScorecardReliability";

const BRAND_KEY = "rusty_taco";

export type ScorecardPeriod = "WTD" | "PTD" | "QTD" | "YTD";
export type ScorecardPeerType =
  | "system_avg"
  | "all_comp"
  | "similar_sqft"
  | "net_sales_quartile"
  | "labor_hours_quartile"
  | "cogs_quartile"
  | "invoice_quartile";
export type ScorecardStatus =
  | "above_average"
  | "average"
  | "below_average"
  | "not_comp_or_no_data"
  | "no_ly_baseline";

export type ScorecardMetricRank = {
  totalRank: number | null;
  totalCount: number;
  cohortRank: number | null;
  cohortCount: number;
};

type PeriodWindow = {
  period: ScorecardPeriod;
  startDate: string;
  endDate: string;
  lyStartDate: string;
  lyEndDate: string;
};

type StoreMeta = {
  storePk: number;
  storeId: string;
  storeName: string;
};

type PeriodRow = {
  store_id: number;
  cur_sales: number;
  ly_sales: number;
  cur_day_count: number;
  ly_day_count: number;
  has_cur: boolean;
  has_ly: boolean;
};

type ChannelSalesRow = {
  rev_center_id: string;
  net_sales_cents: string;
};

export type FranchiseeScorecardPeriodMetric = {
  period: ScorecardPeriod;
  startDate: string;
  endDate: string;
  lyStartDate: string;
  lyEndDate: string;
  storeCompPct: number | null;
  peerAvgCompPct: number | null;
  deltaPctPoints: number | null;
  percentile: number | null;
  peerStoreCount: number;
  storeNetSales: number | null;
  storeLyNetSales: number | null;
  peerAvgNetSales: number | null;
  storeSqft: number | null;
  peerAvgSqft: number | null;
  storeLaborHours: number | null;
  peerAvgLaborHours: number | null;
  storeLaborPct: number | null;
  peerAvgLaborPct: number | null;
  compMin: number | null;
  compMedian: number | null;
  compMax: number | null;
  netSalesMin: number | null;
  netSalesMedian: number | null;
  netSalesMax: number | null;
  cogsPctMin: number | null;
  cogsPctMedian: number | null;
  cogsPctMax: number | null;
  invoicePurchasesPctMin: number | null;
  invoicePurchasesPctMedian: number | null;
  invoicePurchasesPctMax: number | null;
  laborPctMin: number | null;
  laborPctMedian: number | null;
  laborPctMax: number | null;
  compRank: ScorecardMetricRank;
  netSalesRank: ScorecardMetricRank;
  invoiceSpendRank: ScorecardMetricRank;
  invoicePurchasesRank: ScorecardMetricRank;
  storeInvoiceSpend: number | null;
  storeLyInvoiceSpend: number | null;
  peerAvgInvoiceSpend: number | null;
  storeInvoicePurchases: number | null;
  storeLyInvoicePurchases: number | null;
  peerAvgInvoicePurchases: number | null;
  laborPeerStoreCount: number;
  invoicePurchasesPeerStoreCount: number;
  laborPeerBenchmarkAvailable: boolean;
  invoicePurchasesPeerBenchmarkAvailable: boolean;
  laborReliability: ScorecardMetricReliability;
  invoicePurchasesReliability: ScorecardMetricReliability;
  status: ScorecardStatus;
};

export type RustyFranchiseeScorecardResponse = {
  brand: "rusty_taco";
  asOf: string;
  selectedStoreId: number;
  selectedPeriod: ScorecardPeriod;
  periods: ScorecardPeriod[];
  store: {
    storeId: string;
    storeIdNum: number;
    storeName: string;
  };
  guestSatisfaction: {
    momosScore: number | null;
    momosScoreMin: number | null;
    momosScoreMax: number | null;
    googleReviewsAvg: number | null;
    negativeMentions: number;
    surveyResponses: number;
    reviewPeriodStart: string | null;
    reviewPeriodEnd: string | null;
  };
  cateringOffPremise: {
    cateringSalesPct: number | null;
    onlineOrdersPct: number | null;
    inStoreOrdersPct: number | null;
  };
  overview: FranchiseeScorecardPeriodMetric;
  byPeriod: FranchiseeScorecardPeriodMetric[];
};

const PERIODS: ScorecardPeriod[] = ["WTD", "PTD", "QTD", "YTD"];
const AVERAGE_BAND_PCT_POINTS = 1;
const MIN_LY_COVERAGE_RATIO_FOR_COMP = 0.8;
const INVOICE_PURCHASES_FOOD_BEVERAGE_CATEGORIES: string[] = [
  "ALCOHOL",
  "BAR MIX",
  "BEEF",
  "BEVERAGE",
  "BOTTLE/CAN BEER",
  "DAIRY",
  "DRAFT BEER",
  "DRY & CANNED GOODS",
  "OILS",
  "POULTRY",
  "PRODUCE",
  "PORK",
  "SEAFOOD",
  "TORTILLA",
  "WINE",
];

const CATERING_REV_CENTER_IDS = new Set(["3"]);
const ONLINE_ORDER_REV_CENTER_IDS = new Set([
  "777780", // OLO Delivery
  "777782", // OLO Dispatch
  "777784", // OLO Pickup
  "777788", // OLO UberEats Pickup
  "777789", // OLO Doordash Pickup
  "777791", // OLO Grubhub Pickup
  "777794", // OLO PostMates Pickup
]);
const IN_STORE_REV_CENTER_IDS = new Set([
  "1", // Dine-In
  "2", // TOGO
  "7", // TOGO (OHIO ONLY)
  "8", // Fundraising
]);

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function shiftWeeks(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n * 7);
  return toYMD(d);
}

function shiftDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return toYMD(d);
}

function startOfWeekMonday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return toYMD(d);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeRevCenterId(raw: unknown): string {
  const id = String(raw ?? "").trim();
  return id === "" ? "Unknown" : id;
}

function pctOrNull(cur: number, ly: number): number | null {
  if (ly <= 0) return null;
  return round1(((cur - ly) / Math.abs(ly)) * 100);
}

function hasComparableLyBaseline(row: PeriodRow): boolean {
  if (!row.has_cur || !row.has_ly) return false;
  if (row.cur_day_count <= 0 || row.ly_day_count <= 0) return false;
  if (row.ly_sales <= 0) return false;

  const minimumLyDays = Math.ceil(
    row.cur_day_count * MIN_LY_COVERAGE_RATIO_FOR_COMP,
  );
  return row.ly_day_count >= minimumLyDays;
}

function compPctOrNull(row: PeriodRow): number | null {
  if (!hasComparableLyBaseline(row)) return null;
  return pctOrNull(row.cur_sales, row.ly_sales);
}

function percentileOrNull(
  selected: number | null,
  values: number[],
): number | null {
  if (selected === null || values.length === 0) return null;
  let lt = 0;
  let eq = 0;
  for (const value of values) {
    if (value < selected) lt += 1;
    else if (value === selected) eq += 1;
  }
  const pct = ((lt + eq * 0.5) / values.length) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function avgOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return round1(sum / values.length);
}

function avgOrNullRaw(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return sum / values.length;
}

function quantileOrNull(values: number[], quantile: number): number | null {
  if (values.length === 0 || !Number.isFinite(quantile)) return null;
  const clampedQuantile = Math.max(0, Math.min(1, quantile));
  const sorted = values
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0] ?? null;

  const position = (sorted.length - 1) * clampedQuantile;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lowerValue = sorted[lowerIndex];
  const upperValue = sorted[upperIndex];
  if (lowerValue === undefined || upperValue === undefined) return null;
  if (lowerIndex === upperIndex) return lowerValue;

  const weight = position - lowerIndex;
  return lowerValue + (upperValue - lowerValue) * weight;
}

function rankDescOrNull(input: {
  selectedStorePk: number;
  valuesByStorePk: Map<number, number>;
}): { rank: number | null; count: number } {
  const ranked = [...input.valuesByStorePk.entries()]
    .filter(([storePk, value]) => {
      return Number.isFinite(storePk) && storePk > 0 && Number.isFinite(value);
    })
    .map(([storePk, value]) => ({ storePk, value }))
    .sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value;
      return a.storePk - b.storePk;
    });

  const count = ranked.length;
  if (count === 0) return { rank: null, count: 0 };

  const idx = ranked.findIndex((row) => row.storePk === input.selectedStorePk);
  if (idx < 0) return { rank: null, count };

  return { rank: idx + 1, count };
}

function buildMetricRank(input: {
  selectedStorePk: number;
  totalValuesByStorePk: Map<number, number>;
  cohortValuesByStorePk: Map<number, number>;
}): ScorecardMetricRank {
  const total = rankDescOrNull({
    selectedStorePk: input.selectedStorePk,
    valuesByStorePk: input.totalValuesByStorePk,
  });
  const cohort = rankDescOrNull({
    selectedStorePk: input.selectedStorePk,
    valuesByStorePk: input.cohortValuesByStorePk,
  });

  return {
    totalRank: total.rank,
    totalCount: total.count,
    cohortRank: cohort.rank,
    cohortCount: cohort.count,
  };
}

function centsToDollars(cents: number): number {
  return cents / 100;
}

function classifyPerformance(
  deltaPctPoints: number | null,
): Exclude<ScorecardStatus, "not_comp_or_no_data" | "no_ly_baseline"> {
  if (deltaPctPoints === null) return "average";
  if (deltaPctPoints > AVERAGE_BAND_PCT_POINTS) return "above_average";
  if (deltaPctPoints < -AVERAGE_BAND_PCT_POINTS) return "below_average";
  return "average";
}

function uniquePositiveInts(values: number[]): number[] {
  return [...new Set(values)]
    .filter((value) => Number.isFinite(value) && value > 0)
    .map((value) => Math.trunc(value));
}

async function getStoreMeta(storeIdNum: number): Promise<StoreMeta | null> {
  const { rows } = await pool.query<{
    store_pk: number;
    store_id: string;
    store_name: string;
  }>(
    `
SELECT
  s.id AS store_pk,
  COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') AS store_id,
  COALESCE(
    NULLIF(s.display_name, ''),
    COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')
  ) AS store_name
FROM public.stores s
WHERE s.brand_key = $1
  AND s.is_active = true
  AND s.store_key ~ '^[0-9]+$'
  AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = $2
LIMIT 1
    `,
    [BRAND_KEY, storeIdNum],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    storePk: Number(row.store_pk),
    storeId: String(row.store_id),
    storeName: String(row.store_name),
  };
}

async function getStorePkSetForStoreIdNums(
  storeIdNums: number[],
): Promise<Set<number>> {
  const normalized = uniquePositiveInts(storeIdNums);
  if (normalized.length === 0) return new Set();

  const { rows } = await pool.query<{ store_pk: number }>(
    `
SELECT
  s.id AS store_pk
FROM public.stores s
WHERE s.brand_key = $1
  AND s.is_active = true
  AND s.store_key ~ '^[0-9]+$'
  AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($2::int[])
    `,
    [BRAND_KEY, normalized],
  );

  return new Set(rows.map((row) => Number(row.store_pk)));
}

async function getStoreSqftByStorePks(
  storePks: number[],
): Promise<Map<number, number>> {
  const ids = uniquePositiveInts(storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{ store_id: number; area_sqft: string }>(
    `
SELECT
  s.id AS store_id,
  p.area_sqft::text AS area_sqft
FROM public.stores s
JOIN public.store_site_profile p
  ON p.store_id = s.id
WHERE s.brand_key = $1
  AND s.is_active = true
  AND s.id = ANY($2::bigint[])
  AND p.area_sqft IS NOT NULL
    `,
    [BRAND_KEY, ids],
  );

  const out = new Map<number, number>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    const sqft = Number(row.area_sqft);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    if (!Number.isFinite(sqft) || sqft <= 0) continue;
    out.set(storePk, sqft);
  }
  return out;
}

type ScorecardMetricType = "labor" | "invoice_purchases";

type ScorecardAvailabilityConfig = {
  availability: ScorecardMetricAvailability;
  expectedSource: string | null;
  reasonCode: string | null;
  reason: string | null;
};

async function getMetricAvailabilityByStorePks(input: {
  metricType: ScorecardMetricType;
  endDate: string;
  storePks: number[];
}): Promise<Map<number, ScorecardAvailabilityConfig>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{
    store_id: number;
    availability_state: ScorecardMetricAvailability | null;
    source_system: string | null;
    reason_code: string | null;
    reason: string | null;
  }>(
    `
SELECT
  requested.store_id,
  configured.availability_state,
  configured.source_system,
  configured.reason_code,
  configured.reason
FROM unnest($3::bigint[]) AS requested(store_id)
LEFT JOIN LATERAL (
  SELECT
    period.availability_state,
    period.source_system,
    period.reason_code,
    period.reason
  FROM public.store_metric_source_periods period
  WHERE period.brand_key = $1
    AND period.store_id = requested.store_id
    AND period.metric_type = $2
    AND period.enabled = true
    AND period.effective_start_date <= $4::date
    AND (
      period.effective_end_date IS NULL
      OR period.effective_end_date >= $4::date
    )
  ORDER BY period.effective_start_date DESC
  LIMIT 1
) configured ON true
    `,
    [BRAND_KEY, input.metricType, ids, input.endDate],
  );

  const out = new Map<number, ScorecardAvailabilityConfig>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    out.set(storePk, {
      availability: row.availability_state ?? "unverified",
      expectedSource: row.source_system,
      reasonCode: row.reason_code,
      reason:
        row.reason ??
        (row.availability_state
          ? null
          : "No metric source configuration covers this period."),
    });
  }
  return out;
}

async function getLaborPolicy(endDate: string): Promise<ScorecardLaborPolicy> {
  const { rows } = await pool.query<{
    policy_version: string;
    complete_coverage_ratio: string;
    partial_coverage_ratio: string;
    freshness_lag_days: number;
    max_contiguous_gap_days: number;
    minimum_peer_stores: number;
    minimum_quartile_stores: number;
  }>(
    `
SELECT
  policy_version,
  complete_coverage_ratio::text,
  partial_coverage_ratio::text,
  freshness_lag_days,
  max_contiguous_gap_days,
  minimum_peer_stores,
  minimum_quartile_stores
FROM public.metric_quality_policies
WHERE brand_key = $1
  AND metric_type = 'labor'
  AND enabled = true
  AND effective_start_date <= $2::date
  AND (effective_end_date IS NULL OR effective_end_date >= $2::date)
ORDER BY effective_start_date DESC
LIMIT 1
    `,
    [BRAND_KEY, endDate],
  );
  const row = rows[0];
  if (!row) return DEFAULT_SCORECARD_LABOR_POLICY;
  const completeRatio = Number(row.complete_coverage_ratio);
  const partialRatio = Number(row.partial_coverage_ratio);
  return {
    ...DEFAULT_SCORECARD_LABOR_POLICY,
    policyVersion: row.policy_version,
    completeCoveragePct: Number.isFinite(completeRatio)
      ? completeRatio * 100
      : DEFAULT_SCORECARD_LABOR_POLICY.completeCoveragePct,
    partialCoveragePct: Number.isFinite(partialRatio)
      ? partialRatio * 100
      : DEFAULT_SCORECARD_LABOR_POLICY.partialCoveragePct,
    freshnessLagDays: Number(row.freshness_lag_days),
    maxContiguousGapDays: Number(row.max_contiguous_gap_days),
    minimumPeerStores: Number(row.minimum_peer_stores),
    minimumQuartileStores: Number(row.minimum_quartile_stores),
  };
}

async function getInvoicePurchasesPolicy(
  endDate: string,
): Promise<ScorecardInvoicePurchasesPolicy> {
  const { rows } = await pool.query<{
    policy_version: string;
    complete_coverage_ratio: string;
    partial_coverage_ratio: string;
    invoice_activity_window_days: number;
    finalization_lag_days: number;
    minimum_peer_stores: number;
    minimum_quartile_stores: number;
  }>(
    `
SELECT
  policy_version,
  complete_coverage_ratio::text,
  partial_coverage_ratio::text,
  invoice_activity_window_days,
  finalization_lag_days,
  minimum_peer_stores,
  minimum_quartile_stores
FROM public.metric_quality_policies
WHERE brand_key = $1
  AND metric_type = 'invoice_purchases'
  AND enabled = true
  AND effective_start_date <= $2::date
  AND (effective_end_date IS NULL OR effective_end_date >= $2::date)
ORDER BY effective_start_date DESC
LIMIT 1
    `,
    [BRAND_KEY, endDate],
  );
  const row = rows[0];
  if (!row) return DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY;
  const completeRatio = Number(row.complete_coverage_ratio);
  const partialRatio = Number(row.partial_coverage_ratio);
  return {
    ...DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY,
    policyVersion: row.policy_version,
    completeCoveragePct: Number.isFinite(completeRatio)
      ? completeRatio * 100
      : DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY.completeCoveragePct,
    partialCoveragePct: Number.isFinite(partialRatio)
      ? partialRatio * 100
      : DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY.partialCoveragePct,
    invoiceActivityWindowDays: Number(row.invoice_activity_window_days),
    finalizationLagDays: Number(row.finalization_lag_days),
    minimumPeerStores: Number(row.minimum_peer_stores),
    minimumQuartileStores: Number(row.minimum_quartile_stores),
  };
}

async function getCanonicalNetSalesByStoreDate(input: {
  startDate: string;
  endDate: string;
  storePks: number[];
}): Promise<Map<number, Map<string, number>>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{
    store_id: number;
    business_date: string;
    net_sales: string;
  }>(
    `
SELECT
  sales.store_id,
  sales.business_date::text AS business_date,
  COALESCE(SUM(sales.net_sales), 0)::text AS net_sales
FROM public.pos_daily_store_sales_canonical sales
WHERE sales.brand_key = $1
  AND sales.business_date BETWEEN $2::date AND $3::date
  AND sales.store_id = ANY($4::bigint[])
  AND sales.no_data = false
GROUP BY sales.store_id, sales.business_date
ORDER BY sales.store_id, sales.business_date
    `,
    [BRAND_KEY, input.startDate, input.endDate, ids],
  );

  const out = new Map<number, Map<string, number>>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    const netSales = Number(row.net_sales);
    if (!Number.isFinite(netSales)) continue;
    const byDate = out.get(storePk) ?? new Map<string, number>();
    byDate.set(row.business_date, netSales);
    out.set(storePk, byDate);
  }
  return out;
}

async function getLaborMetricsByStorePks(input: {
  startDate: string;
  endDate: string;
  asOfDate: string;
  storePks: number[];
}): Promise<Map<number, ScorecardLaborMetric>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const [
    evidenceByStorePk,
    canonicalNetSalesByStoreDate,
    availabilityByStorePk,
    policy,
    observationsByStorePk,
  ] = await Promise.all([
    listLaborDailyEvidence({
      brandKey: BRAND_KEY,
      startDate: input.startDate,
      endDate: input.endDate,
      storeIds: ids,
    }),
    getCanonicalNetSalesByStoreDate({
      startDate: input.startDate,
      endDate: input.endDate,
      storePks: ids,
    }),
    getMetricAvailabilityByStorePks({
      metricType: "labor",
      endDate: input.endDate,
      storePks: ids,
    }),
    getLaborPolicy(input.endDate),
    listMetricIngestionObservations({
      brandKey: BRAND_KEY,
      startDate: input.startDate,
      endDate: input.endDate,
      storeIds: ids,
    }),
  ]);
  const out = new Map<number, ScorecardLaborMetric>();
  for (const storePk of ids) {
    const availability = availabilityByStorePk.get(storePk) ?? {
      availability: "unverified" as const,
      expectedSource: null,
      reasonCode: "metric_source_configuration_missing",
      reason: "No metric source configuration covers this period.",
    };
    out.set(
      storePk,
      evaluateScorecardLabor(
        attachCanonicalSalesToLaborEvidence(
          evidenceByStorePk.get(storePk) ?? [],
          canonicalNetSalesByStoreDate.get(storePk) ?? new Map(),
        ),
        {
          ...policy,
          availability: availability.availability,
          expectedSource: availability.expectedSource,
          configurationReason: availability.reason,
          configurationReasonCode: availability.reasonCode,
          startDate: input.startDate,
          endDate: input.endDate,
          asOfDate: input.asOfDate,
          observations: (observationsByStorePk.get(storePk) ?? []).filter(
            (observation) => observation.metricType === "labor",
          ),
        },
      ),
    );
  }
  return out;
}

async function getInvoicePurchasesByStorePks(input: {
  startDate: string;
  endDate: string;
  asOfDate: string;
  storePks: number[];
}): Promise<Map<number, ScorecardInvoicePurchasesMetric>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const policy = await getInvoicePurchasesPolicy(input.endDate);
  const observationStartDate = invoiceActivityLookbackStartDate(
    input.startDate,
    policy.invoiceActivityWindowDays,
  );
  const [availabilityByStorePk, observationsByStorePk] = await Promise.all([
    getMetricAvailabilityByStorePks({
      metricType: "invoice_purchases",
      endDate: input.endDate,
      storePks: ids,
    }),
    listMetricIngestionObservations({
      brandKey: BRAND_KEY,
      startDate: observationStartDate,
      endDate: input.endDate,
      storeIds: ids,
    }),
  ]);

  const { rows } = await pool.query<{
    store_id: number;
    invoice_purchases: string;
    invoice_pks: string[] | null;
    invoice_dates: string[] | null;
    invoice_sources: string[] | null;
  }>(
    `
WITH requested_stores AS (
  SELECT unnest($4::bigint[]) AS store_id
),
active_invoice_headers AS (
  SELECT DISTINCT
    h.store_id,
    h.invoice_pk::text AS invoice_pk,
    h.business_date::text AS business_date,
    COALESCE(NULLIF(h.source, ''), 'plum_pos') AS source_system
  FROM public.plum_daily_store_invoices h
  WHERE h.brand_key = $1
    AND h.business_date BETWEEN (
      $2::date - (($6::int - 1) * INTERVAL '1 day')
    ) AND $3::date
    AND h.store_id = ANY($4::bigint[])
    AND COALESCE(h.no_data, false) = false
    AND COALESCE(h.source_active, true) = true
),
invoice_activity AS (
  SELECT
    header.store_id,
    ARRAY_AGG(
      header.invoice_pk ORDER BY header.business_date, header.invoice_pk
    ) AS invoice_pks,
    ARRAY_AGG(
      header.business_date ORDER BY header.business_date, header.invoice_pk
    ) AS invoice_dates,
    ARRAY_AGG(
      header.source_system ORDER BY header.business_date, header.invoice_pk
    ) AS invoice_sources
  FROM active_invoice_headers header
  GROUP BY header.store_id
),
invoice_purchases AS (
  SELECT
    i.store_id,
    COALESCE(SUM(i.total_price), 0)::numeric AS invoice_purchases
  FROM public.plum_daily_store_invoice_items i
  JOIN public.plum_daily_store_invoices h
    ON h.brand_key = i.brand_key
   AND h.store_id = i.store_id
   AND h.invoice_pk = i.invoice_pk
   AND COALESCE(h.no_data, false) = false
   AND COALESCE(h.source_active, true) = true
  WHERE i.brand_key = $1
    AND i.business_date BETWEEN $2::date AND $3::date
    AND i.store_id = ANY($4::bigint[])
    AND COALESCE(i.no_data, false) = false
    AND COALESCE(i.source_active, true) = true
    AND UPPER(TRIM(COALESCE(i.cust_ing_catgry_name, ''))) = ANY($5::text[])
  GROUP BY i.store_id
)
SELECT
  requested.store_id,
  COALESCE(purchases.invoice_purchases, 0)::text AS invoice_purchases,
  activity.invoice_pks,
  activity.invoice_dates,
  activity.invoice_sources
FROM requested_stores requested
LEFT JOIN invoice_activity activity
  ON activity.store_id = requested.store_id
LEFT JOIN invoice_purchases purchases
  ON purchases.store_id = requested.store_id
    `,
    [
      BRAND_KEY,
      input.startDate,
      input.endDate,
      ids,
      INVOICE_PURCHASES_FOOD_BEVERAGE_CATEGORIES,
      policy.invoiceActivityWindowDays,
    ],
  );
  const out = new Map<number, ScorecardInvoicePurchasesMetric>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    const invoicePurchases = Number(row.invoice_purchases);
    const invoices = (row.invoice_pks ?? []).map((invoicePk, index) => ({
      invoicePk,
      businessDate: row.invoice_dates?.[index] ?? input.startDate,
      sourceSystem: row.invoice_sources?.[index] ?? "plum_pos",
    }));
    const availability = availabilityByStorePk.get(storePk) ?? {
      availability: "unverified" as const,
      expectedSource: null,
      reasonCode: "metric_source_configuration_missing",
      reason: "No metric source configuration covers this period.",
    };
    out.set(
      storePk,
      evaluateScorecardInvoicePurchases(
        {
          startDate: input.startDate,
          endDate: input.endDate,
          invoices,
          invoicePurchases: Number.isFinite(invoicePurchases)
            ? invoicePurchases
            : 0,
        },
        {
          ...policy,
          availability: availability.availability,
          expectedSource: availability.expectedSource,
          configurationReason: availability.reason,
          configurationReasonCode: availability.reasonCode,
          startDate: input.startDate,
          endDate: input.endDate,
          asOfDate: input.asOfDate,
          observations: (observationsByStorePk.get(storePk) ?? []).filter(
            (observation) => observation.metricType === "invoice_purchases",
          ),
        },
      ),
    );
  }
  return out;
}

async function getPeriodRows(window: PeriodWindow): Promise<PeriodRow[]> {
  const { rows } = await pool.query<PeriodRow>(
    `
WITH cur AS (
  SELECT
    p.store_id,
    COUNT(DISTINCT p.business_date)::int AS cur_day_count,
    ROUND(COALESCE(SUM(p.net_sales), 0) * 100)::bigint AS cur_sales
  FROM public.plum_daily_store_sales p
  WHERE p.brand_key = $1
    AND p.business_date BETWEEN $2::date AND $3::date
    AND COALESCE(p.no_data, false) = false
  GROUP BY p.store_id
),
ly AS (
  SELECT
    p.store_id,
    COUNT(DISTINCT p.business_date)::int AS ly_day_count,
    ROUND(COALESCE(SUM(p.net_sales), 0) * 100)::bigint AS ly_sales
  FROM public.plum_daily_store_sales p
  WHERE p.brand_key = $1
    AND p.business_date BETWEEN $4::date AND $5::date
    AND COALESCE(p.no_data, false) = false
  GROUP BY p.store_id
)
SELECT
  COALESCE(cur.store_id, ly.store_id)::bigint AS store_id,
  COALESCE(cur.cur_sales, 0)::bigint AS cur_sales,
  COALESCE(ly.ly_sales, 0)::bigint AS ly_sales,
  COALESCE(cur.cur_day_count, 0)::int AS cur_day_count,
  COALESCE(ly.ly_day_count, 0)::int AS ly_day_count,
  (cur.store_id IS NOT NULL) AS has_cur,
  (ly.store_id IS NOT NULL) AS has_ly
FROM cur
FULL OUTER JOIN ly
  ON ly.store_id = cur.store_id
    `,
    [
      BRAND_KEY,
      window.startDate,
      window.endDate,
      window.lyStartDate,
      window.lyEndDate,
    ],
  );

  return rows.map((row) => ({
    store_id: Number(row.store_id),
    cur_sales: Number(row.cur_sales),
    ly_sales: Number(row.ly_sales),
    cur_day_count: Number(row.cur_day_count),
    ly_day_count: Number(row.ly_day_count),
    has_cur: Boolean(row.has_cur),
    has_ly: Boolean(row.has_ly),
  }));
}

async function getChannelSalesByRevCenter(input: {
  startDate: string;
  endDate: string;
  storePk: number;
}): Promise<Map<string, number>> {
  if (!Number.isFinite(input.storePk) || input.storePk <= 0) {
    return new Map();
  }

  const { rows } = await pool.query<ChannelSalesRow>(
    `
SELECT
  COALESCE(NULLIF(d.rev_center_id, ''), 'Unknown') AS rev_center_id,
  COALESCE(SUM(d.net_sales_cents), 0)::text AS net_sales_cents
FROM serving.fact_store_day_channel d
WHERE d.brand_key = $1
  AND d.business_date BETWEEN $2::date AND $3::date
  AND d.store_id = $4
GROUP BY 1
    `,
    [BRAND_KEY, input.startDate, input.endDate, input.storePk],
  );

  const out = new Map<string, number>();
  for (const row of rows) {
    const revCenterId = normalizeRevCenterId(row.rev_center_id);
    const cents = Number(row.net_sales_cents);
    if (!Number.isFinite(cents)) continue;
    out.set(revCenterId, cents);
  }
  return out;
}

async function resolvePeriodWindows(asOf: string): Promise<PeriodWindow[]> {
  const fiscal = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
  const currentWeekStart = startOfWeekMonday(asOf);
  const previousWeekStart = shiftWeeks(currentWeekStart, -1);
  const previousWeekEnd = shiftDays(currentWeekStart, -1);
  return [
    {
      period: "WTD",
      startDate: previousWeekStart,
      endDate: previousWeekEnd,
      lyStartDate: shiftWeeks(previousWeekStart, -52),
      lyEndDate: shiftWeeks(previousWeekEnd, -52),
    },
    {
      period: "PTD",
      startDate: fiscal.ptd.startDate,
      endDate: fiscal.ptd.endDate,
      lyStartDate: fiscal.lyPtd.startDate,
      lyEndDate: fiscal.lyPtd.endDate,
    },
    {
      period: "QTD",
      startDate: fiscal.qtd.startDate,
      endDate: fiscal.qtd.endDate,
      lyStartDate: fiscal.lyQtd.startDate,
      lyEndDate: fiscal.lyQtd.endDate,
    },
    {
      period: "YTD",
      startDate: fiscal.ytd.startDate,
      endDate: fiscal.ytd.endDate,
      lyStartDate: fiscal.lyYtd.startDate,
      lyEndDate: fiscal.lyYtd.endDate,
    },
  ];
}

function windowForPeriod(
  windows: PeriodWindow[],
  period: ScorecardPeriod,
): PeriodWindow | null {
  return windows.find((window) => window.period === period) ?? null;
}

function rowsInScope(
  rows: PeriodRow[],
  scope?: Set<number>,
): Array<PeriodRow & { store_id: number }> {
  return rows.filter((row) => (scope ? scope.has(row.store_id) : true));
}

function selectCompEligibleStorePksForWindow(
  rows: PeriodRow[],
  scope?: Set<number>,
): number[] {
  const out = new Set<number>();
  for (const row of rowsInScope(rows, scope)) {
    if (!row.has_cur) continue;
    out.add(row.store_id);
  }
  return [...out];
}

function assignQuartiles(
  valuesByStorePk: Map<number, number>,
): Map<number, 1 | 2 | 3 | 4> {
  const ranked = [...valuesByStorePk.entries()]
    .filter(([storePk, value]) => {
      return Number.isFinite(storePk) && storePk > 0 && Number.isFinite(value);
    })
    .map(([storePk, value]) => ({ storePk, value }))
    .sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value;
      return a.storePk - b.storePk;
    });

  const n = ranked.length;
  if (n === 0) return new Map();

  const q1End = Math.ceil(n * 0.25);
  const q2End = Math.ceil(n * 0.5);
  const q3End = Math.ceil(n * 0.75);

  const out = new Map<number, 1 | 2 | 3 | 4>();
  for (let idx = 0; idx < ranked.length; idx += 1) {
    const row = ranked[idx];
    if (!row) continue;
    const quartile = idx < q1End ? 1 : idx < q2End ? 2 : idx < q3End ? 3 : 4;
    out.set(row.storePk, quartile);
  }
  return out;
}

function cohortFromSelectedQuartile(input: {
  valuesByStorePk: Map<number, number>;
  selectedStorePk: number;
}): Set<number> {
  if (input.valuesByStorePk.size < 2) return new Set();

  const quartiles = assignQuartiles(input.valuesByStorePk);
  const selectedQuartile = quartiles.get(input.selectedStorePk);
  if (!selectedQuartile) return new Set();

  const cohort = new Set<number>();
  for (const [storePk, quartile] of quartiles.entries()) {
    if (quartile === selectedQuartile) {
      cohort.add(storePk);
    }
  }

  // Must have at least one potential peer besides the selected store.
  if (cohort.size < 2) return new Set();
  return cohort;
}

function buildPeriodMetric(
  window: PeriodWindow,
  rows: PeriodRow[],
  selectedStorePk: number,
  storeSqft: number | null,
  sqftByStorePk: Map<number, number>,
  laborMetricsByStorePk: Map<number, ScorecardLaborMetric>,
  invoicePurchasesByStorePkCohortScope: Map<
    number,
    ScorecardInvoicePurchasesMetric
  >,
  invoicePurchasesByStorePkTotalScope: Map<
    number,
    ScorecardInvoicePurchasesMetric
  >,
  selectedStoreInvoicePurchasesMetric: ScorecardInvoicePurchasesMetric | null,
  selectedStoreLyInvoicePurchasesMetric: ScorecardInvoicePurchasesMetric | null,
  cohortScopeStorePkSet?: Set<number>,
  totalScopeStorePkSet?: Set<number>,
): FranchiseeScorecardPeriodMetric {
  const laborPopulationPolicy =
    laborMetricsByStorePk.get(selectedStorePk) ??
    laborMetricsByStorePk.values().next().value ??
    evaluateScorecardLabor([]);
  const invoicePopulationPolicy =
    invoicePurchasesByStorePkCohortScope.get(selectedStorePk) ??
    invoicePurchasesByStorePkCohortScope.values().next().value ??
    evaluateScorecardInvoicePurchases({
      startDate: window.startDate,
      endDate: window.endDate,
      invoices: [],
      invoicePurchases: 0,
    });
  const minimumLaborPeers = laborPopulationPolicy.minimumPeerStores;
  const minimumInvoicePeers = invoicePopulationPolicy.minimumPeerStores;
  const minimumLaborQuartileStores =
    laborPopulationPolicy.minimumQuartileStores;
  const minimumInvoiceQuartileStores =
    invoicePopulationPolicy.minimumQuartileStores;
  let peerStoreCount = 0;
  const peerCompPcts: number[] = [];
  const peerNetSalesCurCents: number[] = [];
  const peerSqftValues: number[] = [];
  const peerLaborHoursValues: number[] = [];
  const peerLaborPctValues: number[] = [];
  const peerInvoiceSpendValues: number[] = [];
  let laborPeerStoreCount = 0;
  let invoicePurchasesPeerStoreCount = 0;
  let selectedRow: PeriodRow | null = null;

  for (const row of rows) {
    if (row.store_id === selectedStorePk) {
      selectedRow = row;
    }

    if (cohortScopeStorePkSet && !cohortScopeStorePkSet.has(row.store_id)) {
      continue;
    }

    // Show selected store metrics separately, but keep peer calculations as
    // "other stores" by excluding the selected store from the peer pool.
    if (row.store_id === selectedStorePk) {
      continue;
    }

    if (!row.has_cur) continue;
    peerStoreCount += 1;
    peerNetSalesCurCents.push(row.cur_sales);
    const peerSqft = sqftByStorePk.get(row.store_id);
    if (
      peerSqft !== undefined &&
      Number.isFinite(peerSqft) &&
      Number(peerSqft) > 0
    ) {
      peerSqftValues.push(Number(peerSqft));
    }
    const peerLaborMetric = laborMetricsByStorePk.get(row.store_id);
    if (
      peerLaborMetric?.reliability.benchmarkEligible &&
      peerLaborMetric.matchedSalesDollars > 0
    ) {
      laborPeerStoreCount += 1;
      peerLaborHoursValues.push(peerLaborMetric.laborHours);
      const peerLaborPct =
        (peerLaborMetric.laborCost / peerLaborMetric.matchedSalesDollars) * 100;
      if (Number.isFinite(peerLaborPct)) {
        peerLaborPctValues.push(peerLaborPct);
      }
    }
    const peerInvoiceMetric = invoicePurchasesByStorePkCohortScope.get(
      row.store_id,
    );
    if (
      peerInvoiceMetric?.reliability.benchmarkEligible &&
      Number.isFinite(peerInvoiceMetric.invoicePurchases)
    ) {
      invoicePurchasesPeerStoreCount += 1;
      peerInvoiceSpendValues.push(peerInvoiceMetric.invoicePurchases);
    }
    const compPct = compPctOrNull(row);
    if (compPct !== null) {
      peerCompPcts.push(compPct);
    }
  }

  // If the selected peer cohort has no valid comp% baselines (e.g. LY sales
  // missing across the filtered cohort), fall back comp-comparison to the
  // broader total scope so "vs peers" does not become universally N/A.
  if (peerCompPcts.length === 0 && totalScopeStorePkSet) {
    for (const row of rowsInScope(rows, totalScopeStorePkSet)) {
      if (row.store_id === selectedStorePk) continue;
      if (!row.has_cur) continue;
      const compPct = compPctOrNull(row);
      if (compPct !== null) {
        peerCompPcts.push(compPct);
      }
    }
  }

  let storeCompPct: number | null = null;
  let status: ScorecardStatus = "not_comp_or_no_data";

  if (selectedRow && selectedRow.has_cur) {
    const pct = compPctOrNull(selectedRow);
    if (pct === null) {
      status = "no_ly_baseline";
    } else {
      storeCompPct = pct;
    }
  }

  const peerAvgCompPct = avgOrNull(peerCompPcts);
  const peerAvgNetSalesRaw = avgOrNullRaw(peerNetSalesCurCents);
  const peerAvgNetSales =
    peerAvgNetSalesRaw === null
      ? null
      : round2(centsToDollars(peerAvgNetSalesRaw));
  const peerAvgSqftRaw = avgOrNullRaw(peerSqftValues);
  const peerAvgSqft = peerAvgSqftRaw === null ? null : round2(peerAvgSqftRaw);
  const laborPeerPopulationSufficient =
    laborPeerStoreCount >= minimumLaborPeers;
  const invoicePeerPopulationSufficient =
    invoicePurchasesPeerStoreCount >= minimumInvoicePeers;
  const peerAvgLaborHoursRaw = laborPeerPopulationSufficient
    ? avgOrNullRaw(peerLaborHoursValues)
    : null;
  const peerAvgLaborHours =
    peerAvgLaborHoursRaw === null ? null : round2(peerAvgLaborHoursRaw);
  const peerAvgLaborPct = laborPeerPopulationSufficient
    ? avgOrNull(peerLaborPctValues)
    : null;
  const peerAvgInvoiceSpendRaw = invoicePeerPopulationSufficient
    ? avgOrNullRaw(peerInvoiceSpendValues)
    : null;
  const peerAvgInvoiceSpend =
    peerAvgInvoiceSpendRaw === null ? null : round2(peerAvgInvoiceSpendRaw);
  const storeNetSales =
    selectedRow && selectedRow.has_cur
      ? round2(centsToDollars(selectedRow.cur_sales))
      : null;
  const storeLyNetSales =
    selectedRow && selectedRow.has_ly
      ? round2(centsToDollars(selectedRow.ly_sales))
      : null;
  const selectedLaborMetric =
    laborMetricsByStorePk.get(selectedStorePk) ?? evaluateScorecardLabor([]);
  const storeLaborHours =
    selectedLaborMetric.reliability.officialEligible &&
    Number.isFinite(selectedLaborMetric.laborHours)
      ? round2(selectedLaborMetric.laborHours)
      : null;
  const storeLaborPct =
    selectedLaborMetric.reliability.officialEligible &&
    selectedLaborMetric.matchedSalesDollars > 0 &&
    Number.isFinite(selectedLaborMetric.laborCost)
      ? round1(
          (selectedLaborMetric.laborCost /
            selectedLaborMetric.matchedSalesDollars) *
            100,
        )
      : null;
  const selectedInvoicePurchasesMetric =
    selectedStoreInvoicePurchasesMetric ??
    evaluateScorecardInvoicePurchases({
      startDate: window.startDate,
      endDate: window.endDate,
      invoices: [],
      invoicePurchases: 0,
    });
  const selectedLyInvoicePurchasesMetric =
    selectedStoreLyInvoicePurchasesMetric ??
    evaluateScorecardInvoicePurchases({
      startDate: window.lyStartDate,
      endDate: window.lyEndDate,
      invoices: [],
      invoicePurchases: 0,
    });
  const storeInvoiceSpend =
    selectedInvoicePurchasesMetric.reliability.officialEligible &&
    Number.isFinite(selectedInvoicePurchasesMetric.invoicePurchases)
      ? round2(selectedInvoicePurchasesMetric.invoicePurchases)
      : null;
  const storeLyInvoiceSpend =
    selectedLyInvoicePurchasesMetric.reliability.officialEligible &&
    Number.isFinite(selectedLyInvoicePurchasesMetric.invoicePurchases)
      ? round2(selectedLyInvoicePurchasesMetric.invoicePurchases)
      : null;
  const deltaPctPoints =
    storeCompPct !== null && peerAvgCompPct !== null
      ? round1(storeCompPct - peerAvgCompPct)
      : null;

  const totalScopedRows = rowsInScope(rows, totalScopeStorePkSet);
  const cohortScopedRows = rowsInScope(rows, cohortScopeStorePkSet);
  const cohortCompValues: number[] = [];
  const cohortNetSalesValues: number[] = [];
  const cohortCogsPctValues: number[] = [];
  const cohortLaborPctValues: number[] = [];

  for (const row of cohortScopedRows) {
    if (!row.has_cur) continue;
    cohortNetSalesValues.push(centsToDollars(row.cur_sales));
    const compPct = compPctOrNull(row);
    if (compPct !== null) {
      cohortCompValues.push(compPct);
    }

    const invoiceMetric = invoicePurchasesByStorePkCohortScope.get(
      row.store_id,
    );
    if (
      invoiceMetric?.reliability.benchmarkEligible &&
      Number.isFinite(invoiceMetric.invoicePurchases) &&
      row.cur_sales > 0
    ) {
      const purchasesPct =
        (invoiceMetric.invoicePurchases / centsToDollars(row.cur_sales)) * 100;
      if (Number.isFinite(purchasesPct)) {
        cohortCogsPctValues.push(purchasesPct);
      }
    }

    const laborMetric = laborMetricsByStorePk.get(row.store_id);
    if (
      laborMetric?.reliability.benchmarkEligible &&
      laborMetric.matchedSalesDollars > 0
    ) {
      const laborPct =
        (laborMetric.laborCost / laborMetric.matchedSalesDollars) * 100;
      if (Number.isFinite(laborPct)) {
        cohortLaborPctValues.push(laborPct);
      }
    }
  }

  const compMinRaw = quantileOrNull(cohortCompValues, 0);
  const compMedianRaw = quantileOrNull(cohortCompValues, 0.5);
  const compMaxRaw = quantileOrNull(cohortCompValues, 1);
  const compMin = compMinRaw === null ? null : round1(compMinRaw);
  const compMedian = compMedianRaw === null ? null : round1(compMedianRaw);
  const compMax = compMaxRaw === null ? null : round1(compMaxRaw);

  const netSalesMinRaw = quantileOrNull(cohortNetSalesValues, 0);
  const netSalesMedianRaw = quantileOrNull(cohortNetSalesValues, 0.5);
  const netSalesMaxRaw = quantileOrNull(cohortNetSalesValues, 1);
  const netSalesMin = netSalesMinRaw === null ? null : round2(netSalesMinRaw);
  const netSalesMedian =
    netSalesMedianRaw === null ? null : round2(netSalesMedianRaw);
  const netSalesMax = netSalesMaxRaw === null ? null : round2(netSalesMaxRaw);

  const invoiceQuartilePopulationSufficient =
    cohortCogsPctValues.length >= minimumInvoiceQuartileStores;
  const cogsPctMinRaw = invoiceQuartilePopulationSufficient
    ? quantileOrNull(cohortCogsPctValues, 0)
    : null;
  const cogsPctMedianRaw = invoiceQuartilePopulationSufficient
    ? quantileOrNull(cohortCogsPctValues, 0.5)
    : null;
  const cogsPctMaxRaw = invoiceQuartilePopulationSufficient
    ? quantileOrNull(cohortCogsPctValues, 1)
    : null;
  const cogsPctMin = cogsPctMinRaw === null ? null : round1(cogsPctMinRaw);
  const cogsPctMedian =
    cogsPctMedianRaw === null ? null : round1(cogsPctMedianRaw);
  const cogsPctMax = cogsPctMaxRaw === null ? null : round1(cogsPctMaxRaw);

  const laborQuartilePopulationSufficient =
    cohortLaborPctValues.length >= minimumLaborQuartileStores;
  const laborPctMinRaw = laborQuartilePopulationSufficient
    ? quantileOrNull(cohortLaborPctValues, 0)
    : null;
  const laborPctMedianRaw = laborQuartilePopulationSufficient
    ? quantileOrNull(cohortLaborPctValues, 0.5)
    : null;
  const laborPctMaxRaw = laborQuartilePopulationSufficient
    ? quantileOrNull(cohortLaborPctValues, 1)
    : null;
  const laborPctMin = laborPctMinRaw === null ? null : round1(laborPctMinRaw);
  const laborPctMedian =
    laborPctMedianRaw === null ? null : round1(laborPctMedianRaw);
  const laborPctMax = laborPctMaxRaw === null ? null : round1(laborPctMaxRaw);

  const compPctByStorePkTotalScope = new Map<number, number>();
  const compPctByStorePkCohortScope = new Map<number, number>();
  const netSalesByStorePkTotalScope = new Map<number, number>();
  const netSalesByStorePkCohortScope = new Map<number, number>();
  const invoicePurchasesByStorePkTotalEligible = new Map<number, number>();
  const invoicePurchasesByStorePkCohortEligible = new Map<number, number>();

  for (const [storePk, metric] of invoicePurchasesByStorePkTotalScope) {
    if (!metric.reliability.rankEligible) continue;
    if (!Number.isFinite(metric.invoicePurchases)) continue;
    invoicePurchasesByStorePkTotalEligible.set(
      storePk,
      metric.invoicePurchases,
    );
  }
  for (const [storePk, metric] of invoicePurchasesByStorePkCohortScope) {
    if (!metric.reliability.rankEligible) continue;
    if (!Number.isFinite(metric.invoicePurchases)) continue;
    invoicePurchasesByStorePkCohortEligible.set(
      storePk,
      metric.invoicePurchases,
    );
  }

  for (const row of totalScopedRows) {
    if (!row.has_cur) continue;
    netSalesByStorePkTotalScope.set(row.store_id, row.cur_sales);
    const compPct = compPctOrNull(row);
    if (compPct !== null) {
      compPctByStorePkTotalScope.set(row.store_id, compPct);
    }
  }

  for (const row of cohortScopedRows) {
    if (!row.has_cur) continue;
    netSalesByStorePkCohortScope.set(row.store_id, row.cur_sales);
    const compPct = compPctOrNull(row);
    if (compPct !== null) {
      compPctByStorePkCohortScope.set(row.store_id, compPct);
    }
  }

  const compRank = buildMetricRank({
    selectedStorePk,
    totalValuesByStorePk: compPctByStorePkTotalScope,
    cohortValuesByStorePk: compPctByStorePkCohortScope,
  });
  const netSalesRank = buildMetricRank({
    selectedStorePk,
    totalValuesByStorePk: netSalesByStorePkTotalScope,
    cohortValuesByStorePk: netSalesByStorePkCohortScope,
  });
  const invoiceTotalRankPopulation =
    invoicePurchasesByStorePkTotalEligible.size -
      (invoicePurchasesByStorePkTotalEligible.has(selectedStorePk) ? 1 : 0) >=
    minimumInvoicePeers
      ? invoicePurchasesByStorePkTotalEligible
      : new Map<number, number>();
  const invoiceCohortRankPopulation =
    invoicePurchasesByStorePkCohortEligible.size -
      (invoicePurchasesByStorePkCohortEligible.has(selectedStorePk) ? 1 : 0) >=
    minimumInvoicePeers
      ? invoicePurchasesByStorePkCohortEligible
      : new Map<number, number>();
  const invoiceSpendRank = buildMetricRank({
    selectedStorePk,
    totalValuesByStorePk: invoiceTotalRankPopulation,
    cohortValuesByStorePk: invoiceCohortRankPopulation,
  });

  if (storeCompPct !== null) {
    status = classifyPerformance(deltaPctPoints);
  }

  return {
    period: window.period,
    startDate: window.startDate,
    endDate: window.endDate,
    lyStartDate: window.lyStartDate,
    lyEndDate: window.lyEndDate,
    storeCompPct,
    peerAvgCompPct,
    deltaPctPoints,
    percentile: percentileOrNull(storeCompPct, peerCompPcts),
    peerStoreCount,
    storeNetSales,
    storeLyNetSales,
    peerAvgNetSales,
    storeSqft,
    peerAvgSqft,
    storeLaborHours,
    peerAvgLaborHours,
    storeLaborPct,
    peerAvgLaborPct,
    compMin,
    compMedian,
    compMax,
    netSalesMin,
    netSalesMedian,
    netSalesMax,
    cogsPctMin,
    cogsPctMedian,
    cogsPctMax,
    invoicePurchasesPctMin: cogsPctMin,
    invoicePurchasesPctMedian: cogsPctMedian,
    invoicePurchasesPctMax: cogsPctMax,
    laborPctMin,
    laborPctMedian,
    laborPctMax,
    compRank,
    netSalesRank,
    invoiceSpendRank,
    invoicePurchasesRank: invoiceSpendRank,
    storeInvoiceSpend,
    storeLyInvoiceSpend,
    peerAvgInvoiceSpend,
    storeInvoicePurchases: storeInvoiceSpend,
    storeLyInvoicePurchases: storeLyInvoiceSpend,
    peerAvgInvoicePurchases: peerAvgInvoiceSpend,
    laborPeerStoreCount,
    invoicePurchasesPeerStoreCount,
    laborPeerBenchmarkAvailable: laborPeerPopulationSufficient,
    invoicePurchasesPeerBenchmarkAvailable: invoicePeerPopulationSufficient,
    laborReliability: selectedLaborMetric.reliability,
    invoicePurchasesReliability: selectedInvoicePurchasesMetric.reliability,
    status,
  };
}

export async function getRustyFranchiseeScorecard(input: {
  asOf: string;
  selectedStoreIdNum: number;
  selectedPeriod: ScorecardPeriod;
  peerScopeStoreIdNums?: number[];
  peerType?: ScorecardPeerType;
}): Promise<RustyFranchiseeScorecardResponse | null> {
  const peerType: ScorecardPeerType = input.peerType ?? "all_comp";
  const [storeMeta, windows, peerScopeStorePkSet] = await Promise.all([
    getStoreMeta(input.selectedStoreIdNum),
    resolvePeriodWindows(input.asOf),
    input.peerScopeStoreIdNums && input.peerScopeStoreIdNums.length > 0
      ? getStorePkSetForStoreIdNums(input.peerScopeStoreIdNums)
      : Promise.resolve<Set<number> | undefined>(undefined),
  ]);
  if (!storeMeta) return null;
  if (peerScopeStorePkSet && !peerScopeStorePkSet.has(storeMeta.storePk)) {
    return null;
  }

  const selectedWindow = windowForPeriod(windows, input.selectedPeriod);
  if (!selectedWindow) return null;
  // `input.asOf` is the business-period end, not the time at which data quality
  // is being judged. Use the current knowledge date for finalization so an old
  // report becomes final after the configured lag instead of remaining
  // permanently provisional.
  const reliabilityAsOfDate = new Date().toISOString().slice(0, 10);

  const rowsByPeriod = await Promise.all(
    windows.map((window) => getPeriodRows(window)),
  );

  let effectivePeerScopeStorePkSet = peerScopeStorePkSet;

  if (peerType === "system_avg") {
    // System average = all Rusty stores that have data in the selected window,
    // regardless of comp flag/open status.
    effectivePeerScopeStorePkSet = undefined;
  }

  if (peerType !== "all_comp" && peerType !== "system_avg") {
    const metricBasedCohort =
      peerType === "labor_hours_quartile" ||
      peerType === "cogs_quartile" ||
      peerType === "invoice_quartile";
    const selectedPeriodIndex = windows.findIndex(
      (window) => window.period === input.selectedPeriod,
    );
    const selectedPeriodRows =
      selectedPeriodIndex >= 0 ? (rowsByPeriod[selectedPeriodIndex] ?? []) : [];
    const compEligibleStorePks = selectCompEligibleStorePksForWindow(
      selectedPeriodRows,
      peerScopeStorePkSet,
    );

    if (compEligibleStorePks.length < 2) {
      effectivePeerScopeStorePkSet = new Set();
    } else if (peerType === "similar_sqft") {
      const sqftByStorePk = await getStoreSqftByStorePks(compEligibleStorePks);
      effectivePeerScopeStorePkSet = cohortFromSelectedQuartile({
        valuesByStorePk: sqftByStorePk,
        selectedStorePk: storeMeta.storePk,
      });
    } else if (peerType === "net_sales_quartile") {
      const salesByStorePk = new Map<number, number>();
      for (const row of rowsInScope(selectedPeriodRows, peerScopeStorePkSet)) {
        if (!row.has_cur) continue;
        salesByStorePk.set(row.store_id, row.cur_sales);
      }
      effectivePeerScopeStorePkSet = cohortFromSelectedQuartile({
        valuesByStorePk: salesByStorePk,
        selectedStorePk: storeMeta.storePk,
      });
    } else if (peerType === "labor_hours_quartile") {
      const laborMetricsByStorePk = await getLaborMetricsByStorePks({
        startDate: selectedWindow.startDate,
        endDate: selectedWindow.endDate,
        asOfDate: reliabilityAsOfDate,
        storePks: compEligibleStorePks,
      });
      const laborHoursByStorePk = new Map<number, number>();
      for (const [storePk, metric] of laborMetricsByStorePk) {
        if (!metric.reliability.rankEligible) continue;
        laborHoursByStorePk.set(storePk, metric.laborHours);
      }
      const minimumQuartileStores =
        laborMetricsByStorePk.values().next().value?.minimumQuartileStores ??
        DEFAULT_SCORECARD_LABOR_POLICY.minimumQuartileStores;
      effectivePeerScopeStorePkSet =
        laborHoursByStorePk.size >= minimumQuartileStores
          ? cohortFromSelectedQuartile({
              valuesByStorePk: laborHoursByStorePk,
              selectedStorePk: storeMeta.storePk,
            })
          : new Set();
    } else if (
      peerType === "cogs_quartile" ||
      peerType === "invoice_quartile"
    ) {
      const invoiceMetricsByStorePk = await getInvoicePurchasesByStorePks({
        startDate: selectedWindow.startDate,
        endDate: selectedWindow.endDate,
        asOfDate: reliabilityAsOfDate,
        storePks: compEligibleStorePks,
      });
      const invoicePurchasesByStorePk = new Map<number, number>();
      for (const [storePk, metric] of invoiceMetricsByStorePk) {
        if (!metric.reliability.rankEligible) continue;
        invoicePurchasesByStorePk.set(storePk, metric.invoicePurchases);
      }
      const minimumQuartileStores =
        invoiceMetricsByStorePk.values().next().value?.minimumQuartileStores ??
        DEFAULT_SCORECARD_INVOICE_PURCHASES_POLICY.minimumQuartileStores;
      effectivePeerScopeStorePkSet =
        invoicePurchasesByStorePk.size >= minimumQuartileStores
          ? cohortFromSelectedQuartile({
              valuesByStorePk: invoicePurchasesByStorePk,
              selectedStorePk: storeMeta.storePk,
            })
          : new Set();
    } else {
      effectivePeerScopeStorePkSet = new Set();
    }

    // Sales/size cohorts retain their historical fallback. Reliability-based
    // cohorts fail closed: silently replacing an unavailable labor/purchase
    // cohort with a sales cohort would mislabel the comparison.
    if (
      !metricBasedCohort &&
      (!effectivePeerScopeStorePkSet ||
        effectivePeerScopeStorePkSet.size < 2 ||
        !effectivePeerScopeStorePkSet.has(storeMeta.storePk))
    ) {
      effectivePeerScopeStorePkSet = peerScopeStorePkSet;
    }
  }

  const scopeForSqft = effectivePeerScopeStorePkSet ?? peerScopeStorePkSet;
  const sqftStorePkCandidates = uniquePositiveInts([
    storeMeta.storePk,
    ...(scopeForSqft ? [...scopeForSqft] : []),
  ]);
  const sqftByStorePk = await getStoreSqftByStorePks(sqftStorePkCandidates);
  const storeSqftRaw = sqftByStorePk.get(storeMeta.storePk);
  const storeSqft =
    storeSqftRaw !== undefined &&
    Number.isFinite(storeSqftRaw) &&
    storeSqftRaw > 0
      ? round2(storeSqftRaw)
      : null;

  const laborMetricsByPeriod = await Promise.all(
    windows.map((window, idx) => {
      const rows = rowsByPeriod[idx] ?? [];
      const scopedStorePks = rowsInScope(
        rows,
        effectivePeerScopeStorePkSet,
      ).map((row) => row.store_id);
      const storePks = uniquePositiveInts([
        storeMeta.storePk,
        ...scopedStorePks,
      ]);
      return getLaborMetricsByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        asOfDate: reliabilityAsOfDate,
        storePks,
      });
    }),
  );

  const invoicePurchasesByPeriod = await Promise.all(
    windows.map((window, idx) => {
      const rows = rowsByPeriod[idx] ?? [];
      const scopedStorePks = rowsInScope(
        rows,
        effectivePeerScopeStorePkSet,
      ).map((row) => row.store_id);
      const storePks = uniquePositiveInts([
        storeMeta.storePk,
        ...scopedStorePks,
      ]);
      return getInvoicePurchasesByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        asOfDate: reliabilityAsOfDate,
        storePks,
      });
    }),
  );

  const invoicePurchasesByPeriodTotalScope = await Promise.all(
    windows.map((window, idx) => {
      const rows = rowsByPeriod[idx] ?? [];
      const totalScopeStorePkSet =
        peerType === "system_avg" ? undefined : peerScopeStorePkSet;
      const scopedStorePks = rowsInScope(rows, totalScopeStorePkSet).map(
        (row) => row.store_id,
      );
      const storePks = uniquePositiveInts([
        storeMeta.storePk,
        ...scopedStorePks,
      ]);
      return getInvoicePurchasesByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        asOfDate: reliabilityAsOfDate,
        storePks,
      });
    }),
  );

  const selectedStoreLyInvoicePurchasesByPeriod = await Promise.all(
    windows.map((window) =>
      getInvoicePurchasesByStorePks({
        startDate: window.lyStartDate,
        endDate: window.lyEndDate,
        asOfDate: reliabilityAsOfDate,
        storePks: [storeMeta.storePk],
      }),
    ),
  );

  const byPeriod = windows.map((window, idx) =>
    buildPeriodMetric(
      window,
      rowsByPeriod[idx] ?? [],
      storeMeta.storePk,
      storeSqft,
      sqftByStorePk,
      laborMetricsByPeriod[idx] ?? new Map(),
      invoicePurchasesByPeriod[idx] ?? new Map(),
      invoicePurchasesByPeriodTotalScope[idx] ?? new Map(),
      invoicePurchasesByPeriodTotalScope[idx]?.get(storeMeta.storePk) ?? null,
      selectedStoreLyInvoicePurchasesByPeriod[idx]?.get(storeMeta.storePk) ??
        null,
      effectivePeerScopeStorePkSet,
      peerType === "system_avg" ? undefined : peerScopeStorePkSet,
    ),
  );

  const overview =
    byPeriod.find((metric) => metric.period === input.selectedPeriod) ??
    byPeriod[0];

  const momosRatings = await getMomosRatingsMap();
  const momosStore = momosRatings.get(input.selectedStoreIdNum);
  const negativeMentions =
    (momosStore?.oneStarCount ?? 0) +
    (momosStore?.twoStarCount ?? 0) +
    (momosStore?.threeStarCount ?? 0);
  const channelSalesByRevCenter = await getChannelSalesByRevCenter({
    startDate: selectedWindow.startDate,
    endDate: selectedWindow.endDate,
    storePk: storeMeta.storePk,
  });
  let totalSalesCents = 0;
  let cateringSalesCents = 0;
  let onlineSalesCents = 0;
  let inStoreSalesCents = 0;
  for (const [revCenterId, cents] of channelSalesByRevCenter.entries()) {
    totalSalesCents += cents;
    if (CATERING_REV_CENTER_IDS.has(revCenterId)) {
      cateringSalesCents += cents;
    }
    if (ONLINE_ORDER_REV_CENTER_IDS.has(revCenterId)) {
      onlineSalesCents += cents;
    }
    if (IN_STORE_REV_CENTER_IDS.has(revCenterId)) {
      inStoreSalesCents += cents;
    }
  }
  const cateringSalesPct =
    totalSalesCents > 0
      ? round1((cateringSalesCents / totalSalesCents) * 100)
      : null;
  const onlineMixBaseCents = onlineSalesCents + inStoreSalesCents;
  const onlineOrdersPct =
    onlineMixBaseCents > 0
      ? round1((onlineSalesCents / onlineMixBaseCents) * 100)
      : null;
  const inStoreOrdersPct =
    onlineMixBaseCents > 0
      ? round1((inStoreSalesCents / onlineMixBaseCents) * 100)
      : null;

  return {
    brand: "rusty_taco",
    asOf: input.asOf,
    selectedStoreId: input.selectedStoreIdNum,
    selectedPeriod: input.selectedPeriod,
    periods: PERIODS,
    store: {
      storeId: storeMeta.storeId,
      storeIdNum: input.selectedStoreIdNum,
      storeName: storeMeta.storeName,
    },
    guestSatisfaction: {
      momosScore: momosStore?.momosScoreRawLocation ?? null,
      momosScoreMin: momosStore?.momosScoreMinLocation ?? null,
      momosScoreMax: momosStore?.momosScoreMaxLocation ?? null,
      googleReviewsAvg: momosStore?.avgRating ?? null,
      negativeMentions,
      surveyResponses: momosStore?.reviewCount ?? 0,
      reviewPeriodStart: momosStore?.periodStart ?? null,
      reviewPeriodEnd: momosStore?.periodEnd ?? null,
    },
    cateringOffPremise: {
      cateringSalesPct,
      onlineOrdersPct,
      inStoreOrdersPct,
    },
    overview,
    byPeriod,
  };
}
