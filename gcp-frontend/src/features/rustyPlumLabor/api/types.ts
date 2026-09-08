import type { MetricReliability } from "../../dataQuality/types";

export type PlumDailyLaborStoreRow = {
  ssPK: string | number;
  store_id: string;
  store_name?: string;
  org?: string;
  busiDate?: string;
  status_code?: string | number;
  host_used?: string;
  action_used?: string;
  url_used?: string;
  labor_hours?: string | number | null;
  labor_cost?: string | number | null;
  labor_pct_net_sales?: string | number | null;
  sales_per_labor_hour?: string | number | null;
  guest_per_labor_hour?: string | number | null;
  orders_per_labor_hour?: string | number | null;
  labor_source_field?: string;
  no_data?: boolean;
  source?: "plum_pos" | "altametrics";
  net_sales?: string | number | null;
  expected_source?: string | null;
  laborReliability?: MetricReliability;
  reliability?: MetricReliability;
};

export interface PlumDailyLaborReportResponse {
  busiDate: string;
  stores: PlumDailyLaborStoreRow[];
  generatedAt: string;
  reportType?: string;
  qualitySummary?: {
    expectedStores: number;
    validStores: number;
    missingStores: number;
    suspectZeroStores: number;
    unsupportedStores: number;
    weightedLaborPctNetSales: number | null;
  };
}

export interface PlumLaborTrendDailyPoint {
  business_date: string;
  day_of_week: number;
  day_label: string;
  labor_pct_net_sales: number | null;
  orders_per_labor_hour: number | null;
}

export interface PlumLaborTrendDowPoint {
  day_of_week: number;
  day_label: string;
  sample_count: number;
  avg_labor_pct_net_sales: number | null;
  avg_orders_per_labor_hour: number | null;
}

export interface PlumLaborTrendResponse {
  storeId: number;
  storeKey: string;
  storeName: string;
  asOf: string;
  startDate: string;
  windowDays: number;
  daily: PlumLaborTrendDailyPoint[];
  weekly: PlumLaborTrendDailyPoint[];
  byDayOfWeek: PlumLaborTrendDowPoint[];
  generatedAt: string;
}

export interface PlumLaborTrendBatchResponse {
  asOf: string;
  startDate: string;
  windowDays: number;
  stores: PlumLaborTrendResponse[];
  generatedAt: string;
}

// Temporary aliases keep external imports compatible while the feature moves
// from its original Rusty-only implementation to the shared labor dashboard.
export type RustyPlumDailyLaborStoreRow = PlumDailyLaborStoreRow;
export type RustyPlumDailyLaborReportResponse = PlumDailyLaborReportResponse;
export type RustyPlumLaborTrendDailyPoint = PlumLaborTrendDailyPoint;
export type RustyPlumLaborTrendDowPoint = PlumLaborTrendDowPoint;
export type RustyPlumLaborTrendResponse = PlumLaborTrendResponse;
