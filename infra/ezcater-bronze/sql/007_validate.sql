-- Sanitized reconciliation; this query never returns customer/contact payloads.
-- Aggregate related checks together: WITH relations are inlined at every use.
WITH webhook_physical AS (
  SELECT
    raw_line,
    TRY(json_parse(raw_line)) AS payload_json,
    webhook_received_date,
    webhook_received_hour
  FROM gcp_raw.rusty_ezcater_webhook_raw_v1
),
webhook_events AS (
  SELECT *
  FROM gcp_raw.rusty_ezcater_webhook_events_v1
),
details_physical AS (
  SELECT
    raw_line,
    TRY(json_parse(raw_line)) AS payload_json,
    detail_partition_date
  FROM gcp_raw.rusty_ezcater_order_details_raw_v1
),
raw_source AS (
  SELECT *
  FROM gcp_raw.rusty_ezcater_order_details_sanitized_v1
),
bronze AS (
  SELECT *
  FROM gcp_bronze.ezcater_order_snapshots_v1
),
webhook_stats AS (
  SELECT
    count(*) AS physical_webhook_rows,
    count_if(payload_json IS NULL) AS malformed_webhook_json_rows,
    count_if(
      payload_json IS NOT NULL
      AND json_extract_scalar(payload_json, '$.id') IS NULL
    ) AS webhook_rows_missing_notification_id
  FROM webhook_physical
),
webhook_event_stats AS (
  SELECT count(*) AS webhook_event_rows
  FROM webhook_events
),
details_stats AS (
  SELECT
    count(*) AS physical_raw_rows,
    count_if(payload_json IS NULL) AS malformed_json_rows,
    count_if(
      payload_json IS NOT NULL
      AND COALESCE(json_extract_scalar(payload_json, '$.schema_version'), '')
        <> 'ezcater_order_details_v1'
    ) AS unsupported_schema_rows,
    count_if((
      json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.subTotal.subunitsV2'
      ) IS NOT NULL
      AND TRY_CAST(json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.subTotal.subunitsV2'
      ) AS bigint) IS NULL
    ) OR (
      json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.salesTax.subunitsV2'
      ) IS NOT NULL
      AND TRY_CAST(json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.salesTax.subunitsV2'
      ) AS bigint) IS NULL
    ) OR (
      json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.salesTaxRemittance.subunitsV2'
      ) IS NOT NULL
      AND TRY_CAST(json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.salesTaxRemittance.subunitsV2'
      ) AS bigint) IS NULL
    ) OR (
      json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.tip.subunitsV2'
      ) IS NOT NULL
      AND TRY_CAST(json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.tip.subunitsV2'
      ) AS bigint) IS NULL
    ) OR (
      json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.pointOfSaleIntegrationFee.subunitsV2'
      ) IS NOT NULL
      AND TRY_CAST(json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.pointOfSaleIntegrationFee.subunitsV2'
      ) AS bigint) IS NULL
    ) OR (
      json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.customerTotalDue.subunitsV2'
      ) IS NOT NULL
      AND TRY_CAST(json_extract_scalar(
        payload_json,
        '$.graphql_response.data.order.totals.customerTotalDue.subunitsV2'
      ) AS bigint) IS NULL
    )) AS invalid_order_money_rows,
    -- BIGINT reductions count array elements independently without multiplying
    -- item and fee arrays or scanning details separately for each array.
    COALESCE(sum(reduce(
      COALESCE(
        TRY_CAST(json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.orderItems'
        ) AS ARRAY(JSON)),
        CAST(ARRAY[] AS ARRAY(JSON))
      ),
      BIGINT '0',
      (total, item) -> total + IF(
        json_extract_scalar(item, '$.totalInSubunits.subunitsV2') IS NOT NULL
        AND TRY_CAST(
          json_extract_scalar(item, '$.totalInSubunits.subunitsV2') AS bigint
        ) IS NULL,
        BIGINT '1', BIGINT '0'
      ),
      total -> total
    )), BIGINT '0') AS invalid_item_money_values,
    COALESCE(sum(reduce(
      COALESCE(
        TRY_CAST(json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.feesAndDiscounts'
        ) AS ARRAY(JSON)),
        CAST(ARRAY[] AS ARRAY(JSON))
      ),
      BIGINT '0',
      (total, fee) -> total + IF(
        json_extract_scalar(fee, '$.cost.subunitsV2') IS NOT NULL
        AND TRY_CAST(
          json_extract_scalar(fee, '$.cost.subunitsV2') AS bigint
        ) IS NULL,
        BIGINT '1', BIGINT '0'
      ),
      total -> total
    )), BIGINT '0') AS invalid_fee_money_values
  FROM details_physical
),
raw_stats AS (
  SELECT
    count_if(coalesce(caterer_id, '') NOT IN (__ALLOWED_CATERER_IDS__))
      AS unknown_brand_rows,
    count_if(captured_at_utc IS NULL) AS invalid_capture_rows,
    count_if(
      coalesce(trim(notification_id), '') = ''
      OR coalesce(trim(order_id), '') = ''
      OR coalesce(trim(request_order_id), '') = ''
    ) AS empty_id_rows,
    count_if(source_webhook_s3_key IS NULL) AS missing_webhook_paths,
    count(*) AS raw_rows,
    count(DISTINCT notification_id) AS raw_distinct_notification_ids
  FROM raw_source
),
bronze_stats AS (
  SELECT
    count(*) AS bronze_rows,
    count(DISTINCT notification_id) AS bronze_distinct_notification_ids,
    count_if(notification_id IS NULL) AS missing_notification_ids,
    count_if(request_order_id IS NULL OR order_id IS NULL) AS missing_order_ids,
    count_if(request_order_id <> order_id) AS order_id_mismatches,
    count_if(webhook_event_key_source <> 'raw_webhook')
      AS event_keys_without_raw_lineage,
    count_if(webhook_occurred_at_source <> 'raw_webhook')
      AS timestamps_without_raw_lineage,
    count_if(source_received_date IS NULL) AS missing_received_dates,
    count_if(source_received_hour IS NULL) AS missing_received_hours,
    count_if(captured_at_utc IS NULL) AS missing_capture_timestamps,
    count_if(webhook_occurred_at_utc IS NULL) AS missing_webhook_timestamps,
    count_if(source_order_details_s3_path IS NULL) AS missing_source_paths,
    count_if(strpos(
      source_webhook_s3_key,
      'received_date=' || CAST(source_received_date AS varchar) || '/'
    ) = 0) AS source_date_path_mismatches,
    count_if(strpos(
      source_webhook_s3_key,
      '/hour=' || lpad(CAST(source_received_hour AS varchar), 2, '0') || '/'
    ) = 0) AS source_hour_path_mismatches,
    count_if(strpos(
      source_order_details_s3_path,
      'received_date=' || CAST(detail_partition_date AS varchar) || '/'
    ) = 0) AS detail_date_path_mismatches,
    count(DISTINCT order_id) AS distinct_orders,
    count_if(cardinality(order_items) <> item_row_count) AS item_count_mismatches,
    count_if(cardinality(fees_discounts) <> fee_discount_count)
      AS fee_count_mismatches,
    count_if(cardinality(tableware_choices) <> tableware_choice_count)
      AS tableware_count_mismatches,
    array_sort(array_distinct(array_agg(currency))) AS currencies,
    max(captured_at_utc) AS latest_capture_at_utc,
    max(ingested_at_utc) AS latest_ingested_at_utc
  FROM bronze
),
key_counts AS (
  -- GROUP BY gives NULL keys the same set equality as the previous EXCEPTs.
  -- Count complete key groups so duplicates never inflate missing-key counts,
  -- and duplicate diagnostics count groups rather than excess rows.
  SELECT
    brand_key,
    notification_id,
    count_if(source_kind = 'raw') AS raw_count,
    count_if(source_kind = 'bronze') AS bronze_count
  FROM (
    SELECT brand_key, notification_id, 'raw' AS source_kind
    FROM raw_source
    UNION ALL
    SELECT brand_key, notification_id, 'bronze' AS source_kind
    FROM bronze
  )
  GROUP BY brand_key, notification_id
),
key_stats AS (
  SELECT
    count_if(raw_count > 0 AND bronze_count = 0)
      AS raw_events_missing_from_bronze,
    count_if(bronze_count > 0 AND raw_count = 0)
      AS bronze_events_missing_from_raw,
    count_if(bronze_count > 1) AS duplicate_bronze_event_keys
  FROM key_counts
)
SELECT
  raw_stats.unknown_brand_rows,
  raw_stats.invalid_capture_rows,
  raw_stats.empty_id_rows,
  raw_stats.missing_webhook_paths,
  webhook_stats.physical_webhook_rows,
  webhook_event_stats.webhook_event_rows,
  webhook_stats.malformed_webhook_json_rows,
  webhook_stats.webhook_rows_missing_notification_id,
  details_stats.physical_raw_rows,
  details_stats.malformed_json_rows,
  details_stats.unsupported_schema_rows,
  raw_stats.raw_rows,
  raw_stats.raw_distinct_notification_ids,
  bronze_stats.bronze_rows,
  bronze_stats.bronze_distinct_notification_ids,
  key_stats.raw_events_missing_from_bronze,
  key_stats.bronze_events_missing_from_raw,
  bronze_stats.missing_notification_ids,
  bronze_stats.missing_order_ids,
  bronze_stats.order_id_mismatches,
  details_stats.invalid_order_money_rows,
  details_stats.invalid_item_money_values,
  details_stats.invalid_fee_money_values,
  bronze_stats.event_keys_without_raw_lineage,
  bronze_stats.timestamps_without_raw_lineage,
  bronze_stats.missing_received_dates,
  bronze_stats.missing_received_hours,
  bronze_stats.missing_capture_timestamps,
  bronze_stats.missing_webhook_timestamps,
  bronze_stats.missing_source_paths,
  bronze_stats.source_date_path_mismatches,
  bronze_stats.source_hour_path_mismatches,
  bronze_stats.detail_date_path_mismatches,
  key_stats.duplicate_bronze_event_keys,
  bronze_stats.distinct_orders,
  bronze_stats.item_count_mismatches,
  bronze_stats.fee_count_mismatches,
  bronze_stats.tableware_count_mismatches,
  bronze_stats.currencies,
  bronze_stats.latest_capture_at_utc,
  bronze_stats.latest_ingested_at_utc
FROM webhook_stats
CROSS JOIN webhook_event_stats
CROSS JOIN details_stats
CROSS JOIN raw_stats
CROSS JOIN bronze_stats
CROSS JOIN key_stats
