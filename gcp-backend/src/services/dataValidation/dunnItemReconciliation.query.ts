const DUNN_ITEMS_TABLE = "gcp_bronze.plum_items_latest";
const DUNN_CHECKS_TABLE = "gcp_silver.dunn_checks_canonical_v1";

function sqlDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid Dunn item reconciliation date: ${value}`);
  }
  return value;
}

const NORMALIZED_ITEM_STORE_ID_SQL = `
    CASE
      WHEN trim(site_id) = '1601' THEN '160'
      WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$') THEN
        CAST(
          CAST(regexp_extract(trim(site_id), '([0-9]+)$', 1) AS INTEGER)
          AS VARCHAR
        )
      WHEN regexp_like(trim(site_id), '^[0-9]+$') THEN
        CAST(CAST(trim(site_id) AS INTEGER) AS VARCHAR)
      ELSE trim(site_id)
    END
`.trim();

const NORMALIZED_CHECK_STORE_ID_SQL = `
    CASE
      WHEN regexp_like(trim(store_id), '^[0-9]+$') THEN
        CAST(CAST(trim(store_id) AS INTEGER) AS VARCHAR)
      ELSE trim(store_id)
    END
`.trim();

function arrayAmountSql(path: "voids" | "comps"): string {
  return `
    COALESCE(
      REDUCE(
        CAST(json_extract(raw_json, '$.${path}') AS ARRAY(JSON)),
        CAST(0 AS BIGINT),
        (total, entry) -> total + COALESCE(
          TRY_CAST(json_extract_scalar(entry, '$.amount') AS BIGINT),
          0
        ),
        total -> total
      ),
      0
    )
  `.trim();
}

export function buildDunnItemReconciliationQuery(input: {
  startDate: string;
  endDate: string;
}): string {
  const startDate = sqlDate(input.startDate);
  const endDate = sqlDate(input.endDate);

  return `
