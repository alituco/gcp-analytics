import type { DataSourceKey } from "../types";

// Sample data for each data source
export interface DailySalesData {
  date: string;
  sales: number;
  traffic: number;
  avgTicket: number;
}

export interface WeeklySalesData {
  week: string;
  weekLabel: string;
  weeklySales: number;
  weeklyTraffic: number;
  salesChangePercent: number;
  trafficChangePercent: number;
  industryGrowthPercent: number;
}

export interface StoreMetricsData {
  storeCount: number;
  corporateStores: number;
  franchiseStores: number;
  avgSalesPerStore: number;
}

export interface ChannelBreakdownData {
  channel: string;
  sales: number;
  percentage: number;
}

export interface TimeHorizonData {
  horizon: string;
  sales: number;
  varianceToLY: number;
}

// Generate sample daily sales data
function generateDailySales(): DailySalesData[] {
  const data: DailySalesData[] = [];
  const today = new Date();

  for (let i = 29; i >= 0; i--) {
    const date = new Date(today);
    date.setDate(date.getDate() - i);
    const dayOfWeek = date.getDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

    const baseSales = 45000 + Math.random() * 15000;
    const sales = isWeekend ? baseSales * 1.3 : baseSales;
    const traffic = Math.floor(sales / (35 + Math.random() * 10));

    data.push({
      date: date.toISOString().split("T")[0],
      sales: Math.round(sales),
      traffic,
      avgTicket: Math.round((sales / traffic) * 100) / 100,
    });
  }

  return data;
}

// Generate sample weekly sales data
function generateWeeklySales(): WeeklySalesData[] {
  const data: WeeklySalesData[] = [];

  for (let i = 11; i >= 0; i--) {
    const weekNum = 52 - i;
    const baseSales = 320000 + Math.random() * 80000;
    const baseTraffic = Math.floor(baseSales / 40);

    data.push({
      week: `2024-W${weekNum}`,
      weekLabel: `Week ${weekNum}`,
      weeklySales: Math.round(baseSales),
      weeklyTraffic: baseTraffic,
      salesChangePercent: Math.round((Math.random() * 10 - 3) * 10) / 10,
      trafficChangePercent: Math.round((Math.random() * 8 - 2) * 10) / 10,
      industryGrowthPercent: Math.round((Math.random() * 4 + 1) * 10) / 10,
    });
  }

  return data;
}

// Sample store metrics
const storeMetrics: StoreMetricsData = {
  storeCount: 50,
  corporateStores: 25,
  franchiseStores: 25,
  avgSalesPerStore: 385000,
};

// Sample channel breakdown
const channelBreakdown: ChannelBreakdownData[] = [
  { channel: "Dine-In", sales: 5200000, percentage: 52 },
  { channel: "To-Go", sales: 3200000, percentage: 32 },
  { channel: "Catering", sales: 1600000, percentage: 16 },
];

// Sample time horizon data
const timeHorizons: TimeHorizonData[] = [
  { horizon: "PTD", sales: 1250000, varianceToLY: 5.2 },
  { horizon: "QTD", sales: 8500000, varianceToLY: 3.8 },
  { horizon: "YTD", sales: 42000000, varianceToLY: 4.5 },
];

// Cached data
let cachedDailySales: DailySalesData[] | null = null;
let cachedWeeklySales: WeeklySalesData[] | null = null;

export function getSampleData(source: DataSourceKey): unknown {
  switch (source) {
    case "dailySales":
      if (!cachedDailySales) cachedDailySales = generateDailySales();
      return cachedDailySales;
    case "weeklySales":
      if (!cachedWeeklySales) cachedWeeklySales = generateWeeklySales();
      return cachedWeeklySales;
    case "storeMetrics":
      return storeMetrics;
    case "channelBreakdown":
      return channelBreakdown;
    case "timeHorizons":
      return timeHorizons;
    default:
      return [];
  }
}

// Get aggregated value for a field
export function getAggregatedValue(
  source: DataSourceKey,
  field: string,
  aggregation: "sum" | "avg" | "max" | "min" | "last" = "last",
): number {
  const data = getSampleData(source);

  if (Array.isArray(data)) {
    const values = data
      .map((d: Record<string, unknown>) => d[field] as number)
      .filter((v) => typeof v === "number");
    if (values.length === 0) return 0;

    switch (aggregation) {
      case "sum":
        return values.reduce((a, b) => a + b, 0);
      case "avg":
        return values.reduce((a, b) => a + b, 0) / values.length;
      case "max":
        return Math.max(...values);
      case "min":
        return Math.min(...values);
      case "last":
      default:
        return values[values.length - 1];
    }
  }

  // Single object data source
  const obj = data as Record<string, unknown>;
  return (obj[field] as number) ?? 0;
}

// Get time series data for charts
export function getTimeSeriesData(
  source: DataSourceKey,
  fields: string[],
): { categories: string[]; series: { name: string; data: number[] }[] } {
  const data = getSampleData(source);

  if (!Array.isArray(data)) {
    return { categories: [], series: [] };
  }

  const categories = data.map((d: Record<string, unknown>) => {
    if (source === "dailySales") return (d.date as string).slice(5);
    if (source === "weeklySales") return d.weekLabel as string;
    return String(d[Object.keys(d)[0]]);
  });

  const series = fields.map((field) => ({
    name: field,
    data: data.map((d: Record<string, unknown>) => d[field] as number),
  }));

  return { categories, series };
}

// Get pie/donut chart data
export function getPieChartData(
  source: DataSourceKey,
  labelField: string,
  valueField: string,
): { labels: string[]; series: number[] } {
  const data = getSampleData(source);

  if (!Array.isArray(data)) {
    return { labels: [], series: [] };
  }

  return {
    labels: data.map((d: Record<string, unknown>) => String(d[labelField])),
    series: data.map((d: Record<string, unknown>) => d[valueField] as number),
  };
}
