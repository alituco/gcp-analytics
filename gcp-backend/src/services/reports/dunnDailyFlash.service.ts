import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import {
  getDunnDailyReportMetricRows,
  listDunnDailyReportStores,
  type DunnDailyReportStore,
  type DunnReportGroup,
} from "../../repositories/dunnDailyReport.repo";
import type {
  DailyFlashReportData,
  DaySales,
  StoreFlashRow,
  SummaryFlashRow,
} from "../../models/report.types";
import { DUNN_BRAND_KEY } from "../dunn/dunnDailyReportSettings.service";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const GROUP_ORDER: DunnReportGroup[] = ["corporate", "zone_1", "zone_2"];
const GROUP_LABELS: Record<DunnReportGroup, string> = {
  corporate: "Corporate",
  zone_1: "Zone 1",
  zone_2: "Zone 2",
};

type DunnReportMetric = "net_sales" | "traffic";
type ValueByStoreDate = Map<number, Map<string, number>>;

export type DunnDailyReportMissingStoreDay = {
  storeIdNum: number;
  displayName: string;
  businessDate: string;
};

export type DunnDailyReportReadiness = {
  asOf: string;
  ready: boolean;
  expectedStoreCount: number;
  expectedStoreDays: number;
  presentStoreDays: number;
  missingStoreDays: DunnDailyReportMissingStoreDay[];
  unassignedStoreIds: number[];
};

export class DunnDailyReportCoverageError extends Error {
  readiness: DunnDailyReportReadiness;

  constructor(readiness: DunnDailyReportReadiness) {
    const missingText = readiness.missingStoreDays
      .slice(0, 8)
      .map(
        (row) => `#${row.storeIdNum} ${row.displayName} (${row.businessDate})`,
      )
      .join(", ");
    const groupText = readiness.unassignedStoreIds
      .slice(0, 8)
      .map((storeId) => `#${storeId}`)
      .join(", ");
    const detail = [
      missingText ? `missing data: ${missingText}` : "",
      groupText ? `missing report group: ${groupText}` : "",
    ]
      .filter(Boolean)
      .join("; ");
    super(`Dunn report is not ready${detail ? `; ${detail}` : ""}`);
    this.name = "DunnDailyReportCoverageError";
    this.readiness = readiness;
  }
}

function assertYmd(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("invalid asOf format (use YYYY-MM-DD)");
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error("invalid asOf date");
  }
}

function toYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return toYmd(date);
}

function shiftWeeks(ymd: string, weeks: number): string {
  return addDays(ymd, weeks * 7);
}

function weekMonday(ymd: string): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  const day = date.getUTCDay();
  return addDays(ymd, day === 0 ? -6 : 1 - day);
}

