// Types for the Weekly Sales Dashboard

export type StoreType = "corporate" | "franchise";

export interface Store {
  storeId: string;
  storeName: string;
  type: StoreType;
  region: string;
  franchisee?: string;
  salesBand: string;
  geography: string;
  state: string;
  city: string;
  latitude: number;
  longitude: number;
  weeklySales: number;
  salesChangePercent: number;
  weeklyTraffic: number;
  trafficChangePercent: number;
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
  traffic: number;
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
  geography: string;
  customFilterId: string | null;
}

export interface WeeklySalesKPI {
  totalWeeklySales: number;
  salesChangePercent: number;
  totalTraffic: number;
  trafficChangePercent: number;
  activeStores: number;
  corporateCount: number;
  franchiseCount: number;
}
