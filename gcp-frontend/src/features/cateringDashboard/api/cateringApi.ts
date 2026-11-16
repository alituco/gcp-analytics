import { apiGet } from "@/src/lib/api/client";
import type {
  CateringCustomer,
  CateringKPI,
  CateringTimeRange,
  CustomerType,
} from "../types";

// ── Response shapes (backend snake_case → mapped in hook) ────────────────────

export interface BackendCustomer {
  id: number;
  customer_email: string | null;
  customer_phone: string | null;
  customer_name: string | null;
  is_ezcater_masked: boolean;
  first_order_date: string | null;
  last_order_date: string | null;
  total_orders: number;
  total_revenue: number;
  avg_order_value: number;
  days_since_last_order: number | null;
  order_frequency_days: number | null;
  delivery_address: string | null;
  customer_type: "corporate" | "individual";
  churn_score: number;
  category: string;
  tags: string[];
  company_name: string | null;
}

export interface BackendKpiRow {
  total_revenue: number;
  total_orders: number;
  avg_order_value: number;
  unique_customers: number;
  repeat_customers: number;
  repeat_rate: number;
  high_churn_count: number;
}

export interface BackendFeeRow {
  fee_type: string;
  total_amount: number;
  pct_of_food: number;
  order_count: number;
  avg_per_order: number;
}

export interface BackendFlowTotals {
  ezcater_food_total: number;
  ezcater_commission: number;
  ezcater_delivery_fee: number;
  ezcater_payment_txn_fee: number;
  ezcater_misc_fees: number;
  ezcater_rewards: number;
  ezcater_marketplace_fees_tax: number;
  ezcater_caterer_total_due: number;
  olo_subtotal: number;
  olo_tax: number;
  olo_tip: number;
  olo_delivery_fee: number;
  olo_total: number;
  ezcater_order_count: number;
  olo_order_count: number;
  matched_order_count: number;
  matched_olo_subtotal: number;
  matched_olo_tax: number;
  matched_olo_tip: number;
  matched_olo_delivery_fee: number;
  matched_olo_total: number;
  matched_olo_order_count: number;
  website_subtotal: number;
  website_tax: number;
  website_tip: number;
  website_delivery_fee: number;
  website_total: number;
  website_order_count: number;
}

export interface BackendValidationRow {
  store_number: string | null;
  store_name: string | null;
  ezcater_orders: number;
  olo_matched: number;
  olo_unmatched: number;
  match_rate: number;
  total_food_revenue: number;
  total_caterer_due: number;
}

// ── API calls ────────────────────────────────────────────────────────────────

export async function fetchCateringCustomers(
  timeRange: CateringTimeRange,
  customerType: CustomerType,
): Promise<BackendCustomer[]> {
  const data = await apiGet<{ customers: BackendCustomer[] }>(
    `/api/rusty/catering/customers?timeRange=${timeRange}&customerType=${customerType}`,
  );
  return data.customers;
}

export async function fetchCateringKpis(
  timeRange: CateringTimeRange,
  customerType?: string,
): Promise<BackendKpiRow> {
  const qs =
    customerType && customerType !== "all"
      ? `&customerType=${customerType}`
      : "";
  const data = await apiGet<{ kpis: BackendKpiRow }>(
    `/api/rusty/catering/kpis?timeRange=${timeRange}${qs}`,
  );
  return data.kpis;
}

