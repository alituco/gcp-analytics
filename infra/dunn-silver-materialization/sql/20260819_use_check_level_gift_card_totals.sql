-- Prefer Plum's finalized check-level gift-card totals. Item arrays can retain
-- voided gift-card lines, so they are used only as a legacy fallback. Cap both
-- sources at nonnegative check net sales because Plum can retain gift-card face
-- value on canceled or discounted checks whose net sales are lower.
CREATE OR REPLACE VIEW gcp_bronze.dunn_checks_webhook_source_v1 AS
WITH item_base AS (
  SELECT
    CASE
      WHEN trim(site_id) = '1601' THEN '160'
      WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$') THEN lpad(
        regexp_extract(trim(site_id), '([0-9]+)$', 1),
        greatest(3, length(regexp_extract(trim(site_id), '([0-9]+)$', 1))),
        '0'
      )
      WHEN regexp_like(trim(site_id), '^[0-9]+$') THEN lpad(
        CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR),
        greatest(
          3,
          length(CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR))
        ),
        '0'
      )
      ELSE trim(site_id)
    END AS store_id,
    busi_date,
    trim(COALESCE(order_num, check_num)) AS check_id,
    button_name,
    amount,
    row_number() OVER (
      PARTITION BY
        CASE
          WHEN trim(site_id) = '1601' THEN '160'
          WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$') THEN
            regexp_extract(trim(site_id), '([0-9]+)$', 1)
          ELSE CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR)
        END,
        busi_date,
        trim(COALESCE(order_num, check_num)),
        COALESCE(CAST(item_jn AS VARCHAR), unique_id, pos_id)
      ORDER BY ingested_at DESC, source_key DESC
    ) AS item_rank
  FROM gcp_bronze.plum_items_latest
  WHERE restaurant = 'dunn_brothers'
    AND busi_date BETWEEN DATE '2025-01-01' AND current_date - INTERVAL '1' DAY
),
gift_card_items AS (
  SELECT
    store_id,
    busi_date,
    check_id,
    CAST(greatest(COALESCE(sum(amount), 0), 0) AS BIGINT)
      AS excluded_gift_card_cents
  FROM item_base
  WHERE item_rank = 1
    AND button_name IN (
      'GiftCardActivate',
      'GiftCardAddValue',
      'BulkGiftCard'
    )
  GROUP BY store_id, busi_date, check_id
),
check_base AS (
  SELECT
    checks.*,
    CASE
      WHEN trim(site_id) = '1601' THEN '160'
      WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$') THEN lpad(
        regexp_extract(trim(site_id), '([0-9]+)$', 1),
        greatest(3, length(regexp_extract(trim(site_id), '([0-9]+)$', 1))),
        '0'
      )
      WHEN regexp_like(trim(site_id), '^[0-9]+$') THEN lpad(
        CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR),
        greatest(
          3,
          length(CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR))
        ),
        '0'
      )
      ELSE trim(site_id)
    END AS normalized_store_id,
    trim(COALESCE(order_num, check_num)) AS normalized_check_id,
    TRY_CAST(
      json_extract_scalar(checks.check_json, '$.giftCardIssued') AS BIGINT
    ) AS check_gift_card_issued_cents,
    TRY_CAST(
      json_extract_scalar(checks.check_json, '$.giftCardReloaded') AS BIGINT
    ) AS check_gift_card_reloaded_cents,
    (
      json_extract_scalar(checks.check_json, '$.giftCardIssued') IS NOT NULL
      OR json_extract_scalar(
        checks.check_json,
        '$.giftCardReloaded'
      ) IS NOT NULL
    ) AS has_check_gift_card_totals
  FROM gcp_bronze.plum_checks_latest AS checks
  WHERE restaurant = 'dunn_brothers'
    AND busi_date BETWEEN DATE '2025-01-01' AND current_date - INTERVAL '1' DAY
),
check_ranked AS (
  SELECT
    check_base.*,
    row_number() OVER (
      PARTITION BY normalized_store_id, busi_date, normalized_check_id
      ORDER BY ingested_at DESC, source_key DESC
    ) AS normalized_rank
  FROM check_base
  WHERE normalized_store_id IS NOT NULL
    AND trim(normalized_store_id) <> ''
    AND normalized_check_id IS NOT NULL
    AND trim(normalized_check_id) <> ''
),
selected_checks AS (
  SELECT
    checks.*,
    CASE
      WHEN checks.has_check_gift_card_totals THEN
        least(
          greatest(COALESCE(checks.check_gift_card_issued_cents, 0), 0)
            + greatest(
              COALESCE(checks.check_gift_card_reloaded_cents, 0),
              0
            ),
          greatest(COALESCE(checks.net_sales, 0), 0)
        )
      ELSE least(
        greatest(COALESCE(gifts.excluded_gift_card_cents, 0), 0),
        greatest(COALESCE(checks.net_sales, 0), 0)
      )
    END AS resolved_excluded_gift_card_sales_cents
  FROM check_ranked AS checks
  LEFT JOIN gift_card_items AS gifts
    ON gifts.store_id = checks.normalized_store_id
   AND gifts.busi_date = checks.busi_date
   AND gifts.check_id = checks.normalized_check_id
  WHERE checks.normalized_rank = 1
)
SELECT
  CAST('dunn_brothers' AS VARCHAR) AS restaurant,
  CAST('plum' AS VARCHAR) AS source_system,
  CAST('anyconnector_webhook' AS VARCHAR) AS source_dataset,
  CAST('anyconnector_webhook' AS VARCHAR) AS ingestion_mode,
  CAST(checks.normalized_store_id AS VARCHAR) AS store_id,
  CAST(NULL AS VARCHAR) AS store_name,
  checks.busi_date,
  CAST(checks.normalized_check_id AS VARCHAR) AS check_id,
  COALESCE(checks.closed_at, checks.opened_at) AS check_ts,
  CAST(checks.order_type AS VARCHAR) AS order_type,
  CAST(checks.rev_center_id AS VARCHAR) AS order_channel,
  CAST(checks.employee_id AS VARCHAR) AS employee,
  CAST(checks.check_status AS VARCHAR) AS check_status,
  CAST(NULL AS BIGINT) AS items_sold_count,
  CAST(checks.guest_count AS BIGINT) AS guest_count,
  CAST(checks.net_sales AS BIGINT) AS net_sales_cents,
  CAST(
    COALESCE(checks.net_sales, 0)
      - checks.resolved_excluded_gift_card_sales_cents
    AS BIGINT
  ) AS report_net_sales_cents,
  CAST(checks.gross_amount AS BIGINT) AS gross_sales_cents,
  CAST(checks.rev_tax AS BIGINT) AS taxes_cents,
  CAST(NULL AS BIGINT) AS tips_cents,
  CAST(NULL AS BIGINT) AS discounts_cents,
  CAST(NULL AS BIGINT) AS service_charges_cents,
  CAST(checks.total_amount AS BIGINT) AS total_cents,
  CAST(
    greatest(COALESCE(checks.check_gift_card_issued_cents, 0), 0) AS BIGINT
  ) AS gift_card_issued_cents,
  CAST(
    greatest(COALESCE(checks.check_gift_card_reloaded_cents, 0), 0) AS BIGINT
  ) AS gift_card_reloaded_cents,
  CAST(
    checks.resolved_excluded_gift_card_sales_cents AS BIGINT
  ) AS excluded_gift_card_sales_cents,
  CAST(COALESCE(checks.is_refund, false) AS BOOLEAN) AS is_refund,
  CAST(false AS BOOLEAN) AS is_void,
  CAST(false AS BOOLEAN) AS is_deleted,
  CAST(false AS BOOLEAN) AS is_auto_closed,
  CAST(
    lower(trim(COALESCE(checks.check_status, ''))) = 'closed' AS BOOLEAN
  ) AS report_transaction_eligible,
  CAST(
    lower(trim(COALESCE(checks.check_status, ''))) = 'closed' AS BOOLEAN
  ) AS report_sales_eligible,
  CAST(NULL AS TIMESTAMP(3)) AS source_record_updated_at,
  CAST(checks.ingested_at AS TIMESTAMP(3)) AS ingested_at,
  CAST(checks.source_key AS VARCHAR) AS source_key,
  CAST(
    concat(
      'anyconnector_webhook|',
      checks.normalized_store_id,
      '|',
      CAST(checks.busi_date AS VARCHAR),
      '|',
      checks.normalized_check_id
    ) AS VARCHAR
  ) AS source_record_key,
  CAST(checks.dt AS VARCHAR) AS dt,
  CAST(checks.check_json AS VARCHAR) AS raw_json
FROM selected_checks AS checks;
