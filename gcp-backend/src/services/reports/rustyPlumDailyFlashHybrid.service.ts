import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import {
  assertRustySalesRowsHaveTraffic,
  getRustyAuthoritativeDailySalesTrafficForDates,
} from "../../repositories/plumIngestion.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";
import { pool } from "../../config/db";
import type {
  DailyFlashObligationRow,
  DailyFlashReportData,
  DaySales,
  StoreFlashRow,
  SummaryFlashRow,
} from "../../models/report.types";

const RUSTY_TACO_BRAND_KEY = "rusty_taco";
const CORPORATE_STORE_ID = 536;
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Preferred display order (corporate first, then franchise stores)
const STORE_DISPLAY_ORDER = [
  536, 3959, 3958, 3858, 3876, 3896, 3848, 3863, 3770, 3826, 3769, 3830, 3898,
  3852, 3950, 3773, 3775, 3825, 3856, 3771, 3809, 3838, 3893, 3877,
];

type SalesByStoreByDate = Map<number, Map<string, number>>;
type DailyFlashMetric = "net_sales" | "traffic";

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function weekMonday(ymd: string): string {
  const d = new Date(ymd + "T00:00:00Z");
  const dow = d.getUTCDay(); // 0=Sun, 1=Mon, …, 6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setUTCDate(d.getUTCDate() + diff);
  return toYMD(d);
}

/** Shift a YYYY-MM-DD by n weeks (e.g. -52 = 364 days back). */
function shiftWeeks(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n * 7);
  return toYMD(d);
}

function weekDaysYmd(asOf: string): string[] {
  const monday = weekMonday(asOf);
  const out: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(monday + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + i);
    out.push(toYMD(d));
  }
  return out;
}

function formatShortDate(ymd: string): string {
  const [y, m, d] = ymd.split("-");
  return `${parseInt(m)}/${parseInt(d)}/${y}`;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function pctChange(cur: number, prev: number): number | null {
  if (prev === 0) return null;
  // Keep precision here so tiny non-zero values do not collapse to 0.0
  // before PDF formatting decides how many decimals to show.
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000000) / 10000;
}

