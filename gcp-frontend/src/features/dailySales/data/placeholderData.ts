// Placeholder data for Daily Sales Dashboard
// This will be replaced with real API data later

import type {
  KPIMetric,
  DailyDataPoint,
  TimeHorizonData,
  SegmentRow,
  StorePerformance,
} from "../types";

export const kpiMetrics: KPIMetric[] = [
  {
    label: "Total System Sales",
    value: 847250,
    previousValue: 812400,
    changePercent: 4.3,
    changePercentIndustry: 2.1,
    budgetPercent: 102.5,
    format: "currency",
  },
  {
    label: "Total Guest Traffic",
    value: 24680,
    previousValue: 25120,
    changePercent: -1.8,
    changePercentIndustry: -0.5,
    budgetPercent: 98.7,
    format: "number",
  },
  {
    label: "Average Check",
    value: 34.32,
    previousValue: 32.34,
    changePercent: 6.1,
    changePercentIndustry: 3.2,
    format: "currency",
  },
  {
    label: "Comp Sales %",
    value: 3.2,
    previousValue: 2.8,
    changePercent: 0.4,
    changePercentIndustry: 1.5,
    format: "percent",
  },
];

// Generate 30 days of data
const generateDailyData = (): DailyDataPoint[] => {
  const data: DailyDataPoint[] = [];
  const today = new Date();

  for (let i = 29; i >= 0; i--) {
    const date = new Date(today);
    date.setDate(date.getDate() - i);

    // Generate realistic fluctuating values
    const baseSales = 25000 + Math.random() * 15000;
    const dayOfWeek = date.getDay();
    // Weekends have higher sales
    const weekendMultiplier = dayOfWeek === 0 || dayOfWeek === 6 ? 1.3 : 1;

    data.push({
      date: date.toISOString().split("T")[0],
      sales: Math.round(baseSales * weekendMultiplier),
      traffic: Math.round((baseSales * weekendMultiplier) / 32),
    });
  }

  return data;
};

export const dailyTrendData: DailyDataPoint[] = generateDailyData();

export const timeHorizonData: TimeHorizonData[] = [
  { horizon: "PTD", sales: 423500, trafficCount: 12340, varianceToLY: 3.8, varianceToIndustry: 1.5 },
  { horizon: "QTD", sales: 2847250, trafficCount: 82450, varianceToLY: 2.1, varianceToIndustry: -0.3 },
  { horizon: "YTD", sales: 10234500, trafficCount: 298750, varianceToLY: 4.5, varianceToIndustry: 2.2 },
];

export const segmentData: SegmentRow[] = [
  {
    segment: "Corporate",
    sales: 423500,
    traffic: 12340,
    avgCheck: 34.32,
    compSales: 4.2,
  },
  {
    segment: "Franchise",
    sales: 423750,
    traffic: 12340,
    avgCheck: 34.35,
    compSales: 2.8,
  },
  {
    segment: "Comp Stores",
    sales: 782500,
    traffic: 22800,
    avgCheck: 34.32,
    compSales: 3.5,
  },
  {
    segment: "Non-Comp/New",
    sales: 64750,
    traffic: 1880,
    avgCheck: 34.44,
    compSales: null as unknown as number,
  },
];

export const topPerformers: StorePerformance[] = [
  {
    storeId: "15",
    storeName: "Store 15",
    location: "San Francisco, CA",
    compSalesPercent: 12.4,
    sales: 19907,
    customerServiceRating: 4.8,
    rankChange: 3,
  },
  {
    storeId: "28",
    storeName: "Store 28",
    location: "Albuquerque, NM",
    compSalesPercent: 11.9,
    sales: 19764,
    customerServiceRating: 4.6,
    rankChange: 5,
  },
  {
    storeId: "9",
    storeName: "Store 9",
    location: "Dallas, TX",
    compSalesPercent: 8.3,
    sales: 19316,
    customerServiceRating: 4.5,
    rankChange: -1,
  },
  {
    storeId: "42",
    storeName: "Store 42",
    location: "Minneapolis, MN",
    compSalesPercent: 7.6,
    sales: 19204,
    customerServiceRating: 4.9,
    rankChange: 2,
  },
  {
    storeId: "48",
    storeName: "Store 48",
    location: "Aurora, CO",
    compSalesPercent: 10.5,
    sales: 18742,
    customerServiceRating: 4.3,
    rankChange: 0,
  },
];

export const bottomPerformers: StorePerformance[] = [
  {
    storeId: "10",
    storeName: "Store 10",
    location: "Austin, TX",
    compSalesPercent: -3.9,
    sales: 5174,
    customerServiceRating: 3.2,
    rankChange: -4,
  },
  {
    storeId: "26",
    storeName: "Store 26",
    location: "Baltimore, MD",
    compSalesPercent: -20.3,
    sales: 5372,
    customerServiceRating: 2.8,
    rankChange: -8,
  },
  {
    storeId: "8",
    storeName: "Store 8",
    location: "San Diego, CA",
    compSalesPercent: -33.7,
    sales: 6069,
    customerServiceRating: 3.5,
    rankChange: -2,
  },
  {
    storeId: "31",
    storeName: "Store 31",
    location: "Mesa, AZ",
    compSalesPercent: -14.8,
    sales: 6113,
    customerServiceRating: 3.1,
    rankChange: -6,
  },
  {
    storeId: "30",
    storeName: "Store 30",
    location: "Fresno, CA",
    compSalesPercent: -13.2,
    sales: 6132,
    customerServiceRating: 3.4,
    rankChange: -3,
  },
];

// Quartile data for the AUV table
export const quartileData = [
  { quartile: "#1", auv: 1700, delta: 10 },
  { quartile: "#2", auv: 1300, delta: 30 },
  { quartile: "#3", auv: 1100, delta: -50 },
  { quartile: "#4", auv: 900, delta: -35 },
  { quartile: "Total", auv: 1100, delta: -25 },
];
