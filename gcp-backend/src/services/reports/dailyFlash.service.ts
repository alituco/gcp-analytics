/**
 * Daily Sales Flash report service.
 *
 * Fetches data from Athena (reusing existing SQL builders) and shapes it
 * into the DailyFlashReportData structure that feeds the PDF template.
 */
import { runAthenaQuery } from "../athena/athena.service";
import {
  storeDailyTotalsSql,
  storePeriodTotalsSql,
} from "../athena/queries/rusty.sql";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import { getBrandStoreMetadata } from "../../repositories/stores.repo";

import type {
  DailyFlashReportData,
  SummaryFlashRow,
  StoreFlashRow,
  DaySales,
} from "../../models/report.types";

// ── constants ───────────────────────────────────────────────────────────────

/** Store 536 is the sole corporate location */
const CORPORATE_STORE_ID = 536;
const RUSTY_TACO_BRAND_KEY = "rusty_taco";

// ── helpers ─────────────────────────────────────────────────────────────────

function num(v: string | null | undefined): number {
  return v == null ? 0 : Number(v) || 0;
}

function c2d(cents: number): number {
  return Math.round(cents) / 100;
}

function pctChange(cur: number, prev: number): number {
  if (prev === 0) return cur === 0 ? 0 : 100;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
}

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Shift a YYYY-MM-DD by `n` weeks (e.g. -52 = 364 days back). */
function shiftWeeks(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n * 7);
  return toYMD(d);
}

/** Get the Monday of the week containing `ymd`. */
function weekMonday(ymd: string): string {
  const d = new Date(ymd + "T00:00:00Z");
  const dow = d.getUTCDay(); // 0=Sun, 1=Mon, …, 6=Sat
  const diff = dow === 0 ? -6 : 1 - dow; // shift to Monday
  d.setUTCDate(d.getUTCDate() + diff);
  return toYMD(d);
}

/** Get the Sunday ending the week that starts on `monday`. */
function weekSunday(monday: string): string {
  const d = new Date(monday + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 6);
  return toYMD(d);
}

