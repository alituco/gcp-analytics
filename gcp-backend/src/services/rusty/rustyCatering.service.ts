import { pool } from "../../config/db";

export type RustyCateringTimeRange = "1M" | "3M" | "6M" | "1Y";
export type RustyCateringCustomerType = "all" | "corporate" | "individual";
export const DEFAULT_RUSTY_CATERING_AS_OF = "2026-03-07";

export interface RustyCateringCustomer {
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

export interface RustyCateringKpis {
  total_revenue: number;
  total_orders: number;
  avg_order_value: number;
  unique_customers: number;
  repeat_customers: number;
  repeat_rate: number;
  high_churn_count: number;
}

export interface RustyCateringFeeRow {
  fee_type: string;
  total_amount: number;
  pct_of_food: number;
  order_count: number;
  avg_per_order: number;
}

export interface RustyCateringFlowTotals {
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

export interface RustyCateringValidationRow {
  store_number: string | null;
  store_name: string | null;
  ezcater_orders: number;
  olo_matched: number;
  olo_unmatched: number;
  match_rate: number;
  total_food_revenue: number;
  total_caterer_due: number;
}

export interface RustyCateringDeliveryPin {
  id: number;
  name: string;
  address: string;
  lat: number;
  lng: number;
  totalOrders: number;
  totalRevenue: number;
}

interface RowsObject {
  [key: string]: unknown;
}

const STATUS_COMPLETED = "Completed";
const STATUS_FOOD_DELIVERED = "Food Delivered";
const OLO_STATUS_CLOSED = "Closed";

const geocodeCache = new Map<string, { lat: number; lng: number } | null>();

function storeIdsParam(storeIds?: number[]): number[] | null {
  if (!storeIds || storeIds.length === 0) return null;
  return [...new Set(storeIds.filter((n) => Number.isFinite(n) && n > 0))];
}

function toFiniteNumber(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toInteger(value: unknown): number {
  return Math.trunc(toFiniteNumber(value));
}

function toNullableInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return Math.trunc(toFiniteNumber(value));
}

function toNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 ? s : null;
}

function toBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return value.toLowerCase() === "true" || value === "1";
  }
  if (typeof value === "number") return value !== 0;
  return false;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function shiftYmdDays(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map((part) => Number(part));
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function rangeDays(timeRange: RustyCateringTimeRange): number {
  switch (timeRange) {
    case "1M":
      return 30;
    case "3M":
      return 90;
    case "6M":
      return 180;
    case "1Y":
      return 365;
    default:
      return 90;
  }
}

async function getCateringAnchorDateYmd(): Promise<string> {
  return DEFAULT_RUSTY_CATERING_AS_OF;
}

function windowForRange(
  anchorYmd: string,
  timeRange: RustyCateringTimeRange,
): {
  startDate: string;
  endDate: string;
} {
  return {
    startDate: shiftYmdDays(anchorYmd, -rangeDays(timeRange)),
    endDate: anchorYmd,
  };
}

export async function getRustyCateringCustomers(input: {
  timeRange: RustyCateringTimeRange;
  customerType: RustyCateringCustomerType;
  asOf?: string;
}): Promise<RustyCateringCustomer[]> {
  const anchorYmd = input.asOf ?? (await getCateringAnchorDateYmd());
  const { startDate, endDate } = windowForRange(anchorYmd, input.timeRange);

  const sql = `
SELECT
  c.id,
  c.customer_email,
  c.customer_phone,
  c.customer_name,
  c.is_ezcater_masked,
  c.first_order_date::text AS first_order_date,
  c.last_order_date::text AS last_order_date,
  c.total_orders,
  c.total_revenue,
  c.avg_order_value,
  CASE
    WHEN c.last_order_date IS NULL THEN NULL
    ELSE GREATEST(0, ($4::date - c.last_order_date))
  END::int AS days_since_last_order,
  c.order_frequency_days,
  c.delivery_address,
  c.customer_type,
  CASE
    WHEN c.churn_score <= 1 THEN c.churn_score * 100
    ELSE c.churn_score
  END AS churn_score,
  c.category,
  c.tags,
  CASE
    WHEN c.customer_type = 'corporate' THEN lkp.company_name
    ELSE NULL
  END AS company_name
FROM public.catering_customers c
LEFT JOIN LATERAL (
  SELECT NULLIF(btrim(COALESCE(ez.location_name, '')), '') AS company_name
  FROM public.catering_ezcater_orders_clean_v ez
  WHERE NULLIF(btrim(COALESCE(ez.location_name, '')), '') IS NOT NULL
    AND btrim(COALESCE(ez.street_address, '')) <> ''
    AND c.customer_type = 'corporate'
    AND c.delivery_address IS NOT NULL
    AND (
      position(lower(btrim(ez.street_address)) IN lower(c.delivery_address)) > 0
      OR position(lower(btrim(ez.city)) IN lower(c.delivery_address)) > 0
    )
  ORDER BY ez.food_total DESC
  LIMIT 1
) lkp ON true
WHERE c.last_order_date BETWEEN $1::date AND $2::date
  AND ($3::text = 'all' OR c.customer_type = $3::text)
ORDER BY c.total_revenue DESC, c.id ASC
  `.trim();

  const { rows } = await pool.query(sql, [
    startDate,
    endDate,
    input.customerType,
    anchorYmd,
  ]);

  return (rows as RowsObject[]).map((row) => {
    const rawType = String(row.customer_type ?? "").toLowerCase();
    const customerType =
      rawType === "corporate" ? "corporate" : ("individual" as const);

    const tagsRaw = Array.isArray(row.tags) ? row.tags : [];
    const tags = tagsRaw
      .map((tag) => (typeof tag === "string" ? tag.trim() : ""))
      .filter((tag) => tag.length > 0);

    return {
      id: toInteger(row.id),
      customer_email: toNullableString(row.customer_email),
      customer_phone: toNullableString(row.customer_phone),
      customer_name: toNullableString(row.customer_name),
      is_ezcater_masked: toBoolean(row.is_ezcater_masked),
      first_order_date: toNullableString(row.first_order_date),
      last_order_date: toNullableString(row.last_order_date),
      total_orders: toInteger(row.total_orders),
      total_revenue: round2(toFiniteNumber(row.total_revenue)),
      avg_order_value: round2(toFiniteNumber(row.avg_order_value)),
      days_since_last_order: toNullableInteger(row.days_since_last_order),
      order_frequency_days: toNullableInteger(row.order_frequency_days),
      delivery_address: toNullableString(row.delivery_address),
      customer_type: customerType,
      churn_score: round2(toFiniteNumber(row.churn_score)),
      category: String(row.category ?? "first_time"),
      tags,
      company_name: toNullableString(row.company_name),
    };
  });
}

export async function getRustyCateringKpis(input: {
  timeRange: RustyCateringTimeRange;
  customerType: RustyCateringCustomerType;
  asOf?: string;
}): Promise<RustyCateringKpis> {
  const anchorYmd = input.asOf ?? (await getCateringAnchorDateYmd());
  const { startDate, endDate } = windowForRange(anchorYmd, input.timeRange);

  const sql = `
WITH filtered AS (
  SELECT
    c.total_orders,
    c.total_revenue,
    CASE
      WHEN c.churn_score <= 1 THEN c.churn_score * 100
      ELSE c.churn_score
    END AS churn_pct
  FROM public.catering_customers c
  WHERE c.last_order_date BETWEEN $1::date AND $2::date
    AND ($3::text = 'all' OR c.customer_type = $3::text)
)
SELECT
  COALESCE(SUM(total_revenue), 0)::numeric AS total_revenue,
  COALESCE(SUM(total_orders), 0)::int AS total_orders,
  CASE
    WHEN COALESCE(SUM(total_orders), 0) > 0
      THEN (COALESCE(SUM(total_revenue), 0) / COALESCE(SUM(total_orders), 1))::numeric
    ELSE 0::numeric
  END AS avg_order_value,
  COUNT(*)::int AS unique_customers,
  COUNT(*) FILTER (WHERE total_orders > 1)::int AS repeat_customers,
  CASE
    WHEN COUNT(*) > 0
      THEN (COUNT(*) FILTER (WHERE total_orders > 1)::numeric / COUNT(*)::numeric)
    ELSE 0::numeric
  END AS repeat_rate,
  COUNT(*) FILTER (WHERE churn_pct >= 70)::int AS high_churn_count
FROM filtered
  `.trim();

  const { rows } = await pool.query(sql, [
    startDate,
    endDate,
    input.customerType,
  ]);
  const row = (rows[0] ?? {}) as RowsObject;

  return {
    total_revenue: round2(toFiniteNumber(row.total_revenue)),
    total_orders: toInteger(row.total_orders),
    avg_order_value: round2(toFiniteNumber(row.avg_order_value)),
    unique_customers: toInteger(row.unique_customers),
    repeat_customers: toInteger(row.repeat_customers),
    repeat_rate: round4(toFiniteNumber(row.repeat_rate)),
    high_churn_count: toInteger(row.high_churn_count),
  };
}

export async function getRustyCateringFees(input?: {
  storeIds?: number[];
  asOf?: string;
  timeRange?: RustyCateringTimeRange;
}): Promise<RustyCateringFeeRow[]> {
  const scopedStoreIds = storeIdsParam(input?.storeIds);
  const asOf = input?.asOf ?? DEFAULT_RUSTY_CATERING_AS_OF;
  const { startDate } = windowForRange(asOf, input?.timeRange ?? "3M");
  const sql = `
WITH ez AS (
  SELECT
    ez.food_total,
    ez.commission,
    ez.delivery_fee,
    ez.payment_transaction_fee,
    ez.external_integration_fee,
    ez.misc_fees,
    ez.rewards,
    ez.marketplace_fees_tax
  FROM public.catering_ezcater_orders_clean_v ez
  WHERE ez.status IN ($2::text, $3::text)
    AND ($1::int[] IS NULL OR ez.store_id_num = ANY($1::int[]))
    AND ez.event_date BETWEEN $5::date AND $4::date
),
base AS (
  SELECT
    COALESCE(SUM(food_total), 0)::numeric AS food_total,
    COUNT(*)::int AS order_count
  FROM ez
),
fee_rows AS (
  SELECT 'Commission'::text AS fee_type, ABS(COALESCE(SUM(commission), 0))::numeric AS total_amount FROM ez
  UNION ALL
  SELECT 'Delivery Fee', ABS(COALESCE(SUM(delivery_fee), 0)) FROM ez
  UNION ALL
  SELECT 'Payment Transaction Fee', ABS(COALESCE(SUM(payment_transaction_fee), 0)) FROM ez
  UNION ALL
  SELECT 'External Integration Fee', ABS(COALESCE(SUM(external_integration_fee), 0)) FROM ez
  UNION ALL
  SELECT 'Misc Fees', ABS(COALESCE(SUM(misc_fees), 0)) FROM ez
  UNION ALL
  SELECT 'Rewards', ABS(COALESCE(SUM(rewards), 0)) FROM ez
  UNION ALL
  SELECT 'Marketplace Fees Tax', ABS(COALESCE(SUM(marketplace_fees_tax), 0)) FROM ez
)
SELECT
  f.fee_type,
  f.total_amount::numeric AS total_amount,
  CASE
    WHEN b.food_total > 0 THEN ((f.total_amount / b.food_total) * 100)::numeric
    ELSE 0::numeric
  END AS pct_of_food,
  b.order_count,
  CASE
    WHEN b.order_count > 0 THEN (f.total_amount / b.order_count)::numeric
    ELSE 0::numeric
  END AS avg_per_order
FROM fee_rows f
CROSS JOIN base b
WHERE f.total_amount > 0
ORDER BY f.total_amount DESC
  `.trim();

  const { rows } = await pool.query(sql, [
    scopedStoreIds,
    STATUS_COMPLETED,
    STATUS_FOOD_DELIVERED,
    asOf,
    startDate,
  ]);

  return (rows as RowsObject[]).map((row) => ({
    fee_type: String(row.fee_type ?? "Unknown"),
    total_amount: round2(toFiniteNumber(row.total_amount)),
    pct_of_food: round2(toFiniteNumber(row.pct_of_food)),
    order_count: toInteger(row.order_count),
    avg_per_order: round2(toFiniteNumber(row.avg_per_order)),
  }));
}

export async function getRustyCateringFlow(input?: {
  storeIds?: number[];
  asOf?: string;
  timeRange?: RustyCateringTimeRange;
}): Promise<RustyCateringFlowTotals> {
  const scopedStoreIds = storeIdsParam(input?.storeIds);
  const asOf = input?.asOf ?? DEFAULT_RUSTY_CATERING_AS_OF;
  const { startDate } = windowForRange(asOf, input?.timeRange ?? "3M");

  const sql = `
WITH ez AS (
  SELECT *
  FROM public.catering_ezcater_orders_clean_v ez
  WHERE ez.status IN ($2::text, $3::text)
    AND ($1::int[] IS NULL OR ez.store_id_num = ANY($1::int[]))
    AND ez.event_date BETWEEN $6::date AND $5::date
),
olo AS (
  SELECT *
  FROM public.catering_olo_orders o
  WHERE o.status = $4::text
    AND btrim(COALESCE(o.ezcater_order_ref, '')) <> ''
    AND o.time_placed::date BETWEEN $6::date AND $5::date
),
website_olo AS (
  SELECT *
  FROM public.catering_olo_orders o
  WHERE o.status = $4::text
    AND btrim(COALESCE(o.ezcater_order_ref, '')) = ''
    AND o.time_placed::date BETWEEN $6::date AND $5::date
),
matched AS (
  SELECT COUNT(DISTINCT ez.order_number)::int AS matched_order_count
  FROM ez
  JOIN olo
    ON btrim(olo.ezcater_order_ref) = btrim(ez.order_number)
),
ez_totals AS (
  SELECT
    COALESCE(SUM(ez.food_total), 0)::numeric AS ezcater_food_total,
    ABS(COALESCE(SUM(ez.commission), 0))::numeric AS ezcater_commission,
    ABS(COALESCE(SUM(ez.delivery_fee), 0))::numeric AS ezcater_delivery_fee,
    ABS(COALESCE(SUM(ez.payment_transaction_fee), 0))::numeric AS ezcater_payment_txn_fee,
    ABS(COALESCE(SUM(ez.misc_fees), 0))::numeric AS ezcater_misc_fees,
    ABS(COALESCE(SUM(ez.rewards), 0))::numeric AS ezcater_rewards,
    ABS(COALESCE(SUM(ez.marketplace_fees_tax), 0))::numeric AS ezcater_marketplace_fees_tax,
    COALESCE(SUM(ez.caterer_total_due), 0)::numeric AS ezcater_caterer_total_due,
    COUNT(*)::int AS ezcater_order_count
  FROM ez
),
olo_totals AS (
  SELECT
    COALESCE(SUM(olo.subtotal), 0)::numeric AS olo_subtotal,
    COALESCE(SUM(olo.tax), 0)::numeric AS olo_tax,
    COALESCE(SUM(olo.tip), 0)::numeric AS olo_tip,
    COALESCE(SUM(olo.delivery_fee), 0)::numeric AS olo_delivery_fee,
    COALESCE(SUM(olo.total), 0)::numeric AS olo_total,
    COUNT(*)::int AS olo_order_count
  FROM olo
),
matched_olo_totals AS (
  SELECT
    COALESCE(SUM(o.subtotal), 0)::numeric AS matched_olo_subtotal,
    COALESCE(SUM(o.tax), 0)::numeric AS matched_olo_tax,
    COALESCE(SUM(o.tip), 0)::numeric AS matched_olo_tip,
    COALESCE(SUM(o.delivery_fee), 0)::numeric AS matched_olo_delivery_fee,
    COALESCE(SUM(o.total), 0)::numeric AS matched_olo_total,
    COUNT(*)::int AS matched_olo_order_count
  FROM olo o
  WHERE EXISTS (
    SELECT 1 FROM ez e WHERE btrim(e.order_number) = btrim(o.ezcater_order_ref)
  )
),
website_totals AS (
  SELECT
    COALESCE(SUM(o.subtotal), 0)::numeric AS website_subtotal,
    COALESCE(SUM(o.tax), 0)::numeric AS website_tax,
    COALESCE(SUM(o.tip), 0)::numeric AS website_tip,
    COALESCE(SUM(o.delivery_fee), 0)::numeric AS website_delivery_fee,
    COALESCE(SUM(o.total), 0)::numeric AS website_total,
    COUNT(*)::int AS website_order_count
  FROM website_olo o
)
SELECT
  ez_totals.ezcater_food_total,
  ez_totals.ezcater_commission,
  ez_totals.ezcater_delivery_fee,
  ez_totals.ezcater_payment_txn_fee,
  ez_totals.ezcater_misc_fees,
  ez_totals.ezcater_rewards,
  ez_totals.ezcater_marketplace_fees_tax,
  ez_totals.ezcater_caterer_total_due,
  olo_totals.olo_subtotal,
  olo_totals.olo_tax,
  olo_totals.olo_tip,
  olo_totals.olo_delivery_fee,
  olo_totals.olo_total,
  ez_totals.ezcater_order_count,
  olo_totals.olo_order_count,
  matched.matched_order_count,
  matched_olo_totals.matched_olo_subtotal,
  matched_olo_totals.matched_olo_tax,
  matched_olo_totals.matched_olo_tip,
  matched_olo_totals.matched_olo_delivery_fee,
  matched_olo_totals.matched_olo_total,
  matched_olo_totals.matched_olo_order_count,
  website_totals.website_subtotal,
  website_totals.website_tax,
  website_totals.website_tip,
  website_totals.website_delivery_fee,
  website_totals.website_total,
  website_totals.website_order_count
FROM ez_totals, olo_totals, matched, matched_olo_totals, website_totals
  `.trim();

  const { rows } = await pool.query(sql, [
    scopedStoreIds,
    STATUS_COMPLETED,
    STATUS_FOOD_DELIVERED,
    OLO_STATUS_CLOSED,
    asOf,
    startDate,
  ]);
  const row = (rows[0] ?? {}) as RowsObject;

  return {
    ezcater_food_total: round2(toFiniteNumber(row.ezcater_food_total)),
    ezcater_commission: round2(toFiniteNumber(row.ezcater_commission)),
    ezcater_delivery_fee: round2(toFiniteNumber(row.ezcater_delivery_fee)),
    ezcater_payment_txn_fee: round2(
      toFiniteNumber(row.ezcater_payment_txn_fee),
    ),
    ezcater_misc_fees: round2(toFiniteNumber(row.ezcater_misc_fees)),
    ezcater_rewards: round2(toFiniteNumber(row.ezcater_rewards)),
    ezcater_marketplace_fees_tax: round2(
      toFiniteNumber(row.ezcater_marketplace_fees_tax),
    ),
    ezcater_caterer_total_due: round2(
      toFiniteNumber(row.ezcater_caterer_total_due),
    ),
    olo_subtotal: round2(toFiniteNumber(row.olo_subtotal)),
    olo_tax: round2(toFiniteNumber(row.olo_tax)),
    olo_tip: round2(toFiniteNumber(row.olo_tip)),
    olo_delivery_fee: round2(toFiniteNumber(row.olo_delivery_fee)),
    olo_total: round2(toFiniteNumber(row.olo_total)),
    ezcater_order_count: toInteger(row.ezcater_order_count),
    olo_order_count: toInteger(row.olo_order_count),
    matched_order_count: toInteger(row.matched_order_count),
    matched_olo_subtotal: round2(toFiniteNumber(row.matched_olo_subtotal)),
    matched_olo_tax: round2(toFiniteNumber(row.matched_olo_tax)),
    matched_olo_tip: round2(toFiniteNumber(row.matched_olo_tip)),
    matched_olo_delivery_fee: round2(
      toFiniteNumber(row.matched_olo_delivery_fee),
    ),
    matched_olo_total: round2(toFiniteNumber(row.matched_olo_total)),
    matched_olo_order_count: toInteger(row.matched_olo_order_count),
    website_subtotal: round2(toFiniteNumber(row.website_subtotal)),
    website_tax: round2(toFiniteNumber(row.website_tax)),
    website_tip: round2(toFiniteNumber(row.website_tip)),
    website_delivery_fee: round2(toFiniteNumber(row.website_delivery_fee)),
    website_total: round2(toFiniteNumber(row.website_total)),
    website_order_count: toInteger(row.website_order_count),
  };
}

export async function getRustyCateringValidation(input?: {
  storeIds?: number[];
  asOf?: string;
  timeRange?: RustyCateringTimeRange;
}): Promise<RustyCateringValidationRow[]> {
  const scopedStoreIds = storeIdsParam(input?.storeIds);
  const asOf = input?.asOf ?? DEFAULT_RUSTY_CATERING_AS_OF;
  const { startDate } = windowForRange(asOf, input?.timeRange ?? "3M");
  const sql = `
WITH ez AS (
  SELECT
    ez.order_number,
    ez.store_number_norm,
    ez.store_id_num,
    ez.store_name,
    ez.food_total,
    ez.caterer_total_due
  FROM public.catering_ezcater_orders_clean_v ez
  WHERE ez.status IN ($2::text, $3::text)
    AND ($1::int[] IS NULL OR ez.store_id_num = ANY($1::int[]))
    AND ez.event_date BETWEEN $6::date AND $5::date
),
olo_ref AS (
  SELECT DISTINCT btrim(o.ezcater_order_ref) AS order_number
  FROM public.catering_olo_orders o
  WHERE o.status = $4::text
    AND btrim(COALESCE(o.ezcater_order_ref, '')) <> ''
    AND o.time_placed::date BETWEEN $6::date AND $5::date
)
SELECT
  ez.store_number_norm AS store_number,
  COALESCE(st.display_name, MAX(ez.store_name)) AS store_name,
  COUNT(*)::int AS ezcater_orders,
  COUNT(*) FILTER (WHERE o.order_number IS NOT NULL)::int AS olo_matched,
  COUNT(*) FILTER (WHERE o.order_number IS NULL)::int AS olo_unmatched,
  CASE
    WHEN COUNT(*) > 0
      THEN ROUND((COUNT(*) FILTER (WHERE o.order_number IS NOT NULL)::numeric / COUNT(*)::numeric) * 100, 1)
    ELSE 0::numeric
  END AS match_rate,
  COALESCE(SUM(ez.food_total), 0)::numeric AS total_food_revenue,
  COALESCE(SUM(ez.caterer_total_due), 0)::numeric AS total_caterer_due
FROM ez
LEFT JOIN olo_ref o
  ON o.order_number = btrim(ez.order_number)
LEFT JOIN public.stores st
  ON st.brand_key = 'rusty_taco'
 AND st.store_key = ez.store_number_norm
GROUP BY ez.store_number_norm, st.display_name
ORDER BY ezcater_orders DESC, store_name ASC
  `.trim();

  const { rows } = await pool.query(sql, [
    scopedStoreIds,
    STATUS_COMPLETED,
    STATUS_FOOD_DELIVERED,
    OLO_STATUS_CLOSED,
    asOf,
    startDate,
  ]);

  return (rows as RowsObject[]).map((row) => ({
    store_number: toNullableString(row.store_number),
    store_name: toNullableString(row.store_name),
    ezcater_orders: toInteger(row.ezcater_orders),
    olo_matched: toInteger(row.olo_matched),
    olo_unmatched: toInteger(row.olo_unmatched),
    match_rate: round2(toFiniteNumber(row.match_rate)),
    total_food_revenue: round2(toFiniteNumber(row.total_food_revenue)),
    total_caterer_due: round2(toFiniteNumber(row.total_caterer_due)),
  }));
}

async function geocodeAddressWithCensus(
  address: string,
): Promise<{ lat: number; lng: number } | null> {
  if (geocodeCache.has(address)) {
    return geocodeCache.get(address) ?? null;
  }

  const encodedAddress = encodeURIComponent(address);
  const url =
    "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress" +
    `?address=${encodedAddress}&benchmark=Public_AR_Current&format=json`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      geocodeCache.set(address, null);
      return null;
    }

    const payload = (await response.json()) as {
      result?: {
        addressMatches?: Array<{
          coordinates?: { x?: number; y?: number };
        }>;
      };
    };

    const firstMatch = payload?.result?.addressMatches?.[0];
    const lng = toFiniteNumber(firstMatch?.coordinates?.x);
    const lat = toFiniteNumber(firstMatch?.coordinates?.y);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      (lat === 0 && lng === 0)
    ) {
      geocodeCache.set(address, null);
      return null;
    }

    const point = { lat, lng };
    geocodeCache.set(address, point);
    return point;
  } catch {
    geocodeCache.set(address, null);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, values.length || 1));
  const results = new Array<R>(values.length);
  let cursor = 0;

  const workers = Array.from({ length: limit }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      if (index >= values.length) break;
      results[index] = await mapper(values[index], index);
    }
  });

  await Promise.all(workers);
  return results;
}

