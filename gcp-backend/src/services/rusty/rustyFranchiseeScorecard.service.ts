import { pool } from "../../config/db";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";

const BRAND_KEY = "rusty_taco";

export type ScorecardPeriod = "WTD" | "PTD" | "QTD" | "YTD";
export type ScorecardStatus =
  | "above_average"
  | "average"
  | "below_average"
  | "not_comp_or_no_data"
  | "no_ly_baseline";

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
  has_cur: boolean;
  has_ly: boolean;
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
  overview: FranchiseeScorecardPeriodMetric;
  byPeriod: FranchiseeScorecardPeriodMetric[];
};

const PERIODS: ScorecardPeriod[] = ["WTD", "PTD", "QTD", "YTD"];
const AVERAGE_BAND_PCT_POINTS = 1;

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function shiftWeeks(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n * 7);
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

function pctOrNull(cur: number, ly: number): number | null {
  if (ly <= 0) return null;
  return round1(((cur - ly) / Math.abs(ly)) * 100);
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

function classifyPerformance(
  deltaPctPoints: number | null,
): Exclude<ScorecardStatus, "not_comp_or_no_data" | "no_ly_baseline"> {
  if (deltaPctPoints === null) return "average";
  if (deltaPctPoints > AVERAGE_BAND_PCT_POINTS) return "above_average";
  if (deltaPctPoints < -AVERAGE_BAND_PCT_POINTS) return "below_average";
  return "average";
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
  const normalized = [...new Set(storeIdNums)]
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n));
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

async function getPeriodRows(window: PeriodWindow): Promise<PeriodRow[]> {
  const { rows } = await pool.query<PeriodRow>(
    `
WITH cur AS (
  SELECT
    d.store_id,
    COALESCE(SUM(d.net_sales_cents), 0)::bigint AS cur_sales
  FROM serving.fact_store_day d
  JOIN serving.store_comp_day scd
    ON scd.brand_key = d.brand_key
   AND scd.store_id = d.store_id
   AND scd.business_date = d.business_date
   AND scd.is_comp = true
  WHERE d.brand_key = $1
    AND d.business_date BETWEEN $2::date AND $3::date
  GROUP BY d.store_id
),
ly AS (
  SELECT
    d.store_id,
    COALESCE(SUM(d.net_sales_cents), 0)::bigint AS ly_sales
  FROM serving.fact_store_day d
  JOIN serving.store_comp_day scd
    ON scd.brand_key = d.brand_key
   AND scd.store_id = d.store_id
   AND scd.business_date = d.business_date
   AND scd.is_comp = true
  WHERE d.brand_key = $1
    AND d.business_date BETWEEN $4::date AND $5::date
  GROUP BY d.store_id
)
SELECT
  COALESCE(cur.store_id, ly.store_id)::bigint AS store_id,
  COALESCE(cur.cur_sales, 0)::bigint AS cur_sales,
  COALESCE(ly.ly_sales, 0)::bigint AS ly_sales,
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
    has_cur: Boolean(row.has_cur),
    has_ly: Boolean(row.has_ly),
  }));
}

async function resolvePeriodWindows(asOf: string): Promise<PeriodWindow[]> {
  const fiscal = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
  const wtdStart = startOfWeekMonday(asOf);
  return [
    {
      period: "WTD",
      startDate: wtdStart,
      endDate: asOf,
      lyStartDate: shiftWeeks(wtdStart, -52),
      lyEndDate: shiftWeeks(asOf, -52),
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

function buildPeriodMetric(
  window: PeriodWindow,
  rows: PeriodRow[],
  selectedStorePk: number,
  peerScopeStorePkSet?: Set<number>,
): FranchiseeScorecardPeriodMetric {
  const peerCompPcts: number[] = [];
  let selectedRow: PeriodRow | null = null;

  for (const row of rows) {
    if (peerScopeStorePkSet && !peerScopeStorePkSet.has(row.store_id)) {
      continue;
    }

    if (row.store_id === selectedStorePk) {
      selectedRow = row;
    }

    // Show selected store metrics separately, but keep peer calculations as
    // "other stores" by excluding the selected store from the peer pool.
    if (row.store_id === selectedStorePk) {
      continue;
    }

    if (!row.has_cur) continue;
    const compPct = pctOrNull(row.cur_sales, row.ly_sales);
    if (compPct !== null) {
      peerCompPcts.push(compPct);
    }
  }

  let storeCompPct: number | null = null;
  let status: ScorecardStatus = "not_comp_or_no_data";

  if (selectedRow && selectedRow.has_cur) {
    const pct = pctOrNull(selectedRow.cur_sales, selectedRow.ly_sales);
    if (pct === null) {
      status = "no_ly_baseline";
    } else {
      storeCompPct = pct;
    }
  }

  const peerAvgCompPct = avgOrNull(peerCompPcts);
  const deltaPctPoints =
    storeCompPct !== null && peerAvgCompPct !== null
      ? round1(storeCompPct - peerAvgCompPct)
      : null;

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
    peerStoreCount: peerCompPcts.length,
    status,
  };
}

export async function getRustyFranchiseeScorecard(input: {
  asOf: string;
  selectedStoreIdNum: number;
  selectedPeriod: ScorecardPeriod;
  peerScopeStoreIdNums?: number[];
}): Promise<RustyFranchiseeScorecardResponse | null> {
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

  const rowsByPeriod = await Promise.all(
    windows.map((window) => getPeriodRows(window)),
  );

  const byPeriod = windows.map((window, idx) =>
    buildPeriodMetric(
      window,
      rowsByPeriod[idx] ?? [],
      storeMeta.storePk,
      peerScopeStorePkSet,
    ),
  );

  const overview =
    byPeriod.find((metric) => metric.period === input.selectedPeriod) ??
    byPeriod[0];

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
    overview,
    byPeriod,
  };
}
