/**
 * Athena SQL builders for the Dunn Brothers combined checks table.
 *
 * Table: gcp_bronze.dunn_checks_combined_latest
 *
 * IMPORTANT:
 *  - `restaurant = 'dunn_brothers'` on every query.
 *  - Sales columns are in cents — we convert to dollars in the service layer.
 *  - `store_id` is a 3-digit string; we compare via try_cast to integer.
 */

const TABLE = "gcp_bronze.dunn_checks_combined_latest";

// ── helpers ─────────────────────────────────────────────────────────────────

function storeFilter(storeIds?: number[]): string {
  if (!storeIds || storeIds.length === 0) return "";
  const list = storeIds.join(",");
  return `AND TRY_CAST(store_id AS INTEGER) IN (${list})`;
}

// ── queries ─────────────────────────────────────────────────────────────────

/**
 * Daily aggregated totals for a date range (optionally filtered by stores).
 * Returns one row per busi_date with summed sales, tax, guest count, etc.
 */
export function dailyTotalsSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  return `
SELECT
  busi_date,
  COUNT(*)                          AS check_count,
  COALESCE(SUM(guest_count), 0)     AS guest_count,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)     AS taxes_cents,
  COALESCE(SUM(total_cents), 0)     AS total_cents,
  COALESCE(SUM(tips_cents), 0)      AS tips_cents,
  COALESCE(SUM(discounts_cents), 0) AS discounts_cents
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY busi_date
ORDER BY busi_date ASC
  `.trim();
}

/**
 * Store-level daily totals — one row per store per day.
 * Used for leaderboards and per-store breakdowns.
 */
export function storeDailyTotalsSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  return `
SELECT
  store_id,
  TRY_CAST(store_id AS INTEGER) AS store_id_num,
  store_name,
  busi_date,
  COUNT(*)                          AS check_count,
  COALESCE(SUM(guest_count), 0)     AS guest_count,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)     AS taxes_cents,
  COALESCE(SUM(total_cents), 0)     AS total_cents,
  COALESCE(SUM(tips_cents), 0)      AS tips_cents,
  COALESCE(SUM(discounts_cents), 0) AS discounts_cents
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY store_id, TRY_CAST(store_id AS INTEGER), store_name, busi_date
ORDER BY busi_date ASC, store_id ASC
  `.trim();
}

/**
 * Period-level totals (single summary row across a date range).
 * Useful for KPIs and time-horizon rows (PTD, QTD, YTD).
 */
export function periodTotalsSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  return `
SELECT
  COUNT(*)                          AS check_count,
  COALESCE(SUM(guest_count), 0)     AS guest_count,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)     AS taxes_cents,
  COALESCE(SUM(total_cents), 0)     AS total_cents,
  COALESCE(SUM(tips_cents), 0)      AS tips_cents,
  COALESCE(SUM(discounts_cents), 0) AS discounts_cents
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
  `.trim();
}

/**
 * Store-level period totals (one row per store for a date range).
 * Used for leaderboard ranking.
 */
export function storePeriodTotalsSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  return `
SELECT
  store_id,
  TRY_CAST(store_id AS INTEGER) AS store_id_num,
  store_name,
  COUNT(*)                          AS check_count,
  COALESCE(SUM(guest_count), 0)     AS guest_count,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)     AS taxes_cents,
  COALESCE(SUM(total_cents), 0)     AS total_cents
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY store_id, TRY_CAST(store_id AS INTEGER), store_name
ORDER BY net_sales_cents DESC
  `.trim();
}

/**
 * Sales breakdown by order_type (Dine-In, Togo, Catering, etc.)
 * for the SalesChannelChart donut.
 */
export function salesByChannelSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  return `
SELECT
  COALESCE(order_type, 'Unknown')      AS order_type,
  COUNT(*)                              AS check_count,
  COALESCE(SUM(net_sales_cents), 0)     AS net_sales_cents
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY COALESCE(order_type, 'Unknown')
ORDER BY net_sales_cents DESC
  `.trim();
}

/**
 * Segment breakdown by order_type with full metrics.
 * Used for the SegmentTable — returns sales, check_count, avg check per channel.
 */
export function segmentByChannelSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  return `
SELECT
  COALESCE(order_type, 'Unknown')       AS order_type,
  COUNT(*)                               AS check_count,
  COALESCE(SUM(guest_count), 0)          AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)      AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents), 0)    AS gross_sales_cents
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY COALESCE(order_type, 'Unknown')
ORDER BY net_sales_cents DESC
  `.trim();
}

/**
 * Distinct stores that have data in a date range.
 */
export function distinctStoresSql(opts: {
  startDate: string;
  endDate: string;
}): string {
  return `
SELECT DISTINCT
  store_id,
  TRY_CAST(store_id AS INTEGER) AS store_id_num,
  store_name
FROM ${TABLE}
WHERE restaurant = 'dunn_brothers'
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
ORDER BY store_id ASC
  `.trim();
}
