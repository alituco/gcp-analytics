import { pool } from "../../config/db";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import { getMomosRatingsMap } from "../momos/momos.service";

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
  laborPctMin: number | null;
  laborPctMedian: number | null;
  laborPctMax: number | null;
  compRank: ScorecardMetricRank;
  netSalesRank: ScorecardMetricRank;
  invoiceSpendRank: ScorecardMetricRank;
  storeInvoiceSpend: number | null;
  storeLyInvoiceSpend: number | null;
  peerAvgInvoiceSpend: number | null;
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
const COGS_FOOD_BEVERAGE_CATEGORIES: string[] = [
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

async function getLaborHoursByStorePks(input: {
  startDate: string;
  endDate: string;
  storePks: number[];
}): Promise<Map<number, number>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{ store_id: number; labor_hours: string }>(
    `
SELECT
  p.store_id,
  COALESCE(SUM(p.labor_hours), 0)::text AS labor_hours
FROM public.plum_daily_store_labor p
WHERE p.brand_key = $1
  AND p.business_date BETWEEN $2::date AND $3::date
  AND p.store_id = ANY($4::bigint[])
GROUP BY p.store_id
    `,
    [BRAND_KEY, input.startDate, input.endDate, ids],
  );

  const out = new Map<number, number>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    const laborHours = Number(row.labor_hours);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    if (!Number.isFinite(laborHours)) continue;
    out.set(storePk, laborHours);
  }
  return out;
}

async function getLaborCostByStorePks(input: {
  startDate: string;
  endDate: string;
  storePks: number[];
}): Promise<Map<number, number>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{ store_id: number; labor_cost: string }>(
    `
SELECT
  p.store_id,
  COALESCE(SUM(p.labor_cost), 0)::text AS labor_cost
FROM public.plum_daily_store_labor p
WHERE p.brand_key = $1
  AND p.business_date BETWEEN $2::date AND $3::date
  AND p.store_id = ANY($4::bigint[])
GROUP BY p.store_id
    `,
    [BRAND_KEY, input.startDate, input.endDate, ids],
  );

  const out = new Map<number, number>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    const laborCost = Number(row.labor_cost);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    if (!Number.isFinite(laborCost)) continue;
    out.set(storePk, laborCost);
  }
  return out;
}

async function getInvoiceSpendByStorePks(input: {
  startDate: string;
  endDate: string;
  storePks: number[];
}): Promise<Map<number, number>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{
    store_id: number;
    invoice_spend: string;
  }>(
    `
SELECT
  i.store_id,
  COALESCE(SUM(i.total_price), 0)::text AS invoice_spend
FROM public.plum_daily_store_invoice_items i
WHERE i.brand_key = $1
  AND i.business_date BETWEEN $2::date AND $3::date
  AND i.store_id = ANY($4::bigint[])
  AND COALESCE(i.no_data, false) = false
  AND UPPER(TRIM(COALESCE(i.cust_ing_catgry_name, ''))) = ANY($5::text[])
GROUP BY i.store_id
    `,
    [
      BRAND_KEY,
      input.startDate,
      input.endDate,
      ids,
      COGS_FOOD_BEVERAGE_CATEGORIES,
    ],
  );

  const out = new Map<number, number>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    const spend = Number(row.invoice_spend);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    if (!Number.isFinite(spend)) continue;
    out.set(storePk, spend);
  }
  return out;
}

