// Types for the Weekly Sales Dashboard

export type StoreType = "corporate" | "franchise";
export type StoreViewFilter = "system" | "comp";

export interface Store {
  reported?: boolean;
  storeId: string;
  storeName: string;
  type: StoreType;
  region: string;
  franchisee?: string;
  plumFranchisees?: string[];
  salesBand: string;
  geography: string;
  state: string;
  city: string;
  latitude: number;
  longitude: number;
  weeklySales: number;
  lastYearWeeklySales?: number;
  lastYearWeeklyTraffic?: number;
  yesterdaySales?: number;
  salesChangePercent: number;
  weeklyTraffic: number;
  yesterdayTraffic?: number;
  trafficChangePercent: number;
  isComp: boolean; // Whether this is a comp store
  tags: string[]; // Freeform tags set via Store Profiles
  weeklyHistory: WeeklyStoreDataPoint[]; // Historical weekly data for this store
}

export interface WeeklyStoreDataPoint {
  week: string;
  weekLabel: string;
  sales: number;
  grossSales: number;
  tax: number | null;
  traffic: number;
  salesGrowthPercent: number;
}

export interface StoreGroup {
  type: StoreType;
  label: string;
  stores: Store[];
  totalSales: number;
  totalTraffic: number;
  salesChangePercent: number;
  trafficChangePercent: number;
}

export interface WeeklyDataPoint {
  week: string;
  weekLabel: string;
  sales: number;
  grossSales: number;
  tax: number | null;
  traffic: number;
  salesGrowthPercent: number;
}

export interface CustomFilter {
  id: string;
  name: string;
  storeIds: string[];
  createdAt: string;
}

export interface FilterState {
  region: string;
  franchisee: string;
  salesBand: string;
  store: string;
  tag: string;
  customFilterId: string | null;
}

export interface WeeklySalesKPI {
  totalWeeklySales: number;
  salesChangePercent: number;
  totalTraffic: number;
  trafficChangePercent: number;
  matchedCompStores: number;
  activeStores: number;
  corporateCount: number;
  franchiseCount: number;
}
