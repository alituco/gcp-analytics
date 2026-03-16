import { getBrandStoreMetadata } from "../../repositories/stores.repo";
import { getPlumDailySalesForDates } from "../../repositories/plumIngestion.repo";
import type {
  DailyFlashReportData,
  SummaryFlashRow,
  StoreFlashRow,
} from "../../models/report.types";
import { buildDailyFlashData } from "./dailyFlash.service";

const RUSTY_TACO_BRAND_KEY = "rusty_taco";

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
  return Math.round(n * 100) / 100;
}

function parseStoreIds(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const ids = raw
      .map((v) => Number.parseInt(String(v), 10))
      .filter((n) => Number.isFinite(n) && n > 0);
    return ids.length ? ids : undefined;
  }
  const str = String(raw);
  const ids = str
    .split(",")
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  return ids.length ? ids : undefined;
}

async function buildCompByStoreId(): Promise<Map<number, boolean>> {
  const brandStores = await getBrandStoreMetadata(RUSTY_TACO_BRAND_KEY);
  const out = new Map<number, boolean>();
  for (const s of brandStores) {
    const n = normalizeStoreIdNum(s.store_key);
    if (n == null) continue;
    out.set(n, s.comp ?? true);
  }
  return out;
}

function recomputeSummarySalesOnly(
  rows: StoreFlashRow[],
  target: SummaryFlashRow[],
  asOf: string,
  days: string[],
  corporateStoreId: number,
): void {
  const filters: Array<(sid: number) => boolean> = [
    (sid) => sid === corporateStoreId, // Corporate
    (sid) => sid !== corporateStoreId, // Franchise
    () => true, // Total
  ];

  for (let i = 0; i < target.length && i < filters.length; i += 1) {
    const filter = filters[i];
    const row = target[i];
    for (let dayIdx = 0; dayIdx < days.length; dayIdx += 1) {
      const dayYmd = days[dayIdx];
      if (dayYmd > asOf) continue;
      let sum = 0;
      for (const store of rows) {
        if (!filter(store.storeIdNum)) continue;
        const cell = store.days[dayIdx];
        if (!cell) continue;
        sum += cell.sales;
      }
      const existing = row.days[dayIdx];
      if (existing) {
        row.days[dayIdx] = {
          ...existing,
          sales: Math.round(sum * 100) / 100,
        };
      }
    }

    let wtdSum = 0;
    for (const store of rows) {
      if (!filter(store.storeIdNum)) continue;
      wtdSum += store.wtd.sales;
    }
    row.wtd = {
      ...row.wtd,
      sales: Math.round(wtdSum * 100) / 100,
    };
  }
}

function recomputeCompSummarySalesOnly(
  rows: StoreFlashRow[],
  target: SummaryFlashRow[],
  asOf: string,
  days: string[],
  corporateStoreId: number,
  compByStoreId: Map<number, boolean>,
): void {
  const filters: Array<(sid: number) => boolean> = [
    (sid) => sid === corporateStoreId,
    (sid) => sid !== corporateStoreId && (compByStoreId.get(sid) ?? true),
    (sid) => sid === corporateStoreId || (compByStoreId.get(sid) ?? true),
  ];

  for (let i = 0; i < target.length && i < filters.length; i += 1) {
    const filter = filters[i];
    const row = target[i];
    for (let dayIdx = 0; dayIdx < days.length; dayIdx += 1) {
      const dayYmd = days[dayIdx];
      if (dayYmd > asOf) continue;
      let sum = 0;
      for (const store of rows) {
        if (!filter(store.storeIdNum)) continue;
        const cell = store.days[dayIdx];
        if (!cell) continue;
        sum += cell.sales;
      }
      const existing = row.days[dayIdx];
      if (existing) {
        row.days[dayIdx] = {
          ...existing,
          sales: Math.round(sum * 100) / 100,
        };
      }
    }

    let wtdSum = 0;
    for (const store of rows) {
      if (!filter(store.storeIdNum)) continue;
      wtdSum += store.wtd.sales;
    }
    row.wtd = {
      ...row.wtd,
      sales: Math.round(wtdSum * 100) / 100,
    };
  }
}

export async function buildRustyPlumHybridDailyFlashData(
  asOf: string,
  rawStoreIds?: unknown,
): Promise<DailyFlashReportData> {
  const storeIds = parseStoreIds(rawStoreIds);
  const base = await buildDailyFlashData(asOf, storeIds);
  const weekDays = weekDaysYmd(asOf);
  const requestDays = weekDays.filter((d) => d <= asOf);

  const plumByDate = new Map<string, Map<number, number>>();
  let overlayCandidates = 0;

  // Fetch all needed days in one DB query from plum_daily_store_sales
  const plumRows = await getPlumDailySalesForDates(
    RUSTY_TACO_BRAND_KEY,
    requestDays[0],
    requestDays[requestDays.length - 1],
    storeIds,
  );

  for (const row of plumRows) {
    if (row.no_data) continue;
    const sid = normalizeStoreIdNum(row.store_key);
    const net = parseNetSales(row.net_sales);
    if (sid == null || net == null) continue;
    let byStore = plumByDate.get(row.business_date);
    if (!byStore) {
      byStore = new Map<number, number>();
      plumByDate.set(row.business_date, byStore);
    }
    byStore.set(sid, net);
    overlayCandidates += 1;
  }

  if (overlayCandidates === 0) {
    throw new Error(
      "plum_daily_store_sales has no valid net sales for current week; cannot build hybrid PDF",
    );
  }

  for (const store of base.stores) {
    for (let i = 0; i < weekDays.length; i += 1) {
      const day = weekDays[i];
      if (day > asOf) continue;
      const sales = plumByDate.get(day)?.get(store.storeIdNum);
      if (sales == null) continue;
      const existing = store.days[i];
      if (existing) {
        store.days[i] = { ...existing, sales };
      }
    }

    let wtd = 0;
    for (let i = 0; i < weekDays.length; i += 1) {
      const day = weekDays[i];
      if (day > asOf) break;
      const cell = store.days[i];
      if (!cell) continue;
      wtd += cell.sales;
    }
    store.wtd = { ...store.wtd, sales: Math.round(wtd * 100) / 100 };
  }

  const compByStoreId = await buildCompByStoreId();
  recomputeSummarySalesOnly(
    base.stores,
    base.summary,
    asOf,
    weekDays,
    base.corporateStoreId,
  );
  recomputeCompSummarySalesOnly(
    base.stores,
    base.compSummary,
    asOf,
    weekDays,
    base.corporateStoreId,
    compByStoreId,
  );

  return base;
}