export async function getRustyCateringGeocoded(input?: {
  storeIds?: number[];
  maxAddresses?: number;
  asOf?: string;
  timeRange?: RustyCateringTimeRange;
}): Promise<RustyCateringDeliveryPin[]> {
  const scopedStoreIds = storeIdsParam(input?.storeIds);
  const maxAddresses = Math.min(Math.max(input?.maxAddresses ?? 120, 1), 250);
  const asOf = input?.asOf ?? DEFAULT_RUSTY_CATERING_AS_OF;
  const { startDate } = windowForRange(asOf, input?.timeRange ?? "3M");

  const sql = `
SELECT
  COALESCE(NULLIF(btrim(ez.location_name), ''), 'Unknown') AS name,
  btrim(ez.street_address) AS street_address,
  btrim(ez.city) AS city,
  UPPER(btrim(ez.state)) AS state,
  regexp_replace(btrim(COALESCE(ez.zip_code, '')), '\\.0$', '') AS zip_code,
  COUNT(*)::int AS total_orders,
  COALESCE(SUM(ez.food_total), 0)::numeric AS total_revenue
FROM public.catering_ezcater_orders_clean_v ez
WHERE ez.status IN ($2::text, $3::text)
  AND btrim(COALESCE(ez.street_address, '')) <> ''
  AND btrim(COALESCE(ez.city, '')) <> ''
  AND btrim(COALESCE(ez.state, '')) <> ''
  AND ($1::int[] IS NULL OR ez.store_id_num = ANY($1::int[]))
  AND ez.event_date BETWEEN $6::date AND $5::date
GROUP BY 1, 2, 3, 4, 5
ORDER BY total_revenue DESC
LIMIT $4::int
  `.trim();

  const { rows } = await pool.query(sql, [
    scopedStoreIds,
    STATUS_COMPLETED,
    STATUS_FOOD_DELIVERED,
    maxAddresses,
    asOf,
    startDate,
  ]);

  const baseRows = rows as RowsObject[];
  const geocodedRows = await mapWithConcurrency(
    baseRows,
    8,
    async (row, index) => {
      const streetAddress = String(row.street_address ?? "").trim();
      const city = String(row.city ?? "").trim();
      const state = String(row.state ?? "").trim();
      const zip = String(row.zip_code ?? "").trim();
      const fullAddress = [
        streetAddress,
        `${city}, ${state}${zip ? ` ${zip}` : ""}`,
      ]
        .filter(Boolean)
        .join(", ");

      const point = await geocodeAddressWithCensus(fullAddress);
      if (!point) return null;

      return {
        id: index + 1,
        name: String(row.name ?? "Unknown"),
        address: fullAddress,
        lat: point.lat,
        lng: point.lng,
        totalOrders: toInteger(row.total_orders),
        totalRevenue: round2(toFiniteNumber(row.total_revenue)),
      } as RustyCateringDeliveryPin;
    },
  );

  return geocodedRows.filter(
    (row): row is RustyCateringDeliveryPin => row !== null,
  );
}

