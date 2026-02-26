/**
 * Athena SQL builders for the Rusty Taco combined checks table.
 *
 * Table: gcp_bronze.rusty_checks_combined_latest_normalized
 *
 * IMPORTANT:
 *  - Always filter by `yyyymm` (partition key) for cost/speed.
 *  - `restaurant = 'rusty_taco'` on every query.
 *  - Sales columns are in cents — we convert to dollars in the service layer.
 *  - Use `store_id_num` for numeric joins, `store_id` for display (zero-padded).
 */

const TABLE = "gcp_bronze.rusty_checks_combined_latest_normalized_with_aloha";

// ── helpers ─────────────────────────────────────────────────────────────────

/** Return YYYY-MM strings covering every month in [startDate, endDate]. */
export function yyyymmRange(startDate: string, endDate: string): string[] {
  const months: string[] = [];
  const [sy, sm] = startDate.split("-").map(Number);
  const [ey, em] = endDate.split("-").map(Number);

  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return months;
}

function yyyymmIn(months: string[]): string {
  return months.map((m) => `'${m}'`).join(",");
}

function storeFilter(storeIds?: number[]): string {
  if (!storeIds || storeIds.length === 0) return "";
  const list = storeIds.join(",");
  return `AND store_id_num IN (${list})`;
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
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
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
  return `
SELECT
  store_id,
  store_id_num,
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
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY store_id, store_id_num, store_name, busi_date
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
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
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
  return `
SELECT
  store_id,
  store_id_num,
  store_name,
  COUNT(*)                          AS check_count,
  COALESCE(SUM(guest_count), 0)     AS guest_count,
  COALESCE(SUM(net_sales_cents), 0) AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)     AS taxes_cents,
  COALESCE(SUM(total_cents), 0)     AS total_cents
FROM ${TABLE}
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  ${storeFilter(opts.storeIds)}
GROUP BY store_id, store_id_num, store_name
ORDER BY net_sales_cents DESC
  `.trim();
}

/**
 * Hourly distribution of checks for a date range.
 * Uses EXTRACT(HOUR FROM check_ts) since check_ts is timestamp(3).
 */
export function hourlyDistributionSql(opts: {
  startDate: string;
  endDate: string;
  storeIds?: number[];
}): string {
  const months = yyyymmRange(opts.startDate, opts.endDate);
  return `
SELECT
  EXTRACT(HOUR FROM check_ts)        AS hour,
  COUNT(*)                            AS check_count,
  COALESCE(SUM(guest_count), 0)       AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)   AS net_sales_cents
FROM ${TABLE}
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
  AND check_ts IS NOT NULL
  ${storeFilter(opts.storeIds)}
GROUP BY EXTRACT(HOUR FROM check_ts)
ORDER BY 1 ASC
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
  return `
SELECT
  COALESCE(order_type, 'Unknown')      AS order_type,
  COUNT(*)                              AS check_count,
  COALESCE(SUM(net_sales_cents), 0)     AS net_sales_cents
FROM ${TABLE}
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
  return `
SELECT
  COALESCE(order_type, 'Unknown')       AS order_type,
  COUNT(*)                               AS check_count,
  COALESCE(SUM(guest_count), 0)          AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)      AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents), 0)    AS gross_sales_cents
FROM ${TABLE}
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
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
  const months = yyyymmRange(opts.startDate, opts.endDate);
  return `
SELECT DISTINCT
  store_id,
  store_id_num,
  store_name
FROM ${TABLE}
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN (${yyyymmIn(months)})
  AND busi_date BETWEEN DATE '${opts.startDate}' AND DATE '${opts.endDate}'
ORDER BY store_id ASC
  `.trim();
}
