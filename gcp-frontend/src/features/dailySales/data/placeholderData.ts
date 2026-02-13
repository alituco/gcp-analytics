// Placeholder data for Daily Sales Dashboard
// This will be replaced with real API data later

import type {
  KPIMetric,
  DailyDataPoint,
  TimeHorizonData,
  SegmentRow,
  StorePerformance,
  ViewFilter,
} from "../types";

// Base KPI data that gets modified by filters
const baseKpiData = {
  system: {
    "1D": {
      sales: { value: 847250, change: 4.3, industry: 2.1, budget: 102.5 },
      traffic: { value: 24680, change: -1.8, industry: -0.5, budget: 98.7 },
      avgCheck: { value: 34.32, change: 6.1, industry: 3.2 },
      compSales: { value: 3.2, change: 0.4, industry: 1.5 },
    },
    "1W": {
      sales: { value: 5930750, change: 5.1, industry: 2.8, budget: 104.2 },
      traffic: { value: 172760, change: -0.9, industry: 0.2, budget: 99.8 },
      avgCheck: { value: 34.33, change: 6.0, industry: 3.1 },
      compSales: { value: 3.8, change: 0.6, industry: 1.8 },
    },
    "1M": {
      sales: { value: 25423000, change: 3.8, industry: 1.9, budget: 101.5 },
      traffic: { value: 740920, change: -2.4, industry: -1.1, budget: 97.2 },
      avgCheck: { value: 34.31, change: 6.3, industry: 3.4 },
      compSales: { value: 2.9, change: 0.2, industry: 1.2 },
    },
    "3M": {
      sales: { value: 76269000, change: 4.5, industry: 2.3, budget: 103.1 },
      traffic: { value: 2222760, change: -1.5, industry: -0.3, budget: 98.9 },
      avgCheck: { value: 34.32, change: 6.1, industry: 3.2 },
      compSales: { value: 3.4, change: 0.5, industry: 1.6 },
    },
  },
  corporate: {
    "1D": {
      sales: { value: 423500, change: 5.2, industry: 3.0, budget: 105.1 },
      traffic: { value: 12340, change: -0.8, industry: 0.5, budget: 100.2 },
      avgCheck: { value: 34.32, change: 6.0, industry: 3.1 },
      compSales: { value: 4.1, change: 0.8, industry: 2.2 },
    },
    "1W": {
      sales: { value: 2964500, change: 6.0, industry: 3.5, budget: 106.8 },
      traffic: { value: 86380, change: 0.2, industry: 1.1, budget: 101.5 },
      avgCheck: { value: 34.33, change: 5.9, industry: 3.0 },
      compSales: { value: 4.6, change: 1.0, industry: 2.5 },
    },
    "1M": {
      sales: { value: 12711500, change: 4.8, industry: 2.6, budget: 104.2 },
      traffic: { value: 370460, change: -1.2, industry: 0.1, budget: 99.1 },
      avgCheck: { value: 34.31, change: 6.2, industry: 3.3 },
      compSales: { value: 3.9, change: 0.6, industry: 1.9 },
    },
    "3M": {
      sales: { value: 38134500, change: 5.5, industry: 3.1, budget: 105.5 },
      traffic: { value: 1111380, change: -0.5, industry: 0.6, budget: 100.4 },
      avgCheck: { value: 34.32, change: 6.0, industry: 3.1 },
      compSales: { value: 4.3, change: 0.9, industry: 2.3 },
    },
  },
  franchise: {
    "1D": {
      sales: { value: 423750, change: 3.4, industry: 1.2, budget: 99.8 },
      traffic: { value: 12340, change: -2.8, industry: -1.5, budget: 97.1 },
      avgCheck: { value: 34.35, change: 6.3, industry: 3.4 },
      compSales: { value: 2.3, change: -0.1, industry: 0.8 },
    },
    "1W": {
      sales: { value: 2966250, change: 4.2, industry: 2.1, budget: 101.5 },
      traffic: { value: 86380, change: -2.0, industry: -0.7, budget: 98.2 },
      avgCheck: { value: 34.34, change: 6.2, industry: 3.3 },
      compSales: { value: 3.0, change: 0.2, industry: 1.1 },
    },
    "1M": {
      sales: { value: 12711500, change: 2.8, industry: 1.2, budget: 98.8 },
      traffic: { value: 370460, change: -3.6, industry: -2.3, budget: 95.4 },
      avgCheck: { value: 34.32, change: 6.4, industry: 3.5 },
      compSales: { value: 1.9, change: -0.2, industry: 0.5 },
    },
    "3M": {
      sales: { value: 38134500, change: 3.5, industry: 1.5, budget: 100.6 },
      traffic: { value: 1111380, change: -2.5, industry: -1.2, budget: 97.4 },
      avgCheck: { value: 34.33, change: 6.2, industry: 3.3 },
      compSales: { value: 2.5, change: 0.1, industry: 0.9 },
    },
  },
  comp: {
    "1D": {
      sales: { value: 782500, change: 3.5, industry: 1.3, budget: 101.2 },
      traffic: { value: 22800, change: -1.2, industry: 0.1, budget: 99.5 },
      avgCheck: { value: 34.32, change: 4.8, industry: 2.0 },
      compSales: { value: 3.5, change: 0.5, industry: 1.6 },
    },
    "1W": {
      sales: { value: 5477500, change: 4.3, industry: 2.2, budget: 102.8 },
      traffic: { value: 159600, change: -0.5, industry: 0.7, budget: 100.8 },
      avgCheck: { value: 34.31, change: 4.9, industry: 2.1 },
      compSales: { value: 4.0, change: 0.7, industry: 1.9 },
    },
    "1M": {
      sales: { value: 23475000, change: 3.2, industry: 1.5, budget: 100.5 },
      traffic: { value: 684000, change: -1.8, industry: -0.5, budget: 98.1 },
      avgCheck: { value: 34.32, change: 5.0, industry: 2.2 },
      compSales: { value: 3.2, change: 0.3, industry: 1.3 },
    },
    "3M": {
      sales: { value: 70425000, change: 3.9, industry: 1.9, budget: 101.8 },
      traffic: { value: 2052000, change: -1.0, industry: 0.2, budget: 99.6 },
      avgCheck: { value: 34.32, change: 4.9, industry: 2.1 },
      compSales: { value: 3.7, change: 0.6, industry: 1.7 },
    },
  },
};