// ── Cohort retention ─────────────────────────────────────────────────────────

export interface RustyCateringCohortRow {
  month: string;
  cohortSize: number;
  retention: (number | null)[];
}

/**
 * Compute 12-month rolling cohort retention from catering_customers.
 * Approximation: a customer is "retained" in month M+k if their
 * last_order_date >= the start of calendar month (cohort_month + k).
 * This is an upper bound — it counts customers who ordered any time
 * after that threshold, not strictly within that month.
 */
export async function getRustyCateringCohorts(input?: {
  asOf?: string;
}): Promise<RustyCateringCohortRow[]> {
  const asOf = input?.asOf ?? DEFAULT_RUSTY_CATERING_AS_OF;

  const sql = `
WITH cohort_base AS (
  SELECT
    date_trunc('month', c.first_order_date)::date AS cohort_month,
    c.last_order_date
  FROM public.catering_customers c
  WHERE c.first_order_date IS NOT NULL
    AND c.first_order_date >= date_trunc('month', $1::date - INTERVAL '11 months')
    AND c.first_order_date <= $1::date
),
retention_matrix AS (
  SELECT
    cb.cohort_month,
    mi                    AS month_offset,
    COUNT(*)              AS cohort_size,
    COUNT(*) FILTER (
      WHERE cb.last_order_date >=
        (cb.cohort_month + (mi || ' months')::interval)::date
    )                     AS retained_count
  FROM cohort_base cb
  CROSS JOIN generate_series(0, 11) AS mi
  GROUP BY cb.cohort_month, mi
)
SELECT
  TO_CHAR(cohort_month, 'Mon ''YY')            AS month,
  MAX(CASE WHEN month_offset = 0 THEN cohort_size ELSE 0 END) AS cohort_size,
  json_agg(
    CASE
      WHEN month_offset = 0 THEN 100.0
      WHEN (cohort_month + (month_offset || ' months')::interval)::date
             > date_trunc('month', $1::date)::date THEN NULL
      ELSE ROUND((retained_count::numeric / cohort_size) * 100, 1)
    END
    ORDER BY month_offset
  ) AS retention
FROM retention_matrix
GROUP BY cohort_month
HAVING MAX(cohort_size) > 0
ORDER BY cohort_month ASC
  `.trim();

  const { rows } = await pool.query(sql, [asOf]);

  return (rows as RowsObject[]).map((row) => {
    const rawRetention = Array.isArray(row.retention)
      ? (row.retention as (number | null)[])
      : [];
    return {
      month: String(row.month ?? ""),
      cohortSize: toInteger(row.cohort_size),
      retention: rawRetention.map((v) =>
        v === null ? null : round2(toFiniteNumber(v)),
      ),
    };
  });
}
