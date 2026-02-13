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
export const getKpiMetrics = (
  viewFilter: ViewFilter,
  timeRange: string,
): KPIMetric[] => {
  const data =
    baseKpiData[viewFilter]?.[timeRange as keyof typeof baseKpiData.system] ||
    baseKpiData.system["1D"];

  const salesLabel =
    viewFilter === "system"
      ? "Total System Sales"
      : viewFilter === "corporate"
        ? "Corporate Sales"
        : viewFilter === "franchise"
          ? "Franchise Sales"
          : "Comp Store Sales";

  return [
    {
      label: salesLabel,
      value: data.sales.value,
      previousValue: Math.round(
        data.sales.value / (1 + data.sales.change / 100),
      ),
      changePercent: data.sales.change,
      changePercentIndustry: data.sales.industry,
      budgetPercent: data.sales.budget,
      format: "currency",
    },
    {
      label: "Total Guest Traffic",
      value: data.traffic.value,
      previousValue: Math.round(
        data.traffic.value / (1 + data.traffic.change / 100),
      ),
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

// Multipliers for different view filters to create visible data differences
const viewFilterMultipliers = {
  system: { sales: 1.0, traffic: 1.0, variance: 1.0 },
  corporate: { sales: 0.52, traffic: 0.5, variance: 1.3 },
  franchise: { sales: 0.48, traffic: 0.5, variance: 0.7 },
  comp: { sales: 0.92, traffic: 0.92, variance: 1.1 },
};

// Generate 30 days of data with view filter support
const generateDailyData = (
  viewFilter: ViewFilter = "system",
): DailyDataPoint[] => {
  const data: DailyDataPoint[] = [];
  const today = new Date();
  const multiplier = viewFilterMultipliers[viewFilter];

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
      sales: Math.round(baseSales * weekendMultiplier * multiplier.sales),
      traffic: Math.round(
        ((baseSales * weekendMultiplier) / 32) * multiplier.traffic,
      ),
    });
  }

  return data;
};

// Function to get daily trend data based on view filter
export const getDailyTrendData = (viewFilter: ViewFilter): DailyDataPoint[] => {
  return generateDailyData(viewFilter);
};

// Legacy export for backwards compatibility
export const dailyTrendData: DailyDataPoint[] = generateDailyData("system");

// Time horizon data by view filter
const baseTimeHorizonData = {
  system: [
    {
      horizon: "PTD" as const,
      sales: 423500,
      trafficCount: 12340,
      varianceToLY: 3.8,
      varianceToIndustry: 1.5,
    },
    {
      horizon: "QTD" as const,
      sales: 2847250,
      trafficCount: 82450,
      varianceToLY: 2.1,
      varianceToIndustry: -0.3,
    },
    {
      horizon: "YTD" as const,
      sales: 10234500,
      trafficCount: 298750,
      varianceToLY: 4.5,
      varianceToIndustry: 2.2,
    },
  ],
  corporate: [
    {
      horizon: "PTD" as const,
      sales: 220220,
      trafficCount: 6170,
      varianceToLY: 5.2,
      varianceToIndustry: 2.8,
    },
    {
      horizon: "QTD" as const,
      sales: 1480570,
      trafficCount: 41225,
      varianceToLY: 3.5,
      varianceToIndustry: 1.2,
    },
    {
      horizon: "YTD" as const,
      sales: 5321940,
      trafficCount: 149375,
      varianceToLY: 5.8,
      varianceToIndustry: 3.5,
    },
  ],
  franchise: [
    {
      horizon: "PTD" as const,
      sales: 203280,
      trafficCount: 6170,
      varianceToLY: 2.4,
      varianceToIndustry: 0.2,
    },
    {
      horizon: "QTD" as const,
      sales: 1366680,
      trafficCount: 41225,
      varianceToLY: 0.7,
      varianceToIndustry: -1.8,
    },
    {
      horizon: "YTD" as const,
      sales: 4912560,
      trafficCount: 149375,
      varianceToLY: 3.2,
      varianceToIndustry: 0.9,
    },
  ],
  comp: [
    {
      horizon: "PTD" as const,
      sales: 389620,
      trafficCount: 11353,
      varianceToLY: 3.5,
      varianceToIndustry: 1.2,
    },
    {
      horizon: "QTD" as const,
      sales: 2619470,
      trafficCount: 75854,
      varianceToLY: 2.8,
      varianceToIndustry: 0.5,
    },
    {
      horizon: "YTD" as const,
      sales: 9415740,
      trafficCount: 274850,
      varianceToLY: 4.2,
      varianceToIndustry: 1.9,
    },
  ],
};

export const getTimeHorizonData = (
  viewFilter: ViewFilter,
): TimeHorizonData[] => {
  return baseTimeHorizonData[viewFilter] || baseTimeHorizonData.system;
};