function parseStoreIds(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  const values = Array.isArray(raw) ? raw : String(raw).split(",");
  const seen = new Set<number>();
  for (const value of values) {
    const n = Number.parseInt(String(value).trim(), 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    seen.add(n);
  }
  const out = [...seen].sort((a, b) => a - b);
  return out.length > 0 ? out : undefined;
}

function normalizeStoreIdNum(raw: string): number | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  const n = Number.parseInt(digits, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseNetSales(raw: string): number | null {
  const s = String(raw || "")
    .trim()
    .replace(/,/g, "");
  if (!s) return null;
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return round2(n);
}

function parseTraffic(raw: unknown): number | null {
  const n =
    typeof raw === "number"
      ? raw
      : Number.parseFloat(
          String(raw ?? "")
            .trim()
            .replace(/,/g, ""),
        );
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.round(n));
}

function salesFor(
  salesByStoreByDate: SalesByStoreByDate,
  storeIdNum: number,
  ymd: string,
): number {
  return salesByStoreByDate.get(storeIdNum)?.get(ymd) ?? 0;
}

function sumRangeForStore(
  salesByStoreByDate: SalesByStoreByDate,
  storeIdNum: number,
  startDate: string,
  endDate: string,
): number {
  const byDate = salesByStoreByDate.get(storeIdNum);
  if (!byDate) return 0;
  let sum = 0;
  for (const [date, sales] of byDate.entries()) {
    if (date < startDate || date > endDate) continue;
    sum += sales;
  }
  return round2(sum);
}

function hasAnyDataInRange(
  salesByStoreByDate: SalesByStoreByDate,
  storeIdNum: number,
  startDate: string,
  endDate: string,
): boolean {
  const byDate = salesByStoreByDate.get(storeIdNum);
  if (!byDate) return false;
  for (const date of byDate.keys()) {
    if (date >= startDate && date <= endDate) return true;
  }
  return false;
}

function storeIdsWithDataInRange(
  salesByStoreByDate: SalesByStoreByDate,
  startDate: string,
  endDate: string,
): Set<number> {
  const out = new Set<number>();
  for (const [sid] of salesByStoreByDate.entries()) {
    if (hasAnyDataInRange(salesByStoreByDate, sid, startDate, endDate)) {
      out.add(sid);
    }
  }
  return out;
}

function minYmd(values: string[]): string {
  let out = values[0] ?? "";
  for (const value of values) {
    if (value < out) out = value;
  }
  return out;
}

function normalizeStoreKey(v: string): string {
  const digits = v.replace(/\D/g, "");
  if (!digits) return v.trim();
  return String(parseInt(digits, 10));
}

function escapeRegex(v: string): string {
  return v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeStoreDisplayName(name: string, storeKey: string): string {
  let out = name.trim();

  // Strip leading ID decorations like "(3959) " or "3959 - ".
  out = out.replace(/^\s*\(?\d+\)?\s*(?:[-:]\s*)?/u, "");

  // Strip trailing self-ID decorations like "#3959", "(3959)", "- 3959".
  const normalizedKey = normalizeStoreKey(storeKey);
  if (normalizedKey) {
    const key = escapeRegex(normalizedKey);
    out = out.replace(
      new RegExp(
        `\\s*(?:#\\s*${key}|\\(${key}\\)|[-:]\\s*${key}|${key})\\s*$`,
        "u",
      ),
      "",
    );
  }

  out = out.replace(/\s{2,}/g, " ").trim();
  return out || name.trim();
}

function buildStoreDisplayLabel(
  storeId: string,
  franchiseeName?: string,
  storeName?: string,
): string {
  const cleanFranchisee = franchiseeName?.trim();
  const cleanStoreName = storeName?.trim();
  if (cleanFranchisee && cleanStoreName) {
    return `${storeId} | ${cleanFranchisee} | ${cleanStoreName}`;
  }
  if (cleanStoreName) {
    return `${storeId} | ${cleanStoreName}`;
  }
  return storeId;
}

function sumNullable(values: (number | null)[]): number {
  let total = 0;
  for (const value of values) {
    if (value == null) continue;
    total += value;
  }
  return round2(total);
}

async function fetchObligationRows(input: {
  monday: string;
  asOf: string;
  weekDays: string[];
  storeIds: number[];
}): Promise<DailyFlashObligationRow[]> {
  const buildZeros = (): DailyFlashObligationRow[] => {
    const zeroDays = input.weekDays.map((day) => (day > input.asOf ? null : 0));
    return [
      { label: "Royalty", days: zeroDays, wtd: 0 },
      { label: "Ad Fund", days: zeroDays, wtd: 0 },
    ];
  };

  if (input.storeIds.length === 0) return buildZeros();

  const sql = `
SELECT
  d.business_date::text AS business_date,
  COALESCE(
    SUM(
      (
        COALESCE(historical.net_sales, d.net_sales)::numeric
        * COALESCE(rr.royalty_rate_bps, 0)::numeric
      ) / 10000.0
    ),
    0
  ) AS royalty_amount,
  COALESCE(
    SUM(
      (
        COALESCE(historical.net_sales, d.net_sales)::numeric
        * COALESCE(ar.ad_fund_rate_bps, 0)::numeric
      ) / 10000.0
    ),
    0
  ) AS ad_fund_amount
FROM public.pos_daily_store_sales_canonical d
JOIN public.stores s
  ON s.id = d.store_id
 AND s.brand_key = d.brand_key
LEFT JOIN public.rusty_daily_store_sales_overrides historical
  ON historical.brand_key = d.brand_key
 AND historical.store_id = d.store_id
 AND historical.business_date = d.business_date
 AND historical.active = true
LEFT JOIN LATERAL (
  SELECT r.royalty_rate_bps
  FROM public.store_royalty_rates r
  WHERE r.brand_key = s.brand_key
    AND r.store_key = s.store_key
    AND r.effective_start_date <= d.business_date
    AND (r.effective_end_date IS NULL OR r.effective_end_date >= d.business_date)
  ORDER BY r.effective_start_date DESC
  LIMIT 1
) rr ON true
LEFT JOIN LATERAL (
  SELECT r.ad_fund_rate_bps
  FROM public.store_ad_fund_rates r
  WHERE r.brand_key = s.brand_key
    AND r.store_key = s.store_key
    AND r.effective_start_date <= d.business_date
    AND (r.effective_end_date IS NULL OR r.effective_end_date >= d.business_date)
  ORDER BY r.effective_start_date DESC
  LIMIT 1
) ar ON true
WHERE d.brand_key = $1
  AND s.brand_key = $1
  AND d.business_date >= $2::date
  AND d.business_date <= $3::date
  AND CASE
        WHEN historical.net_sales IS NOT NULL
          OR historical.trans_count IS NOT NULL
        THEN true
        ELSE COALESCE(d.no_data, false) = false
      END
  AND s.store_key ~ '^[0-9]+$'
  AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ANY($4::int[])
GROUP BY d.business_date
ORDER BY d.business_date
  `.trim();

  const { rows } = await pool.query<
    Record<
      "business_date" | "royalty_amount" | "ad_fund_amount",
      number | string | null
    >
  >(sql, [RUSTY_TACO_BRAND_KEY, input.monday, input.asOf, input.storeIds]);

  const royaltyByDate = new Map<string, number>();
  const adFundByDate = new Map<string, number>();

  for (const row of rows) {
    const day = String(row.business_date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;

    const royalty = Number(row.royalty_amount ?? 0);
    const adFund = Number(row.ad_fund_amount ?? 0);
    royaltyByDate.set(day, Number.isFinite(royalty) ? round2(royalty) : 0);
    adFundByDate.set(day, Number.isFinite(adFund) ? round2(adFund) : 0);
  }

  const royaltyDays = input.weekDays.map((day) =>
    day > input.asOf ? null : round2(royaltyByDate.get(day) ?? 0),
  );
  const adFundDays = input.weekDays.map((day) =>
    day > input.asOf ? null : round2(adFundByDate.get(day) ?? 0),
  );

  const royaltyWtd = sumNullable(royaltyDays);
  const adFundWtd = sumNullable(adFundDays);

  return [
    { label: "Royalty", days: royaltyDays, wtd: royaltyWtd },
    { label: "Ad Fund", days: adFundDays, wtd: adFundWtd },
  ];
}

export async function buildRustyPlumHybridDailyFlashData(
  asOf: string,
  rawStoreIds?: unknown,
  systemStoreIds?: number[],
): Promise<DailyFlashReportData> {
  return buildRustyPlumHybridDailyFlashDataForMetric(
    "net_sales",
    asOf,
    rawStoreIds,
    systemStoreIds,
  );
}

export async function buildRustyPlumHybridDailyTrafficFlashData(
  asOf: string,
  rawStoreIds?: unknown,
  systemStoreIds?: number[],
): Promise<DailyFlashReportData> {
  return buildRustyPlumHybridDailyFlashDataForMetric(
    "traffic",
    asOf,
    rawStoreIds,
    systemStoreIds,
  );
}

async function buildRustyPlumHybridDailyFlashDataForMetric(
  metric: DailyFlashMetric,
  asOf: string,
  rawStoreIds?: unknown,
  systemStoreIds?: number[],
): Promise<DailyFlashReportData> {
  const requestedStoreIds = parseStoreIds(rawStoreIds);
  const systemScope = systemStoreIds ? new Set(systemStoreIds) : null;
  const fetchStoreIds = systemStoreIds
    ? [...new Set([...(requestedStoreIds ?? []), ...systemStoreIds])]
    : undefined;
  const fiscalBounds = await getDailyFlashFiscalBounds(
    RUSTY_TACO_BRAND_KEY,
    asOf,
  );

  const monday = weekMonday(asOf);
  const lyMonday = shiftWeeks(monday, -52);
  const weekDays = weekDaysYmd(asOf);

  // Pull one Plum range that covers all current + LY windows we need.
  const fetchStart = minYmd([
    fiscalBounds.ytd.startDate,
    fiscalBounds.lyYtd.startDate,
    monday,
    lyMonday,
  ]);

  const [brandStores, dailyRows] = await Promise.all([
    getBrandStoreMetadata(RUSTY_TACO_BRAND_KEY),
    fetchStoreIds?.length === 0
      ? Promise.resolve([])
      : getRustyAuthoritativeDailySalesTrafficForDates(
          fetchStart,
          asOf,
          fetchStoreIds,
        ),
  ]);

  const storeMetaByKey = new Map<
    string,
    {
      storeName: string;
      franchiseeName?: string;
      comp: boolean;
    }
  >();
  const storeIdNumToStoreKey = new Map<number, string>();
  for (const s of brandStores) {
    const cleanName = sanitizeStoreDisplayName(s.display_name, s.store_key);
    const cleanFranchisee = s.franchisee_name?.trim() || undefined;
    const meta = {
      storeName: cleanName,
      franchiseeName: cleanFranchisee,
      comp: s.comp ?? true,
    };

    storeMetaByKey.set(s.store_key.trim(), meta);
    storeMetaByKey.set(normalizeStoreKey(s.store_key), meta);

    const sidNum = Number.parseInt(normalizeStoreKey(s.store_key), 10);
    if (Number.isFinite(sidNum) && sidNum > 0) {
      storeIdNumToStoreKey.set(sidNum, s.store_key.trim());
    }
  }

  const salesByStoreByDate: SalesByStoreByDate = new Map();
  for (const row of dailyRows) {
    if (row.no_data) continue;
    const sid = normalizeStoreIdNum(row.store_key);
    if (sid == null) continue;

    let value: number | null;
    if (metric === "traffic") {
      value = parseTraffic(row.trans_count);
    } else {
      value = parseNetSales(row.net_sales);
    }
    if (value == null) continue;

    let byDate = salesByStoreByDate.get(sid);
    if (!byDate) {
      byDate = new Map<string, number>();
      salesByStoreByDate.set(sid, byDate);
    }
    byDate.set(row.business_date, value);

    if (!storeIdNumToStoreKey.has(sid)) {
      storeIdNumToStoreKey.set(sid, row.store_key.trim());
    }
  }

  const scopedStoreIds = new Set<number>();
  if (requestedStoreIds && requestedStoreIds.length > 0) {
    for (const sid of requestedStoreIds) scopedStoreIds.add(sid);
  } else {
    // Default to stores that actually have current-year Plum rows.
    for (const [sid, byDate] of salesByStoreByDate.entries()) {
      let hasCurrentYearData = false;
      for (const date of byDate.keys()) {
        if (date >= fiscalBounds.ytd.startDate && date <= asOf) {
          hasCurrentYearData = true;
          break;
        }
      }
      if (hasCurrentYearData) scopedStoreIds.add(sid);
    }

    if (scopedStoreIds.size === 0) {
      // Fallback: include anything returned from Plum in the fetch range.
      for (const sid of salesByStoreByDate.keys()) scopedStoreIds.add(sid);
    }
    if (scopedStoreIds.size === 0) {
      // Last fallback: include known active brand stores.
      for (const sid of storeIdNumToStoreKey.keys()) scopedStoreIds.add(sid);
    }
  }

  let currentWeekDataPoints = 0;
  for (const sid of scopedStoreIds) {
    if (hasAnyDataInRange(salesByStoreByDate, sid, monday, asOf)) {
      currentWeekDataPoints += 1;
    }
  }

  if (currentWeekDataPoints === 0) {
    const metricDescription =
      metric === "traffic" ? "transaction counts" : "net sales";
    throw new Error(
      `pos_daily_store_sales_canonical has no valid ${metricDescription} for current week in the selected store checklist; cannot build POS PDF`,
    );
  }

  // System totals retain valid sales in each period even when a store has
  // since left the checklist. Caller-provided System scope enforces user
  // access and explicit filters; the checklist only controls detail and comp.
  const currentSystemSummaryStoreIds = storeIdsWithDataInRange(
    salesByStoreByDate,
    fiscalBounds.ytd.startDate,
    asOf,
  );
  const lySystemSummaryStoreIds = storeIdsWithDataInRange(
    salesByStoreByDate,
    fiscalBounds.lyYtd.startDate,
    fiscalBounds.lyYtd.endDate,
  );
  if (systemScope) {
    for (const ids of [currentSystemSummaryStoreIds, lySystemSummaryStoreIds]) {
      for (const sid of ids) {
        if (!systemScope.has(sid)) ids.delete(sid);
      }
    }
  }

  if (metric === "traffic") {
    const includedIds = new Set([
      ...scopedStoreIds,
      ...currentSystemSummaryStoreIds,
      ...lySystemSummaryStoreIds,
    ]);
    assertRustySalesRowsHaveTraffic(
      dailyRows.filter((row) => {
        const sid = normalizeStoreIdNum(row.store_key);
        const inReportPeriod =
          (row.business_date >= fiscalBounds.ytd.startDate &&
            row.business_date <= asOf) ||
          (row.business_date >= fiscalBounds.lyYtd.startDate &&
            row.business_date <= fiscalBounds.lyYtd.endDate);
        return sid !== null && includedIds.has(sid) && inReportPeriod;
      }),
    );
  }

  const storeIdLookup = new Map<number, string>();
  const allReferencedStoreIds = new Set<number>([
    ...scopedStoreIds,
    ...currentSystemSummaryStoreIds,
    ...lySystemSummaryStoreIds,
  ]);
  for (const sid of allReferencedStoreIds) {
    storeIdLookup.set(sid, storeIdNumToStoreKey.get(sid) ?? String(sid));
  }

  const dayCell = (storeIdNum: number, dayYmd: string): DaySales | null => {
    if (dayYmd > asOf) return null;
    const lyDay = shiftWeeks(dayYmd, -52);
    const cur = salesFor(salesByStoreByDate, storeIdNum, dayYmd);
    const ly = salesFor(salesByStoreByDate, storeIdNum, lyDay);
    return { sales: round2(cur), vsLY: pctChange(cur, ly) };
  };

  const wtdCell = (storeIdNum: number): DaySales => {
    let curTotal = 0;
    let lyTotal = 0;
    for (const dayYmd of weekDays) {
      if (dayYmd > asOf) break;
      const lyDay = shiftWeeks(dayYmd, -52);
      curTotal += salesFor(salesByStoreByDate, storeIdNum, dayYmd);
      lyTotal += salesFor(salesByStoreByDate, storeIdNum, lyDay);
    }
    return { sales: round2(curTotal), vsLY: pctChange(curTotal, lyTotal) };
  };

  const periodCell = (
    storeIdNum: number,
    curStart: string,
    curEnd: string,
    lyStart: string,
    lyEnd: string,
  ): DaySales => {
    const cur = sumRangeForStore(
      salesByStoreByDate,
      storeIdNum,
      curStart,
      curEnd,
    );
    const ly = sumRangeForStore(salesByStoreByDate, storeIdNum, lyStart, lyEnd);
    return { sales: round2(cur), vsLY: pctChange(cur, ly) };
  };

  const orderIndex = new Map(STORE_DISPLAY_ORDER.map((id, i) => [id, i]));
  const sortStoreIds = (ids: Set<number>): number[] =>
    [...ids].sort((a, b) => {
      const ia = orderIndex.get(a) ?? 9999;
      const ib = orderIndex.get(b) ?? 9999;
      if (ia !== ib) return ia - ib;
      return a - b;
    });

  const sortedScopedStoreIds = sortStoreIds(scopedStoreIds);
  const sortedSystemSummaryStoreIds = sortStoreIds(
    currentSystemSummaryStoreIds,
  );
  const sortedLySystemSummaryStoreIds = sortStoreIds(lySystemSummaryStoreIds);
  const obligationRows =
    metric === "traffic"
      ? []
      : await fetchObligationRows({
          monday,
          asOf,
          weekDays,
          storeIds: sortedScopedStoreIds,
        });

  const storeRows: StoreFlashRow[] = sortedScopedStoreIds.map((sid) => {
    const isCorp = sid === CORPORATE_STORE_ID;
    const storeId = storeIdLookup.get(sid) ?? String(sid);
    const meta =
      storeMetaByKey.get(storeId.trim()) ??
      storeMetaByKey.get(normalizeStoreKey(storeId)) ??
      storeMetaByKey.get(String(sid));

    const isComp = meta?.comp ?? true;
    const storeName = meta?.storeName;
    const franchiseeName = meta?.franchiseeName;

    return {
      storeId,
      storeIdNum: sid,
      comp: isComp,
      storeName,
      franchiseeName,
      storeDisplayLabel: buildStoreDisplayLabel(
        storeId,
        franchiseeName,
        storeName,
      ),
      label: franchiseeName ?? (isCorp ? "Corporate" : "Franchise"),
      days: weekDays.map((d) => dayCell(sid, d)),
      wtd: wtdCell(sid),
      ptd: periodCell(
        sid,
        fiscalBounds.ptd.startDate,
        asOf,
        fiscalBounds.lyPtd.startDate,
        fiscalBounds.lyPtd.endDate,
      ),
      qtd: periodCell(
        sid,
        fiscalBounds.qtd.startDate,
        asOf,
        fiscalBounds.lyQtd.startDate,
        fiscalBounds.lyQtd.endDate,
      ),
      ytd: periodCell(
        sid,
        fiscalBounds.ytd.startDate,
        asOf,
        fiscalBounds.lyYtd.startDate,
        fiscalBounds.lyYtd.endDate,
      ),
    };
  });

  const isCompStore = (sid: number): boolean => {
    const storeId = storeIdLookup.get(sid) ?? String(sid);
    const meta =
      storeMetaByKey.get(storeId.trim()) ??
      storeMetaByKey.get(normalizeStoreKey(storeId)) ??
      storeMetaByKey.get(String(sid));
    return meta?.comp ?? true;
  };

  function aggregateRows(filter: (sid: number) => boolean): {
    days: (DaySales | null)[];
    wtd: DaySales;
    ptd: DaySales;
    qtd: DaySales;
    ytd: DaySales;
  } {
    const matchingIds = sortedScopedStoreIds.filter(filter);

    const days = weekDays.map((dayYmd) => {
      if (dayYmd > asOf) return null;
      let curSum = 0;
      let lySum = 0;
      const lyDay = shiftWeeks(dayYmd, -52);
      for (const sid of matchingIds) {
        curSum += salesFor(salesByStoreByDate, sid, dayYmd);
        lySum += salesFor(salesByStoreByDate, sid, lyDay);
      }
      return { sales: round2(curSum), vsLY: pctChange(curSum, lySum) };
    });

    let wtdCur = 0;
    let wtdLy = 0;
    for (const dayYmd of weekDays) {
      if (dayYmd > asOf) break;
      const lyDay = shiftWeeks(dayYmd, -52);
      for (const sid of matchingIds) {
        wtdCur += salesFor(salesByStoreByDate, sid, dayYmd);
        wtdLy += salesFor(salesByStoreByDate, sid, lyDay);
      }
    }

    const sumPeriod = (
      curStart: string,
      curEnd: string,
      lyStart: string,
      lyEnd: string,
    ): DaySales => {
      let cur = 0;
      let ly = 0;
      for (const sid of matchingIds) {
        cur += sumRangeForStore(salesByStoreByDate, sid, curStart, curEnd);
        ly += sumRangeForStore(salesByStoreByDate, sid, lyStart, lyEnd);
      }
      return { sales: round2(cur), vsLY: pctChange(cur, ly) };
    };

    return {
      days,
      wtd: { sales: round2(wtdCur), vsLY: pctChange(wtdCur, wtdLy) },
      ptd: sumPeriod(
        fiscalBounds.ptd.startDate,
        asOf,
        fiscalBounds.lyPtd.startDate,
        fiscalBounds.lyPtd.endDate,
      ),
      qtd: sumPeriod(
        fiscalBounds.qtd.startDate,
        asOf,
        fiscalBounds.lyQtd.startDate,
        fiscalBounds.lyQtd.endDate,
      ),
      ytd: sumPeriod(
        fiscalBounds.ytd.startDate,
        asOf,
        fiscalBounds.lyYtd.startDate,
        fiscalBounds.lyYtd.endDate,
      ),
    };
  }

  const aggregateSummaryRows = (
    currentIds: number[],
    lyIds: number[],
    filter: (sid: number) => boolean,
  ): {
    days: (DaySales | null)[];
    wtd: DaySales;
    ptd: DaySales;
    qtd: DaySales;
    ytd: DaySales;
  } => {
    const currentMatchingIds = currentIds.filter(filter);
    const lyMatchingIds = lyIds.filter(filter);

    const days = weekDays.map((dayYmd) => {
      if (dayYmd > asOf) return null;
      let curSum = 0;
      let lySum = 0;
      const lyDay = shiftWeeks(dayYmd, -52);
      for (const sid of currentMatchingIds) {
        curSum += salesFor(salesByStoreByDate, sid, dayYmd);
      }
      for (const sid of lyMatchingIds) {
        lySum += salesFor(salesByStoreByDate, sid, lyDay);
      }
      return { sales: round2(curSum), vsLY: pctChange(curSum, lySum) };
    });

    let wtdCur = 0;
    let wtdLy = 0;
    for (const dayYmd of weekDays) {
      if (dayYmd > asOf) break;
      const lyDay = shiftWeeks(dayYmd, -52);
      for (const sid of currentMatchingIds) {
        wtdCur += salesFor(salesByStoreByDate, sid, dayYmd);
      }
      for (const sid of lyMatchingIds) {
        wtdLy += salesFor(salesByStoreByDate, sid, lyDay);
      }
    }

    const sumPeriod = (
      curStart: string,
      curEnd: string,
      lyStart: string,
      lyEnd: string,
    ): DaySales => {
      let cur = 0;
      let ly = 0;
      for (const sid of currentMatchingIds) {
        cur += sumRangeForStore(salesByStoreByDate, sid, curStart, curEnd);
      }
      for (const sid of lyMatchingIds) {
        ly += sumRangeForStore(salesByStoreByDate, sid, lyStart, lyEnd);
      }
      return { sales: round2(cur), vsLY: pctChange(cur, ly) };
    };

    return {
      days,
      wtd: { sales: round2(wtdCur), vsLY: pctChange(wtdCur, wtdLy) },
      ptd: sumPeriod(
        fiscalBounds.ptd.startDate,
        asOf,
        fiscalBounds.lyPtd.startDate,
        fiscalBounds.lyPtd.endDate,
      ),
      qtd: sumPeriod(
        fiscalBounds.qtd.startDate,
        asOf,
        fiscalBounds.lyQtd.startDate,
        fiscalBounds.lyQtd.endDate,
      ),
      ytd: sumPeriod(
        fiscalBounds.ytd.startDate,
        asOf,
        fiscalBounds.lyYtd.startDate,
        fiscalBounds.lyYtd.endDate,
      ),
    };
  };

  const corpAgg = aggregateSummaryRows(
    sortedSystemSummaryStoreIds,
    sortedLySystemSummaryStoreIds,
    (sid) => sid === CORPORATE_STORE_ID,
  );
  const franAgg = aggregateSummaryRows(
    sortedSystemSummaryStoreIds,
    sortedLySystemSummaryStoreIds,
    (sid) => sid !== CORPORATE_STORE_ID,
  );
  const totalAgg = aggregateSummaryRows(
    sortedSystemSummaryStoreIds,
    sortedLySystemSummaryStoreIds,
    () => true,
  );
  const compCorpAgg = aggregateRows((sid) => sid === CORPORATE_STORE_ID);
  const compFranAgg = aggregateRows(
    (sid) => sid !== CORPORATE_STORE_ID && isCompStore(sid),
  );
  const compTotalAgg = aggregateRows(
    (sid) => sid === CORPORATE_STORE_ID || isCompStore(sid),
  );

  const summary: SummaryFlashRow[] = [
    { label: "Corporate", ...corpAgg },
    { label: "Franchise", ...franAgg },
    { label: "Total", ...totalAgg },
  ];

  const compSummary: SummaryFlashRow[] = [
    { label: "Corporate", ...compCorpAgg },
    { label: "Franchise", ...compFranAgg },
    { label: "Total", ...compTotalAgg },
  ];

  const dayHeaders = weekDays.map(
    (ymd, i) =>
      `${DAY_NAMES[i]} ${parseInt(ymd.slice(5, 7))}/${parseInt(ymd.slice(8, 10))}`,
  );
  const dayDates = weekDays.map(formatShortDate);
  const mondayFormatted = formatShortDate(monday);

  return {
    weekLabel: `Week of ${mondayFormatted}`,
    asOf,
    dayHeaders,
    dayDates,
    summary,
    compSummary,
    stores: storeRows,
    corporateStoreId: CORPORATE_STORE_ID,
    obligationRows,
  };
}
