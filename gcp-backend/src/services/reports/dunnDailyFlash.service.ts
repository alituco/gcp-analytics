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
const BRAND_HEALTH_STORE_IDS = new Set([219, 7, 20, 22, 23, 41, 238]);

// Preserve the row order used by the operating workbook for the WTD summary.
const WTD_REFERENCE_STORE_ORDER = [
  6, 236, 252, 217, 7, 20, 22, 23, 29, 31, 33, 41, 42, 47, 51, 52, 94, 97, 109,
  110, 120, 144, 150, 152, 159, 160, 171, 186, 190, 219, 220, 221, 227, 235,
  237, 238, 239, 199, 247, 249, 253, 250,
];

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

export type DunnWtdComparison = {
  current: number;
  prior: number;
  change: number;
  changePct: number | null;
};

export type DunnWtdRowMetrics = {
  revenue: DunnWtdComparison;
  traffic: DunnWtdComparison;
  checkAverage: DunnWtdComparison;
};

export type DunnWtdSummaryRow = {
  kind: "group" | "store" | "total";
  label: string;
  comp: boolean | null;
  metrics: DunnWtdRowMetrics | null;
};

export type DunnWtdSummaryData = {
  asOf: string;
  currentPeriodLabel: string;
  priorPeriodLabel: string;
  rows: DunnWtdSummaryRow[];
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

function reportingWeek(ymd: string): { year: number; week: number } {
  const monday = new Date(`${ymd}T00:00:00Z`);
  let year = monday.getUTCFullYear();
  const firstMonday = (reportingYear: number): Date => {
    const januaryFirst = new Date(Date.UTC(reportingYear, 0, 1));
    const daysUntilMonday = (8 - januaryFirst.getUTCDay()) % 7;
    januaryFirst.setUTCDate(januaryFirst.getUTCDate() + daysUntilMonday);
    return januaryFirst;
  };
  let start = firstMonday(year);
  if (monday < start) {
    year -= 1;
    start = firstMonday(year);
  }
  return {
    year,
    week: Math.floor((monday.getTime() - start.getTime()) / 604_800_000) + 1,
  };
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

function orderedWtdStores(
  stores: DunnDailyReportStore[],
): DunnDailyReportStore[] {
  const referenceRank = new Map(
    WTD_REFERENCE_STORE_ORDER.map((storeId, index) => [storeId, index]),
  );
  const fallbackRank = new Map(
    stores.map((store, index) => [store.storeIdNum, index]),
  );
  return [...stores].sort((a, b) => {
    const aRank = referenceRank.get(a.storeIdNum);
    const bRank = referenceRank.get(b.storeIdNum);
    if (aRank != null || bRank != null) {
      if (aRank == null) return 1;
      if (bRank == null) return -1;
      return aRank - bRank;
    }
    return (
      (fallbackRank.get(a.storeIdNum) ?? Number.MAX_SAFE_INTEGER) -
      (fallbackRank.get(b.storeIdNum) ?? Number.MAX_SAFE_INTEGER)
    );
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
    ...(metric === "net_sales"
      ? [
          {
            label: `Brand Health (${BRAND_HEALTH_STORE_IDS.size} Stores)`,
            ...aggregate((store) =>
              BRAND_HEALTH_STORE_IDS.has(store.storeIdNum),
            ),
          },
        ]
      : []),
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

function comparison(current: number, prior: number): DunnWtdComparison {
  return {
    current,
    prior,
    change: current - prior,
    changePct: percentChange(current, prior),
  };
}

function buildComparisonSummary(
  context: ReportContext,
  period: {
    currentStart: string;
    currentEnd: string;
    priorStart: string;
    priorEnd: string;
    currentLabel: string;
    priorLabel: string;
  },
): DunnWtdSummaryData {
  const {
    currentStart,
    currentEnd,
    priorStart,
    priorEnd,
    currentLabel,
    priorLabel,
  } = period;

  const metricsFor = (
    selectedStores: DunnDailyReportStore[],
  ): DunnWtdRowMetrics => {
    let currentRevenue = 0;
    let priorRevenue = 0;
    let currentTraffic = 0;
    let priorTraffic = 0;

    for (const store of selectedStores) {
      currentRevenue += sumRange(
        context.sales,
        store.storeIdNum,
        currentStart,
        currentEnd,
      );
      priorRevenue += sumRange(
        context.sales,
        store.storeIdNum,
        priorStart,
        priorEnd,
      );
      currentTraffic += sumRange(
        context.traffic,
        store.storeIdNum,
        currentStart,
        currentEnd,
      );
      priorTraffic += sumRange(
        context.traffic,
        store.storeIdNum,
        priorStart,
        priorEnd,
      );
    }

    const revenue = comparison(round2(currentRevenue), round2(priorRevenue));
    const traffic = comparison(currentTraffic, priorTraffic);
    const currentCheckAverage =
      currentTraffic === 0 ? 0 : currentRevenue / currentTraffic;
    const priorCheckAverage =
      priorTraffic === 0 ? 0 : priorRevenue / priorTraffic;

    return {
      revenue,
      traffic,
      checkAverage: comparison(currentCheckAverage, priorCheckAverage),
    };
  };

  const stores = orderedWtdStores(context.stores);
  const corporateStores = stores.filter(
    (store) => store.reportGroup === "corporate",
  );
  const otherStores = stores.filter(
    (store) => store.reportGroup !== "corporate",
  );
  const storeRow = (store: DunnDailyReportStore): DunnWtdSummaryRow => ({
    kind: "store",
    label: `${String(store.storeIdNum).padStart(3, "0")} ${store.displayName}`,
    comp: store.comp,
    metrics: metricsFor([store]),
  });
  return {
    asOf: context.asOf,
    currentPeriodLabel: currentLabel,
    priorPeriodLabel: priorLabel,
    rows: [
      {
        kind: "group",
        label: "Corporate",
        comp: null,
        metrics: metricsFor(corporateStores),
      },
      ...corporateStores.map(storeRow),
      {
        kind: "group",
        label: "All Other Stores",
        comp: null,
        metrics: null,
      },
      ...otherStores.map(storeRow),
      {
        kind: "total",
        label: "Comp Total",
        comp: true,
        metrics: metricsFor(stores.filter((store) => store.comp)),
      },
      {
        kind: "total",
        label: "Total Sales",
        comp: null,
        metrics: metricsFor(stores),
      },
    ],
  };
}

function buildWtdSummary(context: ReportContext): DunnWtdSummaryData {
  const currentStart = context.monday;
  const priorStart = shiftWeeks(currentStart, -52);
  const currentWeek = reportingWeek(currentStart);
  const priorWeek = reportingWeek(priorStart);
  return buildComparisonSummary(context, {
    currentStart,
    currentEnd: context.asOf,
    priorStart,
    priorEnd: shiftWeeks(context.asOf, -52),
    currentLabel: `${currentWeek.year} - ${currentWeek.week}`,
    priorLabel: `${priorWeek.year} - ${priorWeek.week}`,
  });
}

function buildDailyComparisonSummary(
  context: ReportContext,
): DunnWtdSummaryData {
  const priorDate = shiftWeeks(context.asOf, -52);
  return buildComparisonSummary(context, {
    currentStart: context.asOf,
    currentEnd: context.asOf,
    priorStart: priorDate,
    priorEnd: priorDate,
    currentLabel: formatDate(context.asOf),
    priorLabel: formatDate(priorDate),
  });
}

export const dunnDailyFlashTestUtils = {
  buildReport,
  buildWtdSummary,
  buildDailyComparisonSummary,
};

export async function buildDunnDailyReportPair(
  asOf: string,
  storeIds: unknown,
): Promise<{
  sales: DailyFlashReportData;
  traffic: DailyFlashReportData;
  dailyComparison: DunnWtdSummaryData;
  wtd: DunnWtdSummaryData;
  readiness: DunnDailyReportReadiness;
}> {
  const context = await loadContext(asOf, storeIds);
  return {
    sales: buildReport(context, "net_sales"),
    traffic: buildReport(context, "traffic"),
    dailyComparison: buildDailyComparisonSummary(context),
    wtd: buildWtdSummary(context),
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

export async function buildDunnWtdSummaryReport(
  asOf: string,
  storeIds: unknown,
): Promise<DunnWtdSummaryData> {
  return buildWtdSummary(await loadContext(asOf, storeIds));
}

export async function buildDunnDailyComparisonReport(
  asOf: string,
  storeIds: unknown,
): Promise<DunnWtdSummaryData> {
  return buildDailyComparisonSummary(await loadContext(asOf, storeIds));
}
