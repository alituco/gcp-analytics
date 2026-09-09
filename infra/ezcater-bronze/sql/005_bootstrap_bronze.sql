-- One-time CTAS bootstrap. Do not rerun after the table exists.
CREATE TABLE gcp_bronze.ezcater_order_snapshots_v1
WITH (
  table_type = 'ICEBERG',
  location = 's3://gcp-lake-dev/bronze/ezcater/rusty_taco/order_snapshots_v1',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(source_received_date)']
) AS
SELECT
  brand_key,
  notification_id,
  webhook_event_key,
  webhook_event_key_source,
  webhook_occurred_at_utc,
  webhook_occurred_at_source,
  source_received_date,
  source_received_hour,
  detail_partition_date,
  captured_at_utc,
  capture_lag_seconds,
  request_order_id,
  order_id,
  delivery_id,
  order_number,
  order_source_type,
  lifecycle_current_at_capture,
  caterer_id,
  store_number,
  store_name,
  store_live,
  event_timestamp_utc,
  handoff_at_utc,
  event_timezone_id,
  event_timezone_offset,
  order_type,
  third_party_delivery_partner,
  headcount,
  is_tax_exempt,
  currency,
  subtotal_cents,
  sales_tax_cents,
  sales_tax_remittance_cents,
  tip_cents,
  pos_integration_fee_cents,
  customer_total_due_cents,
  caterer_total_due_cents,
  order_items,
  fees_discounts,
  tableware_choices,
  item_row_count,
  fee_discount_count,
  tableware_choice_count,
  source_webhook_s3_key,
  source_order_details_s3_path,
  source_schema_version,
  source_record_type,
  graphql_operation_name,
  graphql_endpoint,
  source_payload_sha256,
  CAST(current_timestamp AS timestamp(3)) AS ingested_at_utc
FROM (
  SELECT
    source.*,
    row_number() OVER (
      PARTITION BY brand_key, notification_id
      ORDER BY captured_at_utc DESC, source_order_details_s3_path DESC
    ) AS event_version
  FROM gcp_raw.rusty_ezcater_order_details_sanitized_v1 AS source
)
WHERE event_version = 1