function weekDays(ymd: string): string[] {
  const monday = weekMonday(ymd);
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

function currentWeekDays(asOf: string): string[] {
  return weekDays(asOf).filter((day) => day <= asOf);
}

function formatDate(ymd: string): string {
  const [year, month, day] = ymd.split("-");
  return `${Number(month)}/${Number(day)}/${year}`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function percentChange(current: number, prior: number): number | null {
  if (prior === 0) return null;
  return Math.round(((current - prior) / Math.abs(prior)) * 1_000_000) / 10_000;
}

function normalizedStoreIds(raw: unknown): number[] {
  const values = Array.isArray(raw) ? raw : [];
  const storeIds = new Set<number>();
  for (const value of values) {
    const parsed = Number.parseInt(String(value), 10);
    if (Number.isFinite(parsed) && parsed > 0) storeIds.add(parsed);
  }
  return [...storeIds].sort((a, b) => a - b);
}

function groupRank(group: DunnReportGroup | null): number {
  const index = group == null ? -1 : GROUP_ORDER.indexOf(group);
  return index < 0 ? GROUP_ORDER.length : index;
}

function orderedStores(stores: DunnDailyReportStore[]): DunnDailyReportStore[] {
  return [...stores].sort((a, b) => {
    const groupDifference = groupRank(a.reportGroup) - groupRank(b.reportGroup);
    if (groupDifference !== 0) return groupDifference;
    const orderDifference =
      (a.displayOrder ?? Number.MAX_SAFE_INTEGER) -
      (b.displayOrder ?? Number.MAX_SAFE_INTEGER);
    if (orderDifference !== 0) return orderDifference;
    return a.storeIdNum - b.storeIdNum;
  });
}

function buildValueMap(
  rows: Awaited<ReturnType<typeof getDunnDailyReportMetricRows>>,
  metric: DunnReportMetric,
): ValueByStoreDate {
  const values: ValueByStoreDate = new Map();
  for (const row of rows) {
    let byDate = values.get(row.storeIdNum);
    if (!byDate) {
      byDate = new Map<string, number>();
      values.set(row.storeIdNum, byDate);
    }
    byDate.set(
      row.businessDate,
      metric === "traffic" ? row.transactions : round2(row.netSales),
    );
  }
  return values;
}

function valueFor(
  values: ValueByStoreDate,
  storeIdNum: number,
  date: string,
): number {
  return values.get(storeIdNum)?.get(date) ?? 0;
}

function sumRange(
  values: ValueByStoreDate,
  storeIdNum: number,
  startDate: string,
  endDate: string,
): number {
  let total = 0;
  for (const [date, value] of values.get(storeIdNum)?.entries() ?? []) {
    if (date >= startDate && date <= endDate) total += value;
  }
  return round2(total);
}

async function resolveStores(
  rawStoreIds: unknown,
): Promise<DunnDailyReportStore[]> {
  const requested = normalizedStoreIds(rawStoreIds);
  if (requested.length === 0) {
    throw new Error("select at least one Dunn report store");
  }
  const requestedSet = new Set(requested);
  const stores = (await listDunnDailyReportStores()).filter((store) =>
    requestedSet.has(store.storeIdNum),
  );
  const found = new Set(stores.map((store) => store.storeIdNum));
  const missing = requested.filter((storeId) => !found.has(storeId));
  if (missing.length > 0) {
    throw new Error(`unknown or inactive Dunn stores: ${missing.join(", ")}`);
  }
  return orderedStores(stores);
}

export async function getDunnDailyReportReadiness(
  asOf: string,
  rawStoreIds: unknown,
): Promise<DunnDailyReportReadiness> {
  assertYmd(asOf);
  const stores = await resolveStores(rawStoreIds);
  const dates = currentWeekDays(asOf);
  const rows = await getDunnDailyReportMetricRows({
    startDate: dates[0] ?? asOf,
    endDate: asOf,
    storeIds: stores.map((store) => store.storeIdNum),
  });
  const present = new Set(
    rows.map((row) => `${row.storeIdNum}:${row.businessDate}`),
  );
  const missingStoreDays: DunnDailyReportMissingStoreDay[] = [];
  for (const store of stores) {
    for (const businessDate of dates) {
      if (present.has(`${store.storeIdNum}:${businessDate}`)) continue;
      missingStoreDays.push({
        storeIdNum: store.storeIdNum,
        displayName: store.displayName,
        businessDate,
      });
    }
  }
  const unassignedStoreIds = stores
    .filter((store) => store.reportGroup == null || store.displayOrder == null)
    .map((store) => store.storeIdNum);
  const expectedStoreDays = stores.length * dates.length;
  return {
    asOf,
    ready: missingStoreDays.length === 0 && unassignedStoreIds.length === 0,
    expectedStoreCount: stores.length,
    expectedStoreDays,
    presentStoreDays: expectedStoreDays - missingStoreDays.length,
    missingStoreDays,
    unassignedStoreIds,
  };
}

type ReportContext = {
  asOf: string;
  monday: string;
  dates: string[];
  stores: DunnDailyReportStore[];
  systemStores: DunnDailyReportStore[];
  sales: ValueByStoreDate;
  traffic: ValueByStoreDate;
  fiscal: Awaited<ReturnType<typeof getDailyFlashFiscalBounds>>;
};

async function loadContext(
  asOf: string,
  rawStoreIds: unknown,
): Promise<ReportContext> {
  assertYmd(asOf);
  const stores = await resolveStores(rawStoreIds);
  const readiness = await getDunnDailyReportReadiness(
    asOf,
    stores.map((store) => store.storeIdNum),
  );
  if (!readiness.ready) throw new DunnDailyReportCoverageError(readiness);

  const [fiscal, systemStores] = await Promise.all([
    getDailyFlashFiscalBounds(DUNN_BRAND_KEY, asOf),
    listDunnDailyReportStores(true),
  ]);
  const monday = weekMonday(asOf);
  const lyMonday = shiftWeeks(monday, -52);
  const fetchStart = [
    fiscal.ytd.startDate,
    fiscal.lyYtd.startDate,
    monday,
    lyMonday,
  ].sort()[0];
  const rows = await getDunnDailyReportMetricRows({
    startDate: fetchStart,
    endDate: asOf,
    storeIds: systemStores.map((store) => store.storeIdNum),
  });

  return {
    asOf,
    monday,
    dates: weekDays(asOf),
    stores,
    systemStores,
    sales: buildValueMap(rows, "net_sales"),
    traffic: buildValueMap(rows, "traffic"),
    fiscal,
  };
}

function buildReport(
  context: ReportContext,
  metric: DunnReportMetric,
): DailyFlashReportData {
  const { asOf, dates, fiscal, stores } = context;
  const values = metric === "traffic" ? context.traffic : context.sales;

  const dayCell = (storeId: number, date: string): DaySales | null => {
    if (date > asOf) return null;
    const current = valueFor(values, storeId, date);
    const prior = valueFor(values, storeId, shiftWeeks(date, -52));
    return { sales: round2(current), vsLY: percentChange(current, prior) };
  };

  const aggregate = (
    predicate: (store: DunnDailyReportStore) => boolean,
    currentPopulation: DunnDailyReportStore[] = stores,
    priorPopulation: DunnDailyReportStore[] = currentPopulation,
  ): Omit<SummaryFlashRow, "label"> => {
    const selectedCurrent = currentPopulation.filter(predicate);
    const selectedPrior = priorPopulation.filter(predicate);
    const days = dates.map((date) => {
      if (date > asOf) return null;
      let current = 0;
      let prior = 0;
      for (const store of selectedCurrent) {
        current += valueFor(values, store.storeIdNum, date);
      }
      for (const store of selectedPrior) {
        prior += valueFor(values, store.storeIdNum, shiftWeeks(date, -52));
      }
      return {
        sales: round2(current),
        vsLY: percentChange(current, prior),
      };
    });

    const period = (
      currentStart: string,
      currentEnd: string,
      priorStart: string,
      priorEnd: string,
    ): DaySales => {
      let current = 0;
      let prior = 0;
      for (const store of selectedCurrent) {
        current += sumRange(values, store.storeIdNum, currentStart, currentEnd);
      }
      for (const store of selectedPrior) {
        prior += sumRange(values, store.storeIdNum, priorStart, priorEnd);
      }
      return {
        sales: round2(current),
        vsLY: percentChange(current, prior),
      };
    };

    let wtdCurrent = 0;
    let wtdPrior = 0;
    for (const date of dates) {
      if (date > asOf) break;
      for (const store of selectedCurrent) {
        wtdCurrent += valueFor(values, store.storeIdNum, date);
      }
      for (const store of selectedPrior) {
        wtdPrior += valueFor(values, store.storeIdNum, shiftWeeks(date, -52));
      }
    }

    return {
      days,
      wtd: {
        sales: round2(wtdCurrent),
        vsLY: percentChange(wtdCurrent, wtdPrior),
      },
      ptd: period(
        fiscal.ptd.startDate,
        asOf,
        fiscal.lyPtd.startDate,
        fiscal.lyPtd.endDate,
      ),
      qtd: period(
        fiscal.qtd.startDate,
        asOf,
        fiscal.lyQtd.startDate,
        fiscal.lyQtd.endDate,
      ),
      ytd: period(
        fiscal.ytd.startDate,
        asOf,
        fiscal.lyYtd.startDate,
        fiscal.lyYtd.endDate,
      ),
    };
  };

  const storeRows: StoreFlashRow[] = stores.map((store) => {
    const group = store.reportGroup as DunnReportGroup;
    const period = (
      currentStart: string,
      priorStart: string,
      priorEnd: string,
    ): DaySales => {
      const current = sumRange(values, store.storeIdNum, currentStart, asOf);
      const prior = sumRange(values, store.storeIdNum, priorStart, priorEnd);
      return { sales: current, vsLY: percentChange(current, prior) };
    };
    let wtdCurrent = 0;
    let wtdPrior = 0;
    for (const date of dates) {
      if (date > asOf) break;
      wtdCurrent += valueFor(values, store.storeIdNum, date);
      wtdPrior += valueFor(values, store.storeIdNum, shiftWeeks(date, -52));
    }
    return {
      storeId: `#${String(store.storeIdNum).padStart(3, "0")}`,
      storeIdNum: store.storeIdNum,
      comp: store.comp,
      storeName: store.displayName,
      franchiseeName: GROUP_LABELS[group],
      storeDisplayLabel: `#${store.storeIdNum} | ${store.displayName}`,
      label: GROUP_LABELS[group],
      days: dates.map((date) => dayCell(store.storeIdNum, date)),
      wtd: {
        sales: round2(wtdCurrent),
        vsLY: percentChange(wtdCurrent, wtdPrior),
      },
      ptd: period(
        fiscal.ptd.startDate,
        fiscal.lyPtd.startDate,
        fiscal.lyPtd.endDate,
      ),
      qtd: period(
        fiscal.qtd.startDate,
        fiscal.lyQtd.startDate,
        fiscal.lyQtd.endDate,
      ),
      ytd: period(
        fiscal.ytd.startDate,
        fiscal.lyYtd.startDate,
        fiscal.lyYtd.endDate,
      ),
    };
  });

  const compSummaryRows: SummaryFlashRow[] = [
    ...GROUP_ORDER.map((group) => ({
      label: group === "corporate" ? "Company" : GROUP_LABELS[group],
      ...aggregate(
        (store) => store.reportGroup === group && store.comp === true,
      ),
    })),
  ];
  const metricLabel = metric === "traffic" ? "Traffic" : "Sales";
  const compTotal = aggregate((store) => store.comp === true);
  // System totals retain sales from stores that operated during either period,
  // even when those stores are no longer shown in the current detail rows.
  const systemTotal = aggregate(
    () => true,
    context.systemStores,
    context.systemStores,
  );

  return {
    weekLabel: `Week of ${formatDate(context.monday)}`,
    asOf,
    dayHeaders: dates.map(
      (date, index) =>
        `${DAY_NAMES[index]} ${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
    ),
    dayDates: dates.map(formatDate),
    summary: [
      {
        label: `System ${metricLabel}`,
        ...systemTotal,
      },
      {
        label: `Comp ${metricLabel}`,
        ...compTotal,
      },
    ],
    compSummary: compSummaryRows,
    stores: storeRows,
    corporateStoreId: 6,
  };
}

export const dunnDailyFlashTestUtils = {
  buildReport,
};

export async function buildDunnDailyReportPair(
  asOf: string,
  storeIds: unknown,
): Promise<{
  sales: DailyFlashReportData;
  traffic: DailyFlashReportData;
  readiness: DunnDailyReportReadiness;
}> {
  const context = await loadContext(asOf, storeIds);
  return {
    sales: buildReport(context, "net_sales"),
    traffic: buildReport(context, "traffic"),
    readiness: await getDunnDailyReportReadiness(
      asOf,
      context.stores.map((store) => store.storeIdNum),
    ),
  };
}

export async function buildDunnDailySalesReport(
  asOf: string,
  storeIds: unknown,
): Promise<DailyFlashReportData> {
  return buildReport(await loadContext(asOf, storeIds), "net_sales");
}

export async function buildDunnDailyTrafficReport(
  asOf: string,
  storeIds: unknown,
): Promise<DailyFlashReportData> {
  return buildReport(await loadContext(asOf, storeIds), "traffic");
}