// Function to get KPI metrics based on view filter and time range
export const getKpiMetrics = (viewFilter: ViewFilter, timeRange: string): KPIMetric[] => {
  const data = baseKpiData[viewFilter]?.[timeRange as keyof typeof baseKpiData.system]
    || baseKpiData.system["1D"];

  const salesLabel = viewFilter === "system" ? "Total System Sales"
    : viewFilter === "corporate" ? "Corporate Sales"
    : viewFilter === "franchise" ? "Franchise Sales"
    : "Comp Store Sales";

  return [
    {
      label: salesLabel,
      value: data.sales.value,
      previousValue: Math.round(data.sales.value / (1 + data.sales.change / 100)),
      changePercent: data.sales.change,
      changePercentIndustry: data.sales.industry,
      budgetPercent: data.sales.budget,
      format: "currency",
    },
    {
      label: "Total Guest Traffic",
      value: data.traffic.value,
      previousValue: Math.round(data.traffic.value / (1 + data.traffic.change / 100)),
      changePercent: data.traffic.change,
      changePercentIndustry: data.traffic.industry,
      budgetPercent: data.traffic.budget,
      format: "number",
    },
    {
      label: "Average Check",
      value: data.avgCheck.value,
      previousValue: data.avgCheck.value / (1 + data.avgCheck.change / 100),
      changePercent: data.avgCheck.change,
      changePercentIndustry: data.avgCheck.industry,
      format: "currency",
    },
    {
      label: "Comp Sales %",
      value: data.compSales.value,
      previousValue: data.compSales.value - data.compSales.change,
      changePercent: data.compSales.change,
      changePercentIndustry: data.compSales.industry,
      format: "percent",
    },
  ];
};

// Legacy export for backwards compatibility
export const kpiMetrics: KPIMetric[] = getKpiMetrics("system", "1D");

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