export const timeHorizonData: TimeHorizonData[] = baseTimeHorizonData.system;

// Segment data - only shown for system view, filtered for others
const baseSegmentData: Record<ViewFilter, SegmentRow[]> = {
  system: [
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
  ],
  corporate: [
    {
      segment: "Region West",
      sales: 148225,
      traffic: 4319,
      avgCheck: 34.32,
      compSales: 5.1,
    },
    {
      segment: "Region Central",
      sales: 127050,
      traffic: 3702,
      avgCheck: 34.32,
      compSales: 4.8,
    },
    {
      segment: "Region East",
      sales: 148225,
      traffic: 4319,
      avgCheck: 34.32,
      compSales: 2.7,
    },
  ],
  franchise: [
    {
      segment: "Region West",
      sales: 152550,
      traffic: 4444,
      avgCheck: 34.33,
      compSales: 3.2,
    },
    {
      segment: "Region Central",
      sales: 118762,
      traffic: 3459,
      avgCheck: 34.34,
      compSales: 2.1,
    },
    {
      segment: "Region East",
      sales: 152438,
      traffic: 4437,
      avgCheck: 34.36,
      compSales: 3.1,
    },
  ],
  comp: [
    {
      segment: "Corporate Comp",
      sales: 391250,
      traffic: 11400,
      avgCheck: 34.32,
      compSales: 4.2,
    },
    {
      segment: "Franchise Comp",
      sales: 391250,
      traffic: 11400,
      avgCheck: 34.32,
      compSales: 2.8,
    },
  ],
};

export const getSegmentData = (viewFilter: ViewFilter): SegmentRow[] => {
  return baseSegmentData[viewFilter] || baseSegmentData.system;
};

export const segmentData: SegmentRow[] = baseSegmentData.system;

// Store performers by view filter
const baseTopPerformers: Record<ViewFilter, StorePerformance[]> = {
  system: [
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
  ],
  corporate: [
    {
      storeId: "15",
      storeName: "Store 15",
      location: "San Francisco, CA",
      compSalesPercent: 14.2,
      sales: 21500,
      customerServiceRating: 4.9,
      rankChange: 2,
    },
    {
      storeId: "42",
      storeName: "Store 42",
      location: "Minneapolis, MN",
      compSalesPercent: 12.8,
      sales: 20100,
      customerServiceRating: 4.8,
      rankChange: 4,
    },
    {
      storeId: "9",
      storeName: "Store 9",
      location: "Dallas, TX",
      compSalesPercent: 10.1,
      sales: 19800,
      customerServiceRating: 4.6,
      rankChange: 1,
    },
    {
      storeId: "3",
      storeName: "Store 3",
      location: "Chicago, IL",
      compSalesPercent: 9.5,
      sales: 19200,
      customerServiceRating: 4.7,
      rankChange: -1,
    },
    {
      storeId: "7",
      storeName: "Store 7",
      location: "Seattle, WA",
      compSalesPercent: 8.8,
      sales: 18900,
      customerServiceRating: 4.5,
      rankChange: 3,
    },
  ],
  franchise: [
    {
      storeId: "28",
      storeName: "Store 28",
      location: "Albuquerque, NM",
      compSalesPercent: 9.8,
      sales: 17500,
      customerServiceRating: 4.5,
      rankChange: 1,
    },
    {
      storeId: "48",
      storeName: "Store 48",
      location: "Aurora, CO",
      compSalesPercent: 8.2,
      sales: 16800,
      customerServiceRating: 4.3,
      rankChange: 2,
    },
    {
      storeId: "55",
      storeName: "Store 55",
      location: "Phoenix, AZ",
      compSalesPercent: 7.5,
      sales: 16200,
      customerServiceRating: 4.4,
      rankChange: -2,
    },
    {
      storeId: "62",
      storeName: "Store 62",
      location: "Las Vegas, NV",
      compSalesPercent: 6.9,
      sales: 15800,
      customerServiceRating: 4.2,
      rankChange: 0,
    },
    {
      storeId: "71",
      storeName: "Store 71",
      location: "Portland, OR",
      compSalesPercent: 6.3,
      sales: 15400,
      customerServiceRating: 4.6,
      rankChange: 1,
    },
  ],
  comp: [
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
      storeId: "42",
      storeName: "Store 42",
      location: "Minneapolis, MN",
      compSalesPercent: 10.2,
      sales: 19500,
      customerServiceRating: 4.9,
      rankChange: 1,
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
      storeId: "3",
      storeName: "Store 3",
      location: "Chicago, IL",
      compSalesPercent: 7.8,
      sales: 18900,
      customerServiceRating: 4.7,
      rankChange: 2,
    },
  ],
};