export async function fetchCateringFees(input?: {
  signal?: AbortSignal;
  storeIds?: Array<number | string>;
  asOf?: string;
  timeRange?: string;
}): Promise<BackendFeeRow[]> {
  const params = new URLSearchParams();
  if (input?.asOf) {
    params.set("asOf", input.asOf);
  }
  if (input?.timeRange) {
    params.set("timeRange", input.timeRange);
  }

  const scopedStoreIds = [...new Set(input?.storeIds ?? [])]
    .map((v) => Number.parseInt(String(v), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (scopedStoreIds.length > 0) {
    params.set("storeIds", scopedStoreIds.join(","));
  }

  const qs = params.toString();
  const data = await apiGet<{ fees: BackendFeeRow[] }>(
    `/api/rusty/catering/fees${qs ? `?${qs}` : ""}`,
    { signal: input?.signal },
  );
  return data.fees;
}

export async function fetchCateringFlow(
  timeRange?: string,
): Promise<BackendFlowTotals> {
  const qs = timeRange ? `?timeRange=${timeRange}` : "";
  const data = await apiGet<{ flow: BackendFlowTotals }>(
    `/api/rusty/catering/flow${qs}`,
  );
  return data.flow;
}

export async function fetchCateringValidation(
  timeRange?: string,
): Promise<BackendValidationRow[]> {
  const qs = timeRange ? `?timeRange=${timeRange}` : "";
  const data = await apiGet<{ validation: BackendValidationRow[] }>(
    `/api/rusty/catering/validation${qs}`,
  );
  return data.validation;
}

export interface CateringDeliveryPin {
  id: number;
  name: string;
  address: string;
  lat: number;
  lng: number;
  totalOrders: number;
  totalRevenue: number;
}

/**
 * Fetch geocoded delivery customer locations for the selected time range.
 */
export async function fetchCateringGeocoded(
  timeRange?: string,
): Promise<CateringDeliveryPin[]> {
  const qs = timeRange ? `?timeRange=${timeRange}` : "";
  const data = await apiGet<{ deliveries: CateringDeliveryPin[] }>(
    `/api/rusty/catering/geocoded${qs}`,
  );
  return data.deliveries;
}

export interface BackendCohortRow {
  month: string;
  cohortSize: number;
  retention: (number | null)[];
}

/** Fetch 12-month rolling cohort retention from the backend. */
export async function fetchCateringCohorts(): Promise<BackendCohortRow[]> {
  const data = await apiGet<{ cohorts: BackendCohortRow[] }>(
    "/api/rusty/catering/cohorts",
  );
  return data.cohorts;
}

// ── Mappers ──────────────────────────────────────────────────────────────────

export function mapBackendCustomer(b: BackendCustomer): CateringCustomer {
  return {
    id: String(b.id),
    name: b.customer_name ?? "Unknown",
    type: b.customer_type,
    firstOrderDate: b.first_order_date ?? "",
    lastOrderDate: b.last_order_date ?? "",
    totalOrders: b.total_orders,
    ltv: b.total_revenue,
    avgOrderValue: b.avg_order_value,
    daysSinceLastOrder: b.days_since_last_order ?? 0,
    orderFrequencyDays: b.order_frequency_days ?? 0,
    deliveryAddress: b.delivery_address ?? "",
    lat: 0,
    lng: 0,
    distanceMiles: 0,
    tags: b.tags as CateringCustomer["tags"],
    category: b.category as CateringCustomer["category"],
    churnScore: b.churn_score,
    email: b.is_ezcater_masked ? undefined : (b.customer_email ?? undefined),
    phone: b.customer_phone ?? undefined,
    companyName: b.company_name ?? undefined,
  };
}

export function mapBackendKpis(k: BackendKpiRow): CateringKPI[] {
  return [
    {
      label: "Total Revenue",
      value: k.total_revenue,
      format: "currency",
      icon: "ri-money-dollar-circle-line",
    },
    {
      label: "Total Orders",
      value: k.total_orders,
      format: "number",
      icon: "ri-shopping-bag-3-line",
    },
    {
      label: "Avg Order Value",
      value: k.avg_order_value,
      format: "currency",
      icon: "ri-price-tag-3-line",
    },
    {
      label: "Unique Customers",
      value: k.unique_customers,
      format: "number",
      icon: "ri-user-line",
    },
    {
      label: "Repeat Rate",
      value: k.repeat_rate * 100,
      format: "percent",
      icon: "ri-repeat-line",
    },
    {
      label: "High Churn Risk",
      value: k.high_churn_count,
      format: "number",
      icon: "ri-alarm-warning-line",
    },
  ];
}
