const DUNN_CHECKS_TABLE = "gcp_bronze.plum_checks_latest";
const DUNN_ITEMS_TABLE = "gcp_bronze.plum_items_latest";

function ymd(value: string, field: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${field} must be a valid calendar date`);
  }
  return value;
}

export function buildDunnItemCheckReconciliationQuery(input: {
  startDate: string;
  endDate: string;
}): string {
  const startDate = ymd(input.startDate, "startDate");
  const endDate = ymd(input.endDate, "endDate");
  if (startDate > endDate) {
    throw new Error("startDate must be on or before endDate");
  }

  return `
WITH closed_checks AS (
  SELECT
    restaurant,
    source_key,
    site_id,
    busi_date,
    check_num,
    order_num,
    COALESCE(net_sales, 0) AS check_net_sales_cents
  FROM ${DUNN_CHECKS_TABLE}
  WHERE restaurant = 'dunn_brothers'
    AND check_status = 'Closed'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
),
item_values AS (
  SELECT
    restaurant,
    source_key,
    site_id,
    busi_date,
    check_num,
    order_num,
    COALESCE(amount, 0) AS amount_cents,
    JSON_EXTRACT_SCALAR(item_json, '$.ticketDiscount')
      AS ticket_discount_raw,
    JSON_EXTRACT_SCALAR(item_json, '$.itemDiscount')
      AS item_discount_raw
  FROM ${DUNN_ITEMS_TABLE}
  WHERE restaurant = 'dunn_brothers'
    AND check_status = 'Closed'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
),
items_per_check AS (
  SELECT
    restaurant,
    source_key,
    site_id,
    busi_date,
    check_num,
    order_num,
    COUNT(*) AS item_rows,
    SUM(amount_cents) AS item_amount_cents,
    SUM(COALESCE(TRY_CAST(ticket_discount_raw AS bigint), 0))
      AS ticket_discount_cents,
    SUM(COALESCE(TRY_CAST(item_discount_raw AS bigint), 0))
      AS item_discount_cents,
    COUNT_IF(
      (
        ticket_discount_raw IS NOT NULL
        AND TRY_CAST(ticket_discount_raw AS bigint) IS NULL
      )
      OR (
        item_discount_raw IS NOT NULL
        AND TRY_CAST(item_discount_raw AS bigint) IS NULL
      )
    ) AS invalid_discount_rows
  FROM item_values
  GROUP BY
    restaurant,
    source_key,
    site_id,
    busi_date,
    check_num,
    order_num
),
per_check AS (
  SELECT
    checks.site_id AS raw_store_id,
    checks.busi_date AS business_date,
    checks.check_net_sales_cents,
    items.item_rows,
    COALESCE(items.item_amount_cents, 0) AS item_amount_cents,
    COALESCE(items.ticket_discount_cents, 0) AS ticket_discount_cents,
    COALESCE(items.item_discount_cents, 0) AS item_discount_cents,
    COALESCE(items.invalid_discount_rows, 0) AS invalid_discount_rows,
    CASE
      WHEN items.item_rows IS NULL THEN NULL
      ELSE items.item_amount_cents
        - items.ticket_discount_cents
        - items.item_discount_cents
    END AS adjusted_item_sales_cents
  FROM closed_checks AS checks
  LEFT JOIN items_per_check AS items
    ON items.restaurant = checks.restaurant
   AND items.source_key = checks.source_key
   AND items.site_id = checks.site_id
   AND items.busi_date = checks.busi_date
   AND items.check_num IS NOT DISTINCT FROM checks.check_num
   AND items.order_num IS NOT DISTINCT FROM checks.order_num
),
store_days AS (
  SELECT
    CASE
      WHEN TRIM(raw_store_id) = '1601' THEN '160'
      WHEN REGEXP_LIKE(LOWER(TRIM(raw_store_id)), '^new[0-9]+$') THEN
        LPAD(
          REGEXP_EXTRACT(TRIM(raw_store_id), '([0-9]+)$', 1),
          GREATEST(
            3,
            LENGTH(REGEXP_EXTRACT(TRIM(raw_store_id), '([0-9]+)$', 1))
          ),
          '0'
        )
      WHEN REGEXP_LIKE(TRIM(raw_store_id), '^[0-9]+$') THEN
        LPAD(
          TRIM(raw_store_id),
          GREATEST(3, LENGTH(TRIM(raw_store_id))),
          '0'
        )
      ELSE TRIM(raw_store_id)
    END AS store_id,
    business_date,
    COUNT(*) AS total_checks,
    COUNT_IF(item_rows IS NOT NULL) AS represented_checks,
    COUNT_IF(item_rows IS NULL) AS checks_without_items,
    COUNT_IF(check_net_sales_cents <> 0) AS nonzero_checks,
    COUNT_IF(check_net_sales_cents <> 0 AND item_rows IS NOT NULL)
      AS represented_nonzero_checks,
    COUNT_IF(check_net_sales_cents <> 0 AND item_rows IS NULL)
      AS nonzero_checks_without_items,
    COUNT_IF(check_net_sales_cents = 0 AND item_rows IS NULL)
      AS zero_sales_checks_without_items,
    SUM(COALESCE(item_rows, 0)) AS item_rows,
    COUNT_IF(
      item_rows IS NOT NULL
      AND adjusted_item_sales_cents = check_net_sales_cents
    ) AS exact_checks,
    COUNT_IF(
      item_rows IS NOT NULL
      AND (
        (
          check_net_sales_cents = 0
          AND adjusted_item_sales_cents = 0
        )
        OR (
          check_net_sales_cents <> 0
          AND ABS(
            CAST(adjusted_item_sales_cents - check_net_sales_cents AS double)
            / CAST(ABS(check_net_sales_cents) AS double)
          ) <= 0.01
        )
      )
    ) AS within_one_pct_checks,
    SUM(check_net_sales_cents) AS check_net_sales_cents,
    SUM(
      CASE
        WHEN item_rows IS NOT NULL THEN check_net_sales_cents
        ELSE 0
      END
    ) AS represented_check_net_sales_cents,
    SUM(item_amount_cents) AS item_amount_cents,
    SUM(ticket_discount_cents) AS ticket_discount_cents,
    SUM(item_discount_cents) AS item_discount_cents,
    SUM(COALESCE(adjusted_item_sales_cents, 0))
      AS adjusted_item_sales_cents,
    SUM(
      CASE
        WHEN item_rows IS NOT NULL
          THEN adjusted_item_sales_cents - check_net_sales_cents
        ELSE 0
      END
    ) AS difference_cents,
    SUM(
      CASE
        WHEN item_rows IS NOT NULL
          THEN ABS(adjusted_item_sales_cents - check_net_sales_cents)
        ELSE 0
      END
    ) AS absolute_difference_cents,
    SUM(invalid_discount_rows) AS invalid_discount_rows
  FROM per_check
  GROUP BY
    CASE
      WHEN TRIM(raw_store_id) = '1601' THEN '160'
      WHEN REGEXP_LIKE(LOWER(TRIM(raw_store_id)), '^new[0-9]+$') THEN
        LPAD(
          REGEXP_EXTRACT(TRIM(raw_store_id), '([0-9]+)$', 1),
          GREATEST(
            3,
            LENGTH(REGEXP_EXTRACT(TRIM(raw_store_id), '([0-9]+)$', 1))
          ),
          '0'
        )
      WHEN REGEXP_LIKE(TRIM(raw_store_id), '^[0-9]+$') THEN
        LPAD(
          TRIM(raw_store_id),
          GREATEST(3, LENGTH(TRIM(raw_store_id))),
          '0'
        )
      ELSE TRIM(raw_store_id)
    END,
    business_date
)
SELECT
  store_id,
  CAST(business_date AS varchar) AS business_date,
  CAST(total_checks AS varchar) AS total_checks,
  CAST(represented_checks AS varchar) AS represented_checks,
  CAST(checks_without_items AS varchar) AS checks_without_items,
  CAST(nonzero_checks AS varchar) AS nonzero_checks,
  CAST(represented_nonzero_checks AS varchar)
    AS represented_nonzero_checks,
  CAST(nonzero_checks_without_items AS varchar)
    AS nonzero_checks_without_items,
  CAST(zero_sales_checks_without_items AS varchar)
    AS zero_sales_checks_without_items,
  CAST(item_rows AS varchar) AS item_rows,
  CAST(exact_checks AS varchar) AS exact_checks,
  CAST(within_one_pct_checks AS varchar) AS within_one_pct_checks,
  CAST(check_net_sales_cents AS varchar) AS check_net_sales_cents,
  CAST(represented_check_net_sales_cents AS varchar)
    AS represented_check_net_sales_cents,
  CAST(item_amount_cents AS varchar) AS item_amount_cents,
  CAST(ticket_discount_cents AS varchar) AS ticket_discount_cents,
  CAST(item_discount_cents AS varchar) AS item_discount_cents,
  CAST(adjusted_item_sales_cents AS varchar) AS adjusted_item_sales_cents,
  CAST(difference_cents AS varchar) AS difference_cents,
  CAST(absolute_difference_cents AS varchar) AS absolute_difference_cents,
  CAST(invalid_discount_rows AS varchar) AS invalid_discount_rows
FROM store_days
ORDER BY business_date, store_id
  `.trim();
}

export const dunnItemCheckReconciliationQueryTestUtils = {
  checksTable: DUNN_CHECKS_TABLE,
  itemsTable: DUNN_ITEMS_TABLE,
};