const baseBottomPerformers: Record<ViewFilter, StorePerformance[]> = {
  system: [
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
  ],
  corporate: [
    {
      storeId: "8",
      storeName: "Store 8",
      location: "San Diego, CA",
      compSalesPercent: -8.2,
      sales: 6500,
      customerServiceRating: 3.4,
      rankChange: -3,
    },
    {
      storeId: "12",
      storeName: "Store 12",
      location: "Denver, CO",
      compSalesPercent: -6.5,
      sales: 6800,
      customerServiceRating: 3.6,
      rankChange: -2,
    },
    {
      storeId: "19",
      storeName: "Store 19",
      location: "Boston, MA",
      compSalesPercent: -5.1,
      sales: 7100,
      customerServiceRating: 3.3,
      rankChange: -4,
    },
    {
      storeId: "23",
      storeName: "Store 23",
      location: "Miami, FL",
      compSalesPercent: -4.2,
      sales: 7300,
      customerServiceRating: 3.5,
      rankChange: -1,
    },
    {
      storeId: "5",
      storeName: "Store 5",
      location: "Atlanta, GA",
      compSalesPercent: -3.8,
      sales: 7500,
      customerServiceRating: 3.7,
      rankChange: 0,
    },
  ],
  franchise: [
    {
      storeId: "26",
      storeName: "Store 26",
      location: "Baltimore, MD",
      compSalesPercent: -25.1,
      sales: 4800,
      customerServiceRating: 2.6,
      rankChange: -6,
    },
    {
      storeId: "10",
      storeName: "Store 10",
      location: "Austin, TX",
      compSalesPercent: -18.5,
      sales: 5100,
      customerServiceRating: 3.0,
      rankChange: -5,
    },
    {
      storeId: "31",
      storeName: "Store 31",
      location: "Mesa, AZ",
      compSalesPercent: -15.2,
      sales: 5400,
      customerServiceRating: 2.9,
      rankChange: -7,
    },
    {
      storeId: "30",
      storeName: "Store 30",
      location: "Fresno, CA",
      compSalesPercent: -12.8,
      sales: 5700,
      customerServiceRating: 3.2,
      rankChange: -3,
    },
    {
      storeId: "44",
      storeName: "Store 44",
      location: "Tucson, AZ",
      compSalesPercent: -10.5,
      sales: 5900,
      customerServiceRating: 3.1,
      rankChange: -4,
    },
  ],
  comp: [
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
      compSalesPercent: -15.2,
      sales: 5800,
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
    {
      storeId: "10",
      storeName: "Store 10",
      location: "Austin, TX",
      compSalesPercent: -10.5,
      sales: 6400,
      customerServiceRating: 3.2,
      rankChange: -4,
    },
  ],
};

export const getTopPerformers = (
  viewFilter: ViewFilter,
): StorePerformance[] => {
  return baseTopPerformers[viewFilter] || baseTopPerformers.system;
};

export const getBottomPerformers = (
  viewFilter: ViewFilter,
): StorePerformance[] => {
  return baseBottomPerformers[viewFilter] || baseBottomPerformers.system;
};

export const topPerformers: StorePerformance[] = baseTopPerformers.system;
export const bottomPerformers: StorePerformance[] = baseBottomPerformers.system;

// Quartile data by view filter
const baseQuartileData: Record<
  ViewFilter,
  { quartile: string; auv: number; delta: number }[]
> = {
  system: [
    { quartile: "#1", auv: 1700, delta: 10 },
    { quartile: "#2", auv: 1300, delta: 30 },
    { quartile: "#3", auv: 1100, delta: -50 },
    { quartile: "#4", auv: 900, delta: -35 },
    { quartile: "Total", auv: 1100, delta: -25 },
  ],
  corporate: [
    { quartile: "#1", auv: 1850, delta: 15 },
    { quartile: "#2", auv: 1450, delta: 40 },
    { quartile: "#3", auv: 1200, delta: -30 },
    { quartile: "#4", auv: 950, delta: -20 },
    { quartile: "Total", auv: 1250, delta: 5 },
  ],
  franchise: [
    { quartile: "#1", auv: 1550, delta: 5 },
    { quartile: "#2", auv: 1150, delta: 20 },
    { quartile: "#3", auv: 1000, delta: -70 },
    { quartile: "#4", auv: 850, delta: -50 },
    { quartile: "Total", auv: 950, delta: -55 },
  ],
  comp: [
    { quartile: "#1", auv: 1680, delta: 12 },
    { quartile: "#2", auv: 1280, delta: 28 },
    { quartile: "#3", auv: 1080, delta: -45 },
    { quartile: "#4", auv: 880, delta: -32 },
    { quartile: "Total", auv: 1080, delta: -20 },
  ],
};

export const getQuartileData = (viewFilter: ViewFilter) => {
  return baseQuartileData[viewFilter] || baseQuartileData.system;
};

export const quartileData = baseQuartileData.system;
