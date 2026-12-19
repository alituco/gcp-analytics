/**
 * Backend types for Rusty Taco API responses.
 *
 * These mirror (and feed) the frontend types in
 * gcp-frontend/src/features/dailySales/types.ts
 */

// ── shared date-helper params ───────────────────────────────────────────────
export interface DateRangeParams {
  /** YYYY-MM-DD inclusive start */
  startDate: string;
  /** YYYY-MM-DD inclusive end */
  endDate: string;
}

// ── raw Athena row shapes (cents) ───────────────────────────────────────────
export interface AthenaAggRow {
  check_count: number;
  guest_count: number;
  net_sales_cents: number;
  gross_sales_cents: number;
  taxes_cents: number;
  total_cents: number;
  tips_cents: number;
  discounts_cents: number;
}

export interface AthenaDailyRow extends AthenaAggRow {
  busi_date: string; // YYYY-MM-DD
}

export interface AthenaStorePeriodRow extends AthenaAggRow {
  store_id: string;
  store_id_num: number;
  store_name: string | null;
}

// ── API response types (dollars, matching frontend) ─────────────────────────

/** Mirrors frontend KPIMetric */
export interface KpiResponse {
  label: string;
  value: number;
  previousValue: number;
  changePercent: number | null;
  comparisonLabel?: string;
  format: "currency" | "number" | "percent" | "rating";
  supportingText?: string;
  hideComparison?: boolean;
}

/** Mirrors frontend DailyDataPoint */
export interface DailyDataPointResponse {
  date: string;
  sales: number;
  traffic: number;
}

/** Mirrors frontend TimeHorizonData */
export interface TimeHorizonResponse {
  horizon: "PTD" | "QTD" | "YTD";
  sales: number;
  trafficCount: number;
  varianceToLY: number | null;
  coverage: import("../services/sales/comparableHorizons").HorizonCoverage;
  varianceToIndustry: number;
}

/** Mirrors frontend StorePerformance */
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

/** Sales channel donut slice */
export interface SalesChannelResponse {
  channel: string;
  value: number; // percentage
  color: string;
  revCenterId?: string;
}

/** Segment row (order-type breakdown) */
export interface SegmentResponse {
  segment: string;
  revCenterId?: string;
  sales: number;
  traffic: number;
  avgCheck: number;
  compSales: number;
}

/** Daypart sales row */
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

/** Quartile AUV row */
export interface QuartileResponse {
  quartile: string;
  auv: number;
  delta: number;
  isHighlighted?: boolean;
}

// ── full dashboard response ─────────────────────────────────────────────────
export interface RustyDashboardResponse {
  brand: "rusty_taco";
  asOf: string;
  kpis: KpiResponse[];
  dailyTrend: DailyDataPointResponse[];
  timeHorizons: TimeHorizonResponse[];
  topPerformers: StorePerformanceResponse[];
  bottomPerformers: StorePerformanceResponse[];
  salesChannels: SalesChannelResponse[];
  quartiles: QuartileResponse[];
}