function formatShortDate(ymd: string): string {
  const [y, m, d] = ymd.split("-");
  return `${parseInt(m)}/${parseInt(d)}/${y}`;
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

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// ── main export ─────────────────────────────────────────────────────────────

export async function buildDailyFlashData(
  asOf: string,
  storeIds?: number[],
): Promise<DailyFlashReportData> {
  const requestedStoreIds = [...new Set(storeIds ?? [])]
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n))
    .sort((a, b) => a - b);

  const fiscalBounds = await getDailyFlashFiscalBounds(
    RUSTY_TACO_BRAND_KEY,
    asOf,
  );

  const monday = weekMonday(asOf);
  const sunday = weekSunday(monday);

  // Build 7 day date strings (Mon→Sun)
  const weekDays: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + i);
    weekDays.push(toYMD(d));
  }

  // Prior year equivalents — 52 weeks back so day-of-week aligns
  const lyMonday = shiftWeeks(monday, -52);
  const lySunday = shiftWeeks(sunday, -52);

  // Period boundaries
  const ptdStart = fiscalBounds.ptd.startDate;
  const lyPtdStart = fiscalBounds.lyPtd.startDate;
  const lyPtdEnd = fiscalBounds.lyPtd.endDate;
  const qtdStart = fiscalBounds.qtd.startDate;
  const lyQtdStart = fiscalBounds.lyQtd.startDate;
  const lyQtdEnd = fiscalBounds.lyQtd.endDate;
  const ytdStart = fiscalBounds.ytd.startDate;
  const lyYtdStart = fiscalBounds.lyYtd.startDate;
  const lyYtdEnd = fiscalBounds.lyYtd.endDate;

  // ── Fire all Athena queries in parallel ─────────────────────────────────
  const [
    curDailyRows,
    lyDailyRows,
    curPtdRows,
    lyPtdRows,
    curQtdRows,
    lyQtdRows,
    curYtdRows,
    lyYtdRows,
  ] = await Promise.all([
    // Daily store-level: this week
    runAthenaQuery(
      storeDailyTotalsSql({ startDate: monday, endDate: sunday, storeIds }),
    ),
    // Daily store-level: same week last year
    runAthenaQuery(
      storeDailyTotalsSql({
        startDate: lyMonday,
        endDate: lySunday,
        storeIds,
      }),
    ),
    // PTD
    runAthenaQuery(
      storePeriodTotalsSql({ startDate: ptdStart, endDate: asOf, storeIds }),
    ),
    runAthenaQuery(
      storePeriodTotalsSql({
        startDate: lyPtdStart,
        endDate: lyPtdEnd,
        storeIds,
      }),
    ),
    // QTD
    runAthenaQuery(
      storePeriodTotalsSql({ startDate: qtdStart, endDate: asOf, storeIds }),
    ),
    runAthenaQuery(
      storePeriodTotalsSql({
        startDate: lyQtdStart,
        endDate: lyQtdEnd,
        storeIds,
      }),
    ),
    // YTD
    runAthenaQuery(
      storePeriodTotalsSql({ startDate: ytdStart, endDate: asOf, storeIds }),
    ),
    runAthenaQuery(
      storePeriodTotalsSql({
        startDate: lyYtdStart,
        endDate: lyYtdEnd,
        storeIds,
      }),
    ),
  ]);

  // ── Index daily data by storeIdNum → date → sales (cents) ──────────────

  type DailyMap = Map<number, Map<string, number>>;

  function indexDaily(rows: Record<string, string | null>[]): DailyMap {
    const m: DailyMap = new Map();
    for (const r of rows) {
      const sid = num(r.store_id_num);
      const date = r.busi_date ?? "";
      const cents = num(r.net_sales_cents);
      if (!m.has(sid)) m.set(sid, new Map());
      m.get(sid)!.set(date, cents);
    }
    return m;
  }

  const curDaily = indexDaily(curDailyRows);
  const lyDaily = indexDaily(lyDailyRows);

  // ── Index period data by storeIdNum → sales (cents) ─────────────────────

  type PeriodMap = Map<number, number>;

  function indexPeriod(rows: Record<string, string | null>[]): PeriodMap {
    const m: PeriodMap = new Map();
    for (const r of rows) {
      m.set(num(r.store_id_num), num(r.net_sales_cents));
    }
    return m;
  }

  const curPtd = indexPeriod(curPtdRows);
  const lyPtd = indexPeriod(lyPtdRows);
  const curQtd = indexPeriod(curQtdRows);
  const lyQtd = indexPeriod(lyQtdRows);
  const curYtd = indexPeriod(curYtdRows);
  const lyYtd = indexPeriod(lyYtdRows);

  // ── Collect all store IDs from current daily data ───────────────────────

  const allStoreIds = new Set<number>();
  if (requestedStoreIds.length > 0) {
    // When caller passes explicit storeIds (PDF filter), treat that list as authoritative.
    for (const sid of requestedStoreIds) {
      allStoreIds.add(sid);
    }
  } else {
    // Default behavior: derive active stores from available data rows.
    for (const r of curDailyRows) {
      allStoreIds.add(num(r.store_id_num));
    }
    // Also include stores from period rows that may not have daily data this week.
    for (const r of curPtdRows) {
      allStoreIds.add(num(r.store_id_num));
    }
  }

  // Build a store_id_num → store_id (zero-padded) lookup
  const storeIdLookup = new Map<number, string>();
  for (const r of [...curDailyRows, ...curPtdRows]) {
    const sn = num(r.store_id_num);
    if (!storeIdLookup.has(sn)) {
      storeIdLookup.set(sn, r.store_id ?? String(sn));
    }
  }

  const brandStores = await getBrandStoreMetadata(RUSTY_TACO_BRAND_KEY);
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

  // Ensure every selected store has a display key even if it has zero rows in Athena.
  for (const sid of allStoreIds) {
    if (storeIdLookup.has(sid)) continue;
    const mappedStoreKey = storeIdNumToStoreKey.get(sid);
    if (mappedStoreKey) {
      storeIdLookup.set(sid, mappedStoreKey);
      continue;
    }
    storeIdLookup.set(sid, String(sid));
  }

  // ── Helper: build DaySales for a store on a given day ───────────────────

  function dayCell(storeIdNum: number, dayYmd: string): DaySales | null {
    // If this day is after asOf, it's a future day → null
    if (dayYmd > asOf) return null;

    const lyDay = shiftWeeks(dayYmd, -52);
    const cur = curDaily.get(storeIdNum)?.get(dayYmd) ?? 0;
    const ly = lyDaily.get(storeIdNum)?.get(lyDay) ?? 0;

    return {
      sales: c2d(cur),
      vsLY: pctChange(cur, ly),
    };
  }

  function periodCell(
    curMap: PeriodMap,
    lyMap: PeriodMap,
    storeIdNum: number,
  ): DaySales {
    const cur = curMap.get(storeIdNum) ?? 0;
    const ly = lyMap.get(storeIdNum) ?? 0;
    return { sales: c2d(cur), vsLY: pctChange(cur, ly) };
  }

  // WTD: sum of all days up to asOf for a store
  function wtdCell(storeIdNum: number): DaySales {
    let curTotal = 0;
    let lyTotal = 0;
    for (const dayYmd of weekDays) {
      if (dayYmd > asOf) break;
      const lyDay = shiftWeeks(dayYmd, -52);
      curTotal += curDaily.get(storeIdNum)?.get(dayYmd) ?? 0;
      lyTotal += lyDaily.get(storeIdNum)?.get(lyDay) ?? 0;
    }
    return { sales: c2d(curTotal), vsLY: pctChange(curTotal, lyTotal) };
  }

  // ── Build per-store rows (Section 2) ────────────────────────────────────

  // Preferred display order (corporate first, then franchise stores)
  const STORE_DISPLAY_ORDER = [
    536, 3959, 3958, 3858, 3876, 3896, 3848, 3863, 3770, 3826, 3769, 3830, 3898,
    3852, 3950, 3773, 3775, 3825, 3856, 3771, 3809, 3838, 3893, 3877,
  ];

  const orderIndex = new Map(STORE_DISPLAY_ORDER.map((id, i) => [id, i]));

  const sortedStoreIds = [...allStoreIds].sort((a, b) => {
    const ia = orderIndex.get(a) ?? 9999;
    const ib = orderIndex.get(b) ?? 9999;
    if (ia !== ib) return ia - ib;
    return a - b; // fallback: numeric order for stores not in the list
  });

  const storeRows: StoreFlashRow[] = sortedStoreIds.map((sid) => {
    const isCorp = sid === CORPORATE_STORE_ID;
    const storeId = storeIdLookup.get(sid) ?? String(sid);
    const meta =
      storeMetaByKey.get(storeId.trim()) ??
      storeMetaByKey.get(normalizeStoreKey(storeId)) ??
      storeMetaByKey.get(String(sid));
    const isComp = meta?.comp ?? true;
    const storeName = meta?.storeName;
    const franchiseeName = meta?.franchiseeName;
    const storeDisplayLabel = buildStoreDisplayLabel(
      storeId,
      franchiseeName,
      storeName,
    );

    return {
      storeId,
      storeIdNum: sid,
      comp: isComp,
      storeName,
      franchiseeName,
      storeDisplayLabel,
      label: franchiseeName ?? (isCorp ? "Corporate" : "Franchise"),
      days: weekDays.map((d) => dayCell(sid, d)),
      wtd: wtdCell(sid),
      ptd: periodCell(curPtd, lyPtd, sid),
      qtd: periodCell(curQtd, lyQtd, sid),
      ytd: periodCell(curYtd, lyYtd, sid),
    };
  });

  const isCompStore = (sid: number): boolean => {
    const storeId = storeIdLookup.get(sid) ?? String(sid);
    const meta =
      storeMetaByKey.get(storeId.trim()) ??
      storeMetaByKey.get(normalizeStoreKey(storeId)) ??
      storeMetaByKey.get(String(sid));
    // Default true to match DB default for legacy/missing mappings.
    return meta?.comp ?? true;
  };

  // ── Build summary rows (Section 1) ─────────────────────────────────────

  function aggregateRows(filter: (sid: number) => boolean): {
    days: (DaySales | null)[];
    wtd: DaySales;
    ptd: DaySales;
    qtd: DaySales;
    ytd: DaySales;
  } {
    const matchingIds = sortedStoreIds.filter(filter);

    const days = weekDays.map((dayYmd) => {
      if (dayYmd > asOf) return null;

      let curSum = 0;
      let lySum = 0;
      const lyDay = shiftWeeks(dayYmd, -52);
      for (const sid of matchingIds) {
        curSum += curDaily.get(sid)?.get(dayYmd) ?? 0;
        lySum += lyDaily.get(sid)?.get(lyDay) ?? 0;
      }
      return { sales: c2d(curSum), vsLY: pctChange(curSum, lySum) } as DaySales;
    });

    // WTD
    let wtdCur = 0;
    let wtdLy = 0;
    for (const dayYmd of weekDays) {
      if (dayYmd > asOf) break;
      const lyDay = shiftWeeks(dayYmd, -52);
      for (const sid of matchingIds) {
        wtdCur += curDaily.get(sid)?.get(dayYmd) ?? 0;
        wtdLy += lyDaily.get(sid)?.get(lyDay) ?? 0;
      }
    }

    // Periods
    function sumPeriod(m: PeriodMap): number {
      let s = 0;
      for (const sid of matchingIds) s += m.get(sid) ?? 0;
      return s;
    }

    return {
      days,
      wtd: { sales: c2d(wtdCur), vsLY: pctChange(wtdCur, wtdLy) },
      ptd: {
        sales: c2d(sumPeriod(curPtd)),
        vsLY: pctChange(sumPeriod(curPtd), sumPeriod(lyPtd)),
      },
      qtd: {
        sales: c2d(sumPeriod(curQtd)),
        vsLY: pctChange(sumPeriod(curQtd), sumPeriod(lyQtd)),
      },
      ytd: {
        sales: c2d(sumPeriod(curYtd)),
        vsLY: pctChange(sumPeriod(curYtd), sumPeriod(lyYtd)),
      },
    };
  }

  const corpAgg = aggregateRows((sid) => sid === CORPORATE_STORE_ID);
  const franAgg = aggregateRows((sid) => sid !== CORPORATE_STORE_ID);
  const totalAgg = aggregateRows(() => true);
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
    { label: "Corporate", ...corpAgg },
    { label: "Franchise", ...compFranAgg },
    { label: "Total", ...compTotalAgg },
  ];

  // ── Build header labels ─────────────────────────────────────────────────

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
  };
}
