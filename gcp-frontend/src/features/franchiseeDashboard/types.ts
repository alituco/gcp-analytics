export type DaypartFilter =
  | "all"
  | "breakfast"
  | "lunch"
  | "dinner"
  | "late_night";
export type SalesChannel = "all" | "dine_in" | "pickup" | "delivery";
export type FranchiseeTimeRange = "1D" | "1W" | "1M" | "3M" | "YTD" | "1Y";
export type ComparisonPeriod = "vs_ly" | "vs_lw" | "vs_budget";

export interface FranchiseeKPI {
  label: string;
  value: number;
  format: "currency" | "number" | "percent";
  yoyChange: number;
  wowChange: number;
  subLabel?: string;
}

export interface TrafficDataPoint {
  hour: number;
  label: string;
  footTraffic: number;
  vehicleTraffic: number;
  transactions: number;
  conversionRate: number;
}

export interface DemographicSegment {
  type: string;
  percentage: number;
  avgOrderValue: number;
  visitFrequencyDays: number;
  color: string;
}

export interface SKUPerformance {
  rank: number;
  name: string;
  revenue: number;
  units: number;
  attachRate: number;
  revenueShare: number;
  trend: "up" | "down" | "flat";
}

export interface AlertItem {
  id: string;
  severity: "danger" | "warning" | "info" | "success";
  title: string;
  message: string;
  timestamp: string;
  metric?: string;
  threshold?: number;
  current?: number;
}

export interface RestaurantInfo {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  openDate: string;
  owner: string;
}

export interface HeatmapPoint {
  lat: number;
  lng: number;
  intensity: number;
}

export interface AOVBucket {
  bucket: string;
  count: number;
  revenue: number;
}

export interface RollingAveragePoint {
  date: string;
  actual: number;
  avg7d: number;
  avg30d: number;
  forecast?: number;
}

export interface BasketItem {
  category: string;
  revenue: number;
  percentage: number;
  color: string;
}

export interface ForecastPoint {
  date: string;
  actual: number | null;
  forecast: number;
  lower: number;
  upper: number;
}
