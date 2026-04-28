export type CustomerTag =
  | "at_risk"
  | "slowing_down"
  | "high_growth"
  | "high_value"
  | "new_customer";

export type CustomerCategory =
  | "first_time"
  | "occasional"
  | "repeat"
  | "vip"
  | "churn_risk"
  | "dormant";

export type CustomerType = "all" | "corporate" | "individual";
export type DistanceBand = "1mi" | "3mi" | "5mi" | "10mi";
export type TagFilter = CustomerTag[];
export type CateringTimeRange = "1M" | "3M" | "6M" | "1Y";

export interface CateringKPI {
  label: string;
  value: number;
  format: "currency" | "number" | "percent";
  change?: number;
  changeLabel?: string;
  subLabel?: string;
  icon?: string;
}

export interface CateringCustomer {
  id: string;
  name: string;
  type: "corporate" | "individual";
  firstOrderDate: string;
  lastOrderDate: string;
  totalOrders: number;
  ltv: number;
  avgOrderValue: number;
  daysSinceLastOrder: number;
  orderFrequencyDays: number;
  deliveryAddress: string;
  companyName?: string;
  lat: number;
  lng: number;
  distanceMiles: number;
  tags: CustomerTag[];
  category: CustomerCategory;
  churnScore: number;
  email?: string;
  phone?: string;
}

export interface DistanceBandData {
  band: DistanceBand;
  label: string;
  orderCount: number;
  revenue: number;
  avgOrderValue: number;
  customerCount: number;
}

export interface CohortRow {
  month: string;
  cohortSize: number;
  retention: (number | null)[];
}

export interface EngagementOpportunity {
  customerId: string;
  customerName: string;
  reason: string;
  daysSinceOrder: number;
  ltv: number;
  churnScore: number;
  suggestedAction: string;
  priority: "high" | "medium" | "low";
  email?: string;
  phone?: string;
}

export interface TagBadgeConfig {
  label: string;
  emoji: string;
  color: string;
  bg: string;
}
