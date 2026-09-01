import type { MetricReliability } from "../../dataQuality/types";

export type RustyPlumDailyLaborStoreRow = {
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

export interface RustyPlumDailyLaborReportResponse {
  busiDate: string;
  stores: RustyPlumDailyLaborStoreRow[];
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

export interface RustyPlumLaborTrendDailyPoint {
  business_date: string;
  day_of_week: number;
  day_label: string;
  labor_pct_net_sales: number | null;
  orders_per_labor_hour: number | null;
}

export interface RustyPlumLaborTrendDowPoint {
  day_of_week: number;
  day_label: string;
  sample_count: number;
  avg_labor_pct_net_sales: number | null;
  avg_orders_per_labor_hour: number | null;
}

export interface RustyPlumLaborTrendResponse {
  storeId: number;
  storeKey: string;
  storeName: string;
  asOf: string;
  startDate: string;
  windowDays: number;
  daily: RustyPlumLaborTrendDailyPoint[];
  weekly: RustyPlumLaborTrendDailyPoint[];
  byDayOfWeek: RustyPlumLaborTrendDowPoint[];
  generatedAt: string;
}
