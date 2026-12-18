/**
 * Backend types for Dunn Brothers Daily Sales API responses.
 *
 * These mirror (and feed) the frontend types in
 * gcp-frontend/src/features/dailySales/types.ts
 */

// ── raw serving-layer row shapes (cents) ────────────────────────────────────
export interface ServingAggRow {
  check_count: number;
  guest_count: number;
  net_sales_cents: number;
  gross_sales_cents: number;
  taxes_cents: number;
  total_cents: number;
  tips_cents: number;
  discounts_cents: number;
}

export interface ServingDailyRow extends ServingAggRow {
  busi_date: string; // YYYY-MM-DD
}

export interface ServingStorePeriodRow extends ServingAggRow {
  store_id: string;
  store_id_num: number;
  store_name: string | null;
}

// ── API response types (dollars, matching frontend) ─────────────────────────

export interface KpiResponse {
  label: string;
  value: number;
  previousValue: number;
  changePercent: number | null;
  comparisonLabel?: string;
  format: "currency" | "number" | "percent";
}

export interface DailyDataPointResponse {
  date: string;
  sales: number;
  traffic: number;
}

export interface TimeHorizonResponse {
  horizon: "PTD" | "QTD" | "YTD";
  sales: number;
  trafficCount: number;
  varianceToLY: number | null;
  coverage: import("../services/sales/comparableHorizons").HorizonCoverage;
  varianceToIndustry: number;
}

export interface StorePerformanceResponse {
  storeId: string;
  storeName: string;
  location: string;
  compSalesPercent: number | null;
  sales: number;
  customerServiceRating: number | null;
  rankChange: number;
  reviewCount?: number;
  reviewPeriodStart?: string;
  reviewPeriodEnd?: string;
}

export interface SalesChannelResponse {
  channel: string;
  revCenterId?: string;
  value: number; // percentage
  color: string;
}

export interface SegmentResponse {
  segment: string;
  revCenterId?: string;
  sales: number;
  traffic: number;
  avgCheck: number;
  compSales: number;
}

export interface DaypartSalesResponse {
  daypart: string;
  window: string;
  sales: number;
  traffic: number;
  avgCheck: number;
  salesMixPercent: number;
  lastYearSales: number;
  salesChangePercent: number;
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

export interface DaypartCoverageResponse {
  isComplete: boolean;
  excludedStores: DaypartCoverageExcludedStore[];
}

export interface QuartileResponse {
  quartile: string;
  auv: number;
  delta: number;
  isHighlighted?: boolean;
}

export interface DunnDashboardResponse {
  brand: "dunn_brothers";
  asOf: string;
  kpis: KpiResponse[];
  dailyTrend: DailyDataPointResponse[];
  timeHorizons: TimeHorizonResponse[];
  topPerformers: StorePerformanceResponse[];
  bottomPerformers: StorePerformanceResponse[];
  salesChannels: SalesChannelResponse[];
  quartiles: QuartileResponse[];
}