WITH items_by_check AS (
  SELECT
    CAST(busi_date AS DATE) AS business_date,
    ${NORMALIZED_ITEM_STORE_ID_SQL} AS store_id,
    CAST(check_num AS VARCHAR) AS item_check_id,
    COUNT(*) AS item_lines,
    SUM(COALESCE(amount, 0)) AS gross_item_sales_cents,
    SUM(
      COALESCE(
        TRY_CAST(json_extract_scalar(item_json, '$.ticketDiscount') AS BIGINT),
        0
      )
    ) AS ticket_discount_cents,
    SUM(
      COALESCE(
        TRY_CAST(json_extract_scalar(item_json, '$.itemDiscount') AS BIGINT),
        0
      )
    ) AS item_discount_cents,
    MAX(ingested_at) AS latest_item_ingested_at
  FROM ${DUNN_ITEMS_TABLE}
  WHERE restaurant = 'dunn_brothers'
    AND check_status = 'Closed'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND NULLIF(trim(CAST(check_num AS VARCHAR)), '') IS NOT NULL
  GROUP BY 1, 2, 3
),
webhook_checks AS (
  SELECT
    CAST(busi_date AS DATE) AS business_date,
    ${NORMALIZED_CHECK_STORE_ID_SQL} AS store_id,
    store_name,
    CAST(check_id AS VARCHAR) AS webhook_check_id,
    COALESCE(net_sales_cents, 0) AS check_sales_cents,
    ${arrayAmountSql("voids")} AS void_cents,
    ${arrayAmountSql("comps")} AS comp_cents,
    ingested_at AS latest_check_ingested_at
  FROM ${DUNN_CHECKS_TABLE}
  WHERE source_dataset = 'anyconnector_webhook'
    AND check_status = 'Closed'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND NULLIF(trim(CAST(check_id AS VARCHAR)), '') IS NOT NULL
),
check_comparison AS (
  SELECT
    COALESCE(checks.business_date, items.business_date) AS business_date,
    COALESCE(checks.store_id, items.store_id) AS store_id,
    checks.store_name,
    checks.webhook_check_id,
    items.item_check_id,
    COALESCE(checks.check_sales_cents, 0) AS check_sales_cents,
    COALESCE(items.item_lines, 0) AS item_lines,
    COALESCE(items.gross_item_sales_cents, 0) AS gross_item_sales_cents,
    COALESCE(items.ticket_discount_cents, 0) AS ticket_discount_cents,
    COALESCE(items.item_discount_cents, 0) AS item_discount_cents,
    CASE WHEN items.item_check_id IS NULL THEN 0 ELSE COALESCE(checks.void_cents, 0) END
      AS void_cents,
    CASE WHEN items.item_check_id IS NULL THEN 0 ELSE COALESCE(checks.comp_cents, 0) END
      AS comp_cents,
    CASE
      WHEN items.item_check_id IS NULL THEN 0
      ELSE items.gross_item_sales_cents
        - items.ticket_discount_cents
        - items.item_discount_cents
        - COALESCE(checks.void_cents, 0)
        - COALESCE(checks.comp_cents, 0)
    END AS adjusted_item_sales_cents,
    checks.latest_check_ingested_at,
    items.latest_item_ingested_at
  FROM webhook_checks AS checks
  FULL OUTER JOIN items_by_check AS items
    ON checks.business_date = items.business_date
   AND checks.store_id = items.store_id
   AND checks.webhook_check_id = items.item_check_id
)
SELECT
  CAST(business_date AS VARCHAR) AS business_date,
  store_id,
  MAX(store_name) AS store_name,
  COUNT_IF(webhook_check_id IS NOT NULL) AS webhook_checks,
  COUNT_IF(webhook_check_id IS NOT NULL AND check_sales_cents <> 0)
    AS positive_webhook_checks,
  COUNT_IF(item_check_id IS NOT NULL) AS item_checks,
  COUNT_IF(webhook_check_id IS NOT NULL AND item_check_id IS NOT NULL)
    AS matched_checks,
  COUNT_IF(
    webhook_check_id IS NOT NULL
    AND item_check_id IS NOT NULL
    AND check_sales_cents <> 0
  ) AS covered_positive_checks,
  COUNT_IF(webhook_check_id IS NOT NULL AND item_check_id IS NULL)
    AS missing_item_checks,
  COUNT_IF(
    webhook_check_id IS NOT NULL
    AND item_check_id IS NULL
    AND check_sales_cents <> 0
  ) AS missing_positive_item_checks,
  COUNT_IF(webhook_check_id IS NULL AND item_check_id IS NOT NULL)
    AS item_only_checks,
  SUM(item_lines) AS item_lines,
  SUM(check_sales_cents) AS check_sales_cents,
  SUM(
    CASE WHEN item_check_id IS NOT NULL THEN check_sales_cents ELSE 0 END
  ) AS matched_check_sales_cents,
  SUM(
    CASE WHEN item_check_id IS NULL THEN check_sales_cents ELSE 0 END
  ) AS missing_item_check_sales_cents,
  SUM(gross_item_sales_cents) AS gross_item_sales_cents,
  SUM(ticket_discount_cents) AS ticket_discount_cents,
  SUM(item_discount_cents) AS item_discount_cents,
  SUM(void_cents) AS void_cents,
  SUM(comp_cents) AS comp_cents,
  SUM(adjusted_item_sales_cents) AS adjusted_item_sales_cents,
  SUM(
    CASE WHEN webhook_check_id IS NULL THEN adjusted_item_sales_cents ELSE 0 END
  ) AS item_only_sales_cents,
  COUNT_IF(
    webhook_check_id IS NOT NULL
    AND item_check_id IS NOT NULL
    AND ABS(adjusted_item_sales_cents - check_sales_cents) <= 1
  ) AS exact_matched_checks,
  COUNT_IF(
    webhook_check_id IS NOT NULL
    AND item_check_id IS NOT NULL
    AND ABS(adjusted_item_sales_cents - check_sales_cents)
      <= GREATEST(1, ABS(check_sales_cents) * 0.01)
  ) AS within_one_pct_matched_checks,
  CAST(MAX(latest_check_ingested_at) AS VARCHAR) AS latest_check_ingested_at,
  CAST(MAX(latest_item_ingested_at) AS VARCHAR) AS latest_item_ingested_at
FROM check_comparison
GROUP BY business_date, store_id
ORDER BY business_date, TRY_CAST(store_id AS INTEGER), store_id
  `.trim();
}

export const dunnItemReconciliationQueryTestUtils = {
  checksTable: DUNN_CHECKS_TABLE,
  itemsTable: DUNN_ITEMS_TABLE,
};
