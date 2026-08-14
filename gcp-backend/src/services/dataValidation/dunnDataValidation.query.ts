const DUNN_CHECKS_TABLE = "gcp_bronze.dunn_checks_combined_latest";
const DUNN_ITEMS_TABLE = "gcp_bronze.plum_items_latest";

const DUNN_GIFT_CARD_ITEM_NAMES = [
  "GiftCardActivate",
  "GiftCardAddValue",
  "BulkGiftCard",
] as const;

function sqlDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid Dunn validation date: ${value}`);
  }
  return value;
}

export function buildDunnDataValidationQuery(input: {
  startDate: string;
  endDate: string;
}): string {
  const startDate = sqlDate(input.startDate);
  const endDate = sqlDate(input.endDate);
  const giftCardNames = DUNN_GIFT_CARD_ITEM_NAMES.map(
    (value) => `'${value}'`,
  ).join(", ");

  return `
WITH gift_card_items AS (
  SELECT
    CASE
      WHEN regexp_like(trim(site_id), '(?i)^new[0-9]+$')
        THEN CAST(
          try_cast(regexp_extract(trim(site_id), '([0-9]+)', 1) AS integer)
          AS varchar
        )
      WHEN trim(site_id) = '1601' THEN '160'
      ELSE CAST(try_cast(site_id AS integer) AS varchar)
    END AS store_id,
    busi_date,
    trim(check_num) AS check_id,
    greatest(coalesce(sum(amount), 0), 0) AS excluded_gift_card_cents
  FROM ${DUNN_ITEMS_TABLE}
  WHERE restaurant = 'dunn_brothers'
    AND busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND lower(trim(coalesce(check_status, ''))) = 'closed'
    AND button_name IN (${giftCardNames})
  GROUP BY 1, 2, 3
),
check_rows AS (
  SELECT
    CAST(try_cast(checks.store_id AS integer) AS varchar) AS store_id,
    checks.store_name,
    checks.busi_date,
    checks.check_id,
    checks.check_status,
    checks.net_sales_cents,
    checks.source_system,
    checks.ingested_at,
    coalesce(gifts.excluded_gift_card_cents, 0)
      AS excluded_gift_card_cents
  FROM ${DUNN_CHECKS_TABLE} checks
  LEFT JOIN gift_card_items gifts
    ON gifts.store_id = CAST(try_cast(checks.store_id AS integer) AS varchar)
   AND gifts.busi_date = checks.busi_date
   AND gifts.check_id = trim(checks.check_id)
  WHERE checks.restaurant = 'dunn_brothers'
    AND checks.busi_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
    AND try_cast(checks.store_id AS integer) IS NOT NULL
)
SELECT
  store_id,
  max_by(store_name, ingested_at) AS store_name,
  CAST(busi_date AS varchar) AS business_date,
  count_if(lower(trim(coalesce(check_status, ''))) = 'closed')
    AS closed_check_count,
  coalesce(sum(
    CASE
      WHEN lower(trim(coalesce(check_status, ''))) = 'closed'
        THEN coalesce(net_sales_cents, 0)
      ELSE 0
    END
  ), 0) AS closed_sales_cents,
  coalesce(sum(
    CASE
      WHEN lower(trim(coalesce(check_status, ''))) = 'closed'
        THEN excluded_gift_card_cents
      ELSE 0
    END
  ), 0) AS excluded_gift_card_cents,
  coalesce(sum(
    CASE
      WHEN lower(trim(coalesce(check_status, ''))) = 'closed'
        THEN coalesce(net_sales_cents, 0) - excluded_gift_card_cents
      ELSE 0
    END
  ), 0) AS adjusted_closed_sales_cents,
  count_if(lower(trim(coalesce(check_status, ''))) <> 'closed')
    AS non_closed_check_count,
  coalesce(sum(
    CASE
      WHEN lower(trim(coalesce(check_status, ''))) <> 'closed'
        THEN coalesce(net_sales_cents, 0)
      ELSE 0
    END
  ), 0) AS non_closed_sales_cents,
  array_join(
    array_sort(array_distinct(array_agg(coalesce(source_system, 'unknown')))),
    ', '
  ) AS source_systems,
  CAST(max(ingested_at) AS varchar) AS latest_ingested_at
FROM check_rows
GROUP BY store_id, busi_date
ORDER BY busi_date, try_cast(store_id AS integer)
  `.trim();
}

export const dunnDataValidationQueryTestUtils = {
  checksTable: DUNN_CHECKS_TABLE,
  itemsTable: DUNN_ITEMS_TABLE,
  giftCardItemNames: DUNN_GIFT_CARD_ITEM_NAMES,
};
