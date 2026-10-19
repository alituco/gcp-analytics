-- One-time replacement preparation; no live table rename or scheduler change.
-- Copy stored rows verbatim, including the original ingestion timestamps.
CREATE TABLE gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1
WITH (
  table_type = 'ICEBERG',
  location = 's3://gcp-lake-dev/bronze/ezcater/order_snapshots_v1',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(source_received_date)']
) AS
SELECT * FROM gcp_bronze.ezcater_order_snapshots_v1
