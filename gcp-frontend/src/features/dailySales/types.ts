// Types for the Daily Sales Dashboard

export type ViewFilter = "system" | "corporate" | "franchise" | "comp";

export type TimeHorizon = "PTD" | "QTD" | "YTD";

export interface KPIMetric {
  label: string;
  value: number;
  previousValue: number;
  changePercent: number | null;
  budgetPercent?: number;
  format: "currency" | "number" | "percent" | "rating";
  supportingText?: string;
  comparisonLabel?: string;
  hideComparison?: boolean;
}

export interface DailyDataPoint {
  date: string;
  sales: number;
  traffic: number;
}

export interface TimeHorizonData {
  horizon: TimeHorizon;
  sales: number;
  trafficCount: number;
  varianceToLY: number | null;
  coverage?: {
    matchedDays: number;
    eligibleDays: number;
    excludedDays: number;
    comparisonStart: string | null;
    storeCount: number;
  };
}

export interface SalesChannelDatum {
  channel: string;
  value: number;
  color: string;
  revCenterId?: string;
}

export interface SegmentRow {
  segment: string;
  revCenterId?: string;
  sales: number;
  traffic: number;
  avgCheck: number;
  compSales: number;
}

export interface DaypartSalesDatum {
  daypart: string;
  window: string;
  sales: number;
  traffic: number;
  avgCheck: number;
  salesMixPercent: number;
  lastYearSales: number;
  salesChangePercent: number | null;
}

export interface DaypartCoverageExcludedStore {
  storeId: string;
  storeName: string;
  salesDays: number;
  coveredDays: number;
  missingCurrentDays: number;
  firstMissingDate: string;
  lastMissingDate: string;
  reason: "no_hourly_data" | "partial_hourly_data";
}

export interface DaypartCoverage {
  isComplete: boolean;
  excludedStores: DaypartCoverageExcludedStore[];
}

export interface StorePerformance {
  storeId: string;
  storeName: string;
  location: string;
  compSalesPercent: number | null;
  sales: number;
  customerServiceRating: number | null; // null when the source cannot honor the store's ownership dates
  rankChange: number; // positive = moved up, negative = moved down
  reviewCount?: number;
  reviewPeriodStart?: string;
  reviewPeriodEnd?: string;
}
