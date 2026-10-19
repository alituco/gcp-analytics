-- Frozen pre-optimization validation used only as the parity oracle.
-- Sanitized reconciliation; this query never returns customer/contact payloads.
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
raw_only AS (
  SELECT brand_key, notification_id
  FROM raw_source
  EXCEPT
  SELECT brand_key, notification_id
  FROM bronze
),
bronze_only AS (
  SELECT brand_key, notification_id
  FROM bronze
  EXCEPT
  SELECT brand_key, notification_id
  FROM raw_source
),
raw_item_money AS (
  SELECT count_if(
    json_extract_scalar(item, '$.totalInSubunits.subunitsV2') IS NOT NULL
    AND TRY_CAST(
      json_extract_scalar(item, '$.totalInSubunits.subunitsV2') AS bigint
    ) IS NULL
  ) AS invalid_item_money_values
  FROM details_physical
  CROSS JOIN UNNEST(
    COALESCE(
      TRY_CAST(
        json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.orderItems'
        ) AS ARRAY(JSON)
      ),
      CAST(ARRAY[] AS ARRAY(JSON))
    )
  ) AS item_rows(item)
  WHERE payload_json IS NOT NULL
),
raw_fee_money AS (
  SELECT count_if(
    json_extract_scalar(fee, '$.cost.subunitsV2') IS NOT NULL
    AND TRY_CAST(
      json_extract_scalar(fee, '$.cost.subunitsV2') AS bigint
    ) IS NULL
  ) AS invalid_fee_money_values
  FROM details_physical
  CROSS JOIN UNNEST(
    COALESCE(
      TRY_CAST(
        json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.feesAndDiscounts'
        ) AS ARRAY(JSON)
      ),
      CAST(ARRAY[] AS ARRAY(JSON))
    )
  ) AS fee_rows(fee)
  WHERE payload_json IS NOT NULL
)
SELECT
  (SELECT count(*) FROM webhook_physical) AS physical_webhook_rows,
  (SELECT count(*) FROM webhook_events) AS webhook_event_rows,
  (SELECT count(*) FROM webhook_physical
    WHERE payload_json IS NULL
  ) AS malformed_webhook_json_rows,
  (SELECT count(*) FROM webhook_physical
    WHERE payload_json IS NOT NULL
      AND json_extract_scalar(payload_json, '$.id') IS NULL
  ) AS webhook_rows_missing_notification_id,
  (SELECT count(*) FROM details_physical) AS physical_raw_rows,
  (SELECT count(*) FROM details_physical
    WHERE payload_json IS NULL
  ) AS malformed_json_rows,
  (SELECT count(*) FROM details_physical
    WHERE payload_json IS NOT NULL
      AND COALESCE(json_extract_scalar(payload_json, '$.schema_version'), '')
        <> 'ezcater_order_details_v1'
  ) AS unsupported_schema_rows,
  (SELECT count(*) FROM raw_source) AS raw_rows,
  (SELECT count(DISTINCT notification_id) FROM raw_source)
    AS raw_distinct_notification_ids,
  (SELECT count(*) FROM bronze) AS bronze_rows,
  (SELECT count(DISTINCT notification_id) FROM bronze)
    AS bronze_distinct_notification_ids,
  (SELECT count(*) FROM raw_only) AS raw_events_missing_from_bronze,
  (SELECT count(*) FROM bronze_only) AS bronze_events_missing_from_raw,
  (SELECT count(*) FROM bronze WHERE notification_id IS NULL)
    AS missing_notification_ids,
  (SELECT count(*) FROM bronze WHERE request_order_id IS NULL OR order_id IS NULL)
    AS missing_order_ids,
  (SELECT count(*) FROM bronze WHERE request_order_id <> order_id)
    AS order_id_mismatches,
  (SELECT count(*) FROM details_physical
    WHERE (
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
    )
  ) AS invalid_order_money_rows,
  (SELECT invalid_item_money_values FROM raw_item_money)
    AS invalid_item_money_values,
  (SELECT invalid_fee_money_values FROM raw_fee_money)
    AS invalid_fee_money_values,
  (SELECT count(*) FROM bronze
    WHERE webhook_event_key_source <> 'raw_webhook'
  ) AS event_keys_without_raw_lineage,
  (SELECT count(*) FROM bronze
    WHERE webhook_occurred_at_source <> 'raw_webhook'
  ) AS timestamps_without_raw_lineage,
  (SELECT count(*) FROM bronze WHERE source_received_date IS NULL)
    AS missing_received_dates,
  (SELECT count(*) FROM bronze WHERE source_received_hour IS NULL)
    AS missing_received_hours,
  (SELECT count(*) FROM bronze WHERE captured_at_utc IS NULL)
    AS missing_capture_timestamps,
  (SELECT count(*) FROM bronze WHERE webhook_occurred_at_utc IS NULL)
    AS missing_webhook_timestamps,
  (SELECT count(*) FROM bronze WHERE source_order_details_s3_path IS NULL)
    AS missing_source_paths,
  (SELECT count(*) FROM bronze
    WHERE strpos(
      source_webhook_s3_key,
      'received_date=' || CAST(source_received_date AS varchar) || '/'
    ) = 0
  ) AS source_date_path_mismatches,
  (SELECT count(*) FROM bronze
    WHERE strpos(
      source_webhook_s3_key,
      '/hour=' || lpad(CAST(source_received_hour AS varchar), 2, '0') || '/'
    ) = 0
  ) AS source_hour_path_mismatches,
  (SELECT count(*) FROM bronze
    WHERE strpos(
      source_order_details_s3_path,
      'received_date=' || CAST(detail_partition_date AS varchar) || '/'
    ) = 0
  ) AS detail_date_path_mismatches,
  (SELECT count(*) FROM (
    SELECT brand_key, notification_id
    FROM bronze
    GROUP BY brand_key, notification_id
    HAVING count(*) > 1
  ) AS duplicate_keys) AS duplicate_bronze_event_keys,
  (SELECT count(DISTINCT order_id) FROM bronze) AS distinct_orders,
  (SELECT count(*) FROM bronze WHERE cardinality(order_items) <> item_row_count)
    AS item_count_mismatches,
  (SELECT count(*) FROM bronze
    WHERE cardinality(fees_discounts) <> fee_discount_count
  ) AS fee_count_mismatches,
  (SELECT count(*) FROM bronze
    WHERE cardinality(tableware_choices) <> tableware_choice_count
  ) AS tableware_count_mismatches,
  (SELECT array_sort(array_distinct(array_agg(currency))) FROM bronze)
    AS currencies,
  (SELECT max(captured_at_utc) FROM bronze) AS latest_capture_at_utc,
  (SELECT max(ingested_at_utc) FROM bronze) AS latest_ingested_at_utc