async function getRawInvoiceSpendByStorePks(input: {
  startDate: string;
  endDate: string;
  storePks: number[];
}): Promise<Map<number, number>> {
  const ids = uniquePositiveInts(input.storePks);
  if (ids.length === 0) return new Map();

  const { rows } = await pool.query<{
    store_id: number;
    invoice_spend: string;
  }>(
    `
SELECT
  i.store_id,
  COALESCE(SUM(i.total_price), 0)::text AS invoice_spend
FROM public.plum_daily_store_invoice_items i
WHERE i.brand_key = $1
  AND i.business_date BETWEEN $2::date AND $3::date
  AND i.store_id = ANY($4::bigint[])
  AND COALESCE(i.no_data, false) = false
  AND UPPER(TRIM(COALESCE(i.cust_ing_catgry_name, ''))) = ANY($5::text[])
GROUP BY i.store_id
    `,
    [
      BRAND_KEY,
      input.startDate,
      input.endDate,
      ids,
      COGS_FOOD_BEVERAGE_CATEGORIES,
    ],
  );

  const out = new Map<number, number>();
  for (const row of rows) {
    const storePk = Number(row.store_id);
    const spend = Number(row.invoice_spend);
    if (!Number.isFinite(storePk) || storePk <= 0) continue;
    if (!Number.isFinite(spend)) continue;
    out.set(storePk, spend);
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
  laborHoursByStorePk: Map<number, number>,
  laborCostByStorePk: Map<number, number>,
  invoiceSpendByStorePkCohortScope: Map<number, number>,
  invoiceSpendByStorePkTotalScope: Map<number, number>,
  selectedStoreInvoiceSpend: number | null,
  selectedStoreLyInvoiceSpend: number | null,
  cohortScopeStorePkSet?: Set<number>,
  totalScopeStorePkSet?: Set<number>,
): FranchiseeScorecardPeriodMetric {
  let peerStoreCount = 0;
  const peerCompPcts: number[] = [];
  const peerNetSalesCurCents: number[] = [];
  const peerSqftValues: number[] = [];
  const peerLaborHoursValues: number[] = [];
  const peerLaborPctValues: number[] = [];
  const peerInvoiceSpendValues: number[] = [];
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
    const peerLaborHours = laborHoursByStorePk.get(row.store_id);
    if (
      peerLaborHours !== undefined &&
      Number.isFinite(peerLaborHours) &&
      Number(peerLaborHours) >= 0
    ) {
      peerLaborHoursValues.push(Number(peerLaborHours));
    }
    const peerLaborCost = laborCostByStorePk.get(row.store_id);
    if (
      peerLaborCost !== undefined &&
      Number.isFinite(peerLaborCost) &&
      Number(peerLaborCost) >= 0 &&
      row.cur_sales > 0
    ) {
      const peerLaborPct =
        (Number(peerLaborCost) / centsToDollars(row.cur_sales)) * 100;
      if (Number.isFinite(peerLaborPct)) {
        peerLaborPctValues.push(peerLaborPct);
      }
    }
    const peerInvoiceSpend = invoiceSpendByStorePkCohortScope.get(row.store_id);
    if (
      peerInvoiceSpend !== undefined &&
      Number.isFinite(peerInvoiceSpend) &&
      Number(peerInvoiceSpend) >= 0
    ) {
      peerInvoiceSpendValues.push(Number(peerInvoiceSpend));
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
  const peerAvgLaborHoursRaw = avgOrNullRaw(peerLaborHoursValues);
  const peerAvgLaborHours =
    peerAvgLaborHoursRaw === null ? null : round2(peerAvgLaborHoursRaw);
  const peerAvgLaborPct = avgOrNull(peerLaborPctValues);
  const peerAvgInvoiceSpendRaw = avgOrNullRaw(peerInvoiceSpendValues);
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
  const storeLaborHoursRaw = laborHoursByStorePk.get(selectedStorePk);
  const storeLaborHours =
    storeLaborHoursRaw !== undefined &&
    Number.isFinite(storeLaborHoursRaw) &&
    Number(storeLaborHoursRaw) >= 0
      ? round2(Number(storeLaborHoursRaw))
      : null;
  const storeLaborCostRaw = laborCostByStorePk.get(selectedStorePk);
  const storeLaborPct =
    selectedRow &&
    selectedRow.has_cur &&
    selectedRow.cur_sales > 0 &&
    storeLaborCostRaw !== undefined &&
    Number.isFinite(storeLaborCostRaw) &&
    Number(storeLaborCostRaw) >= 0
      ? round1(
          (Number(storeLaborCostRaw) / centsToDollars(selectedRow.cur_sales)) *
            100,
        )
      : null;
  const storeInvoiceSpend =
    selectedStoreInvoiceSpend !== null &&
    Number.isFinite(selectedStoreInvoiceSpend) &&
    Number(selectedStoreInvoiceSpend) >= 0
      ? round2(Number(selectedStoreInvoiceSpend))
      : null;
  const storeLyInvoiceSpend =
    selectedStoreLyInvoiceSpend !== null &&
    Number.isFinite(selectedStoreLyInvoiceSpend) &&
    Number(selectedStoreLyInvoiceSpend) >= 0
      ? round2(Number(selectedStoreLyInvoiceSpend))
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

    const invoiceSpend = invoiceSpendByStorePkCohortScope.get(row.store_id);
    if (
      invoiceSpend !== undefined &&
      Number.isFinite(invoiceSpend) &&
      Number(invoiceSpend) >= 0 &&
      row.cur_sales > 0
    ) {
      const cogsPct =
        (Number(invoiceSpend) / centsToDollars(row.cur_sales)) * 100;
      if (Number.isFinite(cogsPct)) {
        cohortCogsPctValues.push(cogsPct);
      }
    }

    const laborCost = laborCostByStorePk.get(row.store_id);
    if (
      laborCost !== undefined &&
      Number.isFinite(laborCost) &&
      Number(laborCost) >= 0 &&
      row.cur_sales > 0
    ) {
      const laborPct =
        (Number(laborCost) / centsToDollars(row.cur_sales)) * 100;
      // Exclude zero/negative labor % values from benchmark distribution
      // so outlier/no-data rows do not collapse the axis floor to 0%.
      if (Number.isFinite(laborPct) && laborPct > 0) {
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

  const cogsPctMinRaw = quantileOrNull(cohortCogsPctValues, 0);
  const cogsPctMedianRaw = quantileOrNull(cohortCogsPctValues, 0.5);
  const cogsPctMaxRaw = quantileOrNull(cohortCogsPctValues, 1);
  const cogsPctMin = cogsPctMinRaw === null ? null : round1(cogsPctMinRaw);
  const cogsPctMedian =
    cogsPctMedianRaw === null ? null : round1(cogsPctMedianRaw);
  const cogsPctMax = cogsPctMaxRaw === null ? null : round1(cogsPctMaxRaw);

  const laborPctMinRaw = quantileOrNull(cohortLaborPctValues, 0);
  const laborPctMedianRaw = quantileOrNull(cohortLaborPctValues, 0.5);
  const laborPctMaxRaw = quantileOrNull(cohortLaborPctValues, 1);
  const laborPctMin = laborPctMinRaw === null ? null : round1(laborPctMinRaw);
  const laborPctMedian =
    laborPctMedianRaw === null ? null : round1(laborPctMedianRaw);
  const laborPctMax = laborPctMaxRaw === null ? null : round1(laborPctMaxRaw);

  const compPctByStorePkTotalScope = new Map<number, number>();
  const compPctByStorePkCohortScope = new Map<number, number>();
  const netSalesByStorePkTotalScope = new Map<number, number>();
  const netSalesByStorePkCohortScope = new Map<number, number>();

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
  const invoiceSpendRank = buildMetricRank({
    selectedStorePk,
    totalValuesByStorePk: invoiceSpendByStorePkTotalScope,
    cohortValuesByStorePk: invoiceSpendByStorePkCohortScope,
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
    laborPctMin,
    laborPctMedian,
    laborPctMax,
    compRank,
    netSalesRank,
    invoiceSpendRank,
    storeInvoiceSpend,
    storeLyInvoiceSpend,
    peerAvgInvoiceSpend,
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
      const laborHoursByStorePk = await getLaborHoursByStorePks({
        startDate: selectedWindow.startDate,
        endDate: selectedWindow.endDate,
        storePks: compEligibleStorePks,
      });
      effectivePeerScopeStorePkSet = cohortFromSelectedQuartile({
        valuesByStorePk: laborHoursByStorePk,
        selectedStorePk: storeMeta.storePk,
      });
    } else if (
      peerType === "cogs_quartile" ||
      peerType === "invoice_quartile"
    ) {
      const invoiceSpendByStorePk = await getInvoiceSpendByStorePks({
        startDate: selectedWindow.startDate,
        endDate: selectedWindow.endDate,
        storePks: compEligibleStorePks,
      });
      // Include comp-eligible stores with no invoice rows as zero spend so
      // quartile assignment does not collapse to tiny cohorts.
      for (const storePk of compEligibleStorePks) {
        if (!invoiceSpendByStorePk.has(storePk)) {
          invoiceSpendByStorePk.set(storePk, 0);
        }
      }
      effectivePeerScopeStorePkSet = cohortFromSelectedQuartile({
        valuesByStorePk: invoiceSpendByStorePk,
        selectedStorePk: storeMeta.storePk,
      });
    } else {
      effectivePeerScopeStorePkSet = new Set();
    }

    // Guardrail: if a cohort filter resolves to an empty/invalid group,
    // gracefully fall back to the full open-comp scope instead of returning
    // all peer metrics as N/A.
    if (
      !effectivePeerScopeStorePkSet ||
      effectivePeerScopeStorePkSet.size < 2 ||
      !effectivePeerScopeStorePkSet.has(storeMeta.storePk)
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

  const laborHoursByPeriod = await Promise.all(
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
      return getLaborHoursByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        storePks,
      });
    }),
  );

  const laborCostByPeriod = await Promise.all(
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
      return getLaborCostByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        storePks,
      });
    }),
  );

  const invoiceSpendByPeriod = await Promise.all(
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
      return getInvoiceSpendByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        storePks,
      });
    }),
  );

  const invoiceSpendByPeriodTotalScope = await Promise.all(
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
      return getInvoiceSpendByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        storePks,
      });
    }),
  );

  const selectedStoreInvoiceSpendByPeriod = await Promise.all(
    windows.map((window) =>
      getRawInvoiceSpendByStorePks({
        startDate: window.startDate,
        endDate: window.endDate,
        storePks: [storeMeta.storePk],
      }),
    ),
  );

  const selectedStoreLyInvoiceSpendByPeriod = await Promise.all(
    windows.map((window) =>
      getRawInvoiceSpendByStorePks({
        startDate: window.lyStartDate,
        endDate: window.lyEndDate,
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
      laborHoursByPeriod[idx] ?? new Map(),
      laborCostByPeriod[idx] ?? new Map(),
      invoiceSpendByPeriod[idx] ?? new Map(),
      invoiceSpendByPeriodTotalScope[idx] ?? new Map(),
      selectedStoreInvoiceSpendByPeriod[idx]?.get(storeMeta.storePk) ?? null,
      selectedStoreLyInvoiceSpendByPeriod[idx]?.get(storeMeta.storePk) ?? null,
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
