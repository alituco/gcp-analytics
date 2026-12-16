import { useSharedSales } from "../sales/dashboardSources";

const BRAND_KEY = "dunn_brothers";

// Keep the legacy aggregates in exact numeric dollars. The shared view resolves
// sales and traffic independently, so no extra source filter belongs here.
export function dunnDailySourceSql(view: "daily" | "weekly"): string {
  if (!useSharedSales(BRAND_KEY, view)) return "public.dunn_daily_store_sales";
  return `(
    SELECT brand_key, store_id, business_date, trans_count,
           net_sales_cents * 0.01 AS net_sales,
           gross_sales_cents * 0.01 AS gross_sales,
           tax_cents * 0.01 AS tax
    FROM sales_history.sales_daily
    WHERE brand_key = 'dunn_brothers'
  )`;
}

// The daily dashboard uses the hourly source for dayparts and coverage.
// Each request runs under its own dashboard's switch.
export function dunnHourlySourceSql(): string {
  if (
    !useSharedSales(BRAND_KEY, "daily") &&
    !useSharedSales(BRAND_KEY, "hourly")
  )
    return "serving.fact_store_hour";
  return `(
    SELECT brand_key, store_id, business_date, hour AS hour_of_day,
           net_sales_cents, trans_count AS check_count
    FROM sales_history.sales_hourly
    WHERE brand_key = 'dunn_brothers'
  )`;
}
