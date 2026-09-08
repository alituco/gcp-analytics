import {
  getLaborReportDailySalesForDates,
  getPlumDailyLaborForDates,
  type DbLaborReportDailySalesRow,
  type DbPlumDailyLaborRow,
} from "../../repositories/plumIngestion.repo";
import { getMetricCoverage } from "../dataQuality/metricEligibility.service";

export type PlumLaborReportBrandKey = "rusty_taco" | "dunn_brothers";

const DOW_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, "").trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function calculateSalesPerLaborHour(
  netSales: number | null,
  laborHours: number | null,
): number | null {
  if (netSales === null || laborHours === null || laborHours <= 0) return null;
  return netSales / laborHours;
}

function dayOfWeekFromYmd(ymd: string): number {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return 0;
  return d.getUTCDay();
}

function shiftYmdDays(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function numericStoreKey(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export async function buildPlumDailyLaborReport(input: {
  brandKey: PlumLaborReportBrandKey;
  businessDate: string;
  storeIds: number[];
}) {
  const [rows, salesRows, coverageReport] = await Promise.all([
    getPlumDailyLaborForDates(
      input.brandKey,
      input.businessDate,
      input.businessDate,
      input.storeIds,
    ),
    getLaborReportDailySalesForDates(
      input.brandKey,
      input.businessDate,
      input.businessDate,
      input.storeIds,
    ),
    getMetricCoverage({
      brandKey: input.brandKey,
      startDate: input.businessDate,
      endDate: input.businessDate,
      asOfDate: input.businessDate,
      storeIdNums: input.storeIds,
    }),
  ]);

  const salesByStoreId = new Map(salesRows.map((row) => [row.store_id, row]));
  const laborByStoreId = new Map(rows.map((row) => [row.store_id, row]));

  let weightedLaborCost = 0;
  let weightedNetSales = 0;
  const stores = coverageReport.stores.map((coverageStore) => {
    const row = laborByStoreId.get(coverageStore.storeId);
    const sales = salesByStoreId.get(coverageStore.storeId);
    const reliability = coverageStore.labor;
    const laborHours = row ? parseFiniteNumber(row.labor_hours) : null;
    const laborCost = row ? parseFiniteNumber(row.labor_cost) : null;
    const netSales =
      sales && !sales.no_data ? parseFiniteNumber(sales.net_sales) : null;
    const valuesEligible = reliability.displayEligible;
    const matchedLaborPct =
      valuesEligible && laborCost !== null && netSales !== null && netSales > 0
        ? (laborCost / netSales) * 100
        : null;

    if (
      reliability.officialEligible &&
      laborCost !== null &&
      netSales !== null &&
      netSales > 0
    ) {
      weightedLaborCost += laborCost;
      weightedNetSales += netSales;
    }

    return {
      ssPK: coverageStore.storeId,
      store_id: coverageStore.storeKey,
      store_name: coverageStore.storeName,
      org: "",
      busiDate: input.businessDate,
      status_code: reliability.qualityStatus,
      host_used: "neondb",
      action_used: "",
      url_used: "",
      labor_hours: valuesEligible ? laborHours : null,
      labor_cost: valuesEligible ? laborCost : null,
      labor_pct_net_sales: matchedLaborPct,
      sales_per_labor_hour: valuesEligible
        ? calculateSalesPerLaborHour(netSales, laborHours)
        : null,
      guest_per_labor_hour:
        valuesEligible && row
          ? parseFiniteNumber(row.guest_per_labor_hour)
          : null,
      orders_per_labor_hour:
        valuesEligible && row
          ? parseFiniteNumber(row.orders_per_labor_hour)
          : null,
      net_sales: valuesEligible ? netSales : null,
      labor_source_field: "plum_daily_store_labor",
      no_data: row?.no_data ?? true,
      source: row?.source,
      expected_source: reliability.expectedSource,
      laborReliability: reliability,
    };
  });

  const laborStatus = coverageReport.summary.labor.byQualityStatus;
  const laborAvailability = coverageReport.summary.labor.byAvailability;

  return {
    busiDate: input.businessDate,
    stores,
    qualitySummary: {
      expectedStores: coverageReport.summary.labor.expectedStores,
      validStores: laborStatus.complete,
      missingStores:
        laborStatus.missing +
        laborStatus.partial +
        laborStatus.insufficient +
        laborStatus.stale,
      suspectZeroStores: laborStatus.suspect_zero,
      unsupportedStores:
        laborAvailability.not_connected +
        laborAvailability.not_supported +
        laborAvailability.not_applicable,
      weightedLaborPctNetSales:
        weightedNetSales > 0
          ? (weightedLaborCost / weightedNetSales) * 100
          : null,
    },
    generatedAt: new Date().toISOString(),
    reportType: "plum_daily_store_labor" as const,
  };
}

type LaborTrendDailyPoint = {
  business_date: string;
  day_of_week: number;
  day_label: string;
  labor_pct_net_sales: number;
  orders_per_labor_hour: number | null;
};

function buildDailyTrendPoints(
  laborRows: DbPlumDailyLaborRow[],
  salesRows: DbLaborReportDailySalesRow[],
): LaborTrendDailyPoint[] {
  const salesByStoreDate = new Map(
    salesRows.map((row) => [`${row.store_id}:${row.business_date}`, row]),
  );

  return laborRows
    .map((row) => {
      const sales = salesByStoreDate.get(
        `${row.store_id}:${row.business_date}`,
      );
      if (!sales || sales.no_data) return null;
      const netSales = parseFiniteNumber(sales.net_sales);
      if (netSales === null || netSales <= 0 || row.no_data) return null;

      const laborHours = parseFiniteNumber(row.labor_hours);
      const laborCost = parseFiniteNumber(row.labor_cost);
      if (
        laborHours === null ||
        laborHours <= 0 ||
        laborCost === null ||
        laborCost <= 0
      ) {
        // A positive-sales day with missing/zero/inconsistent labor remains a
        // chart gap. Rendering it as 0% would reward incomplete data.
        return null;
      }

      const rawOrdersPerLaborHour = parseFiniteNumber(
        row.orders_per_labor_hour,
      );
      const ordersPerLaborHour =
        rawOrdersPerLaborHour !== null && rawOrdersPerLaborHour > 0
          ? rawOrdersPerLaborHour
          : null;
      const dayOfWeek = dayOfWeekFromYmd(row.business_date);
      return {
        business_date: row.business_date,
        day_of_week: dayOfWeek,
        day_label: DOW_LABELS[dayOfWeek] ?? "Sun",
        labor_pct_net_sales: (laborCost / netSales) * 100,
        orders_per_labor_hour: ordersPerLaborHour,
      };
    })
    .filter((row): row is LaborTrendDailyPoint => row !== null);
}

function aggregateByDayOfWeek(daily: LaborTrendDailyPoint[]) {
  type DowAgg = {
    sampleCount: number;
    laborSum: number;
    laborCount: number;
    orderSum: number;
    orderCount: number;
  };

  const aggByDow = new Map<number, DowAgg>();
  for (let dow = 0; dow <= 6; dow += 1) {
    aggByDow.set(dow, {
      sampleCount: 0,
      laborSum: 0,
      laborCount: 0,
      orderSum: 0,
      orderCount: 0,
    });
  }

  for (const point of daily) {
    const agg = aggByDow.get(point.day_of_week);
    if (!agg) continue;
    agg.sampleCount += 1;
    agg.laborSum += point.labor_pct_net_sales;
    agg.laborCount += 1;
    if (point.orders_per_labor_hour !== null) {
      agg.orderSum += point.orders_per_labor_hour;
      agg.orderCount += 1;
    }
  }

  return Array.from({ length: 7 }, (_, dow) => {
    const agg = aggByDow.get(dow)!;
    return {
      day_of_week: dow,
      day_label: DOW_LABELS[dow] ?? "Sun",
      sample_count: agg.sampleCount,
      avg_labor_pct_net_sales:
        agg.laborCount > 0 ? agg.laborSum / agg.laborCount : null,
      avg_orders_per_labor_hour:
        agg.orderCount > 0 ? agg.orderSum / agg.orderCount : null,
    };
  });
}

function buildStoreTrend(input: {
  storeId: number;
  asOf: string;
  startDate: string;
  windowDays: number;
  laborRows: DbPlumDailyLaborRow[];
  salesRows: DbLaborReportDailySalesRow[];
  generatedAt: string;
}) {
  const daily = buildDailyTrendPoints(input.laborRows, input.salesRows);
  const firstRow = input.laborRows[0];
  return {
    storeId: input.storeId,
    storeKey: firstRow?.store_key ?? String(input.storeId),
    storeName: firstRow?.store_name ?? `Store ${input.storeId}`,
    asOf: input.asOf,
    startDate: input.startDate,
    windowDays: input.windowDays,
    daily,
    weekly: daily.slice(-7),
    byDayOfWeek: aggregateByDayOfWeek(daily),
    generatedAt: input.generatedAt,
  };
}

async function loadTrendRows(input: {
  brandKey: PlumLaborReportBrandKey;
  asOf: string;
  windowDays: number;
  storeIds: number[];
}) {
  const startDate = shiftYmdDays(input.asOf, -(input.windowDays - 1));
  const [laborRows, salesRows] = await Promise.all([
    getPlumDailyLaborForDates(
      input.brandKey,
      startDate,
      input.asOf,
      input.storeIds,
    ),
    getLaborReportDailySalesForDates(
      input.brandKey,
      startDate,
      input.asOf,
      input.storeIds,
    ),
  ]);
  return { startDate, laborRows, salesRows };
}

export async function buildPlumLaborTrend(input: {
  brandKey: PlumLaborReportBrandKey;
  asOf: string;
  windowDays: number;
  storeId: number;
}) {
  const loaded = await loadTrendRows({
    brandKey: input.brandKey,
    asOf: input.asOf,
    windowDays: input.windowDays,
    storeIds: [input.storeId],
  });
  return buildStoreTrend({
    ...input,
    ...loaded,
    generatedAt: new Date().toISOString(),
  });
}

/** Load all requested stores with one labor query and one sales query. */
export async function buildPlumLaborTrendBatch(input: {
  brandKey: PlumLaborReportBrandKey;
  asOf: string;
  windowDays: number;
  storeIds: number[];
}) {
  const loaded = await loadTrendRows(input);
  const generatedAt = new Date().toISOString();
  const laborByStoreId = new Map<number, DbPlumDailyLaborRow[]>();
  const salesByStoreId = new Map<number, DbLaborReportDailySalesRow[]>();

  for (const row of loaded.laborRows) {
    const storeId = numericStoreKey(row.store_key);
    if (storeId === null) continue;
    const rows = laborByStoreId.get(storeId) ?? [];
    rows.push(row);
    laborByStoreId.set(storeId, rows);
  }
  for (const row of loaded.salesRows) {
    const storeId = numericStoreKey(row.store_key);
    if (storeId === null) continue;
    const rows = salesByStoreId.get(storeId) ?? [];
    rows.push(row);
    salesByStoreId.set(storeId, rows);
  }

  return {
    asOf: input.asOf,
    startDate: loaded.startDate,
    windowDays: input.windowDays,
    stores: input.storeIds.map((storeId) =>
      buildStoreTrend({
        storeId,
        asOf: input.asOf,
        startDate: loaded.startDate,
        windowDays: input.windowDays,
        laborRows: laborByStoreId.get(storeId) ?? [],
        salesRows: salesByStoreId.get(storeId) ?? [],
        generatedAt,
      }),
    ),
    generatedAt,
  };
}

export const plumLaborReportTestUtils = {
  buildDailyTrendPoints,
  calculateSalesPerLaborHour,
  shiftYmdDays,
};
