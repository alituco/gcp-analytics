-- Safe event lineage projected from the original webhook bodies.
CREATE OR REPLACE VIEW gcp_raw.ezcater_webhook_events_v1 AS
WITH parsed AS (
  SELECT
    brand_key,
    TRY(json_parse(raw_line)) AS payload_json,
    webhook_received_date,
    webhook_received_hour,
    "$path" AS source_webhook_s3_path
  FROM gcp_raw.ezcater_webhook_raw_v1
)
SELECT
  brand_key,
  json_extract_scalar(payload_json, '$.id') AS notification_id,
  json_extract_scalar(payload_json, '$.entity_id') AS order_id,
  json_extract_scalar(payload_json, '$.key') AS webhook_event_key,
  CAST(
    TRY(
      from_iso8601_timestamp(
        json_extract_scalar(payload_json, '$.occurred_at')
      )
    ) AS timestamp(3)
  ) AS webhook_occurred_at_utc,
  TRY_CAST(webhook_received_date AS date) AS webhook_received_date,
  TRY_CAST(webhook_received_hour AS integer) AS webhook_received_hour,
  regexp_replace(source_webhook_s3_path, '^s3://gcp-lake-dev/', '')
    AS source_webhook_s3_key,
  source_webhook_s3_path
FROM parsed
WHERE payload_json IS NOT NULL
  AND json_extract_scalar(payload_json, '$.id') IS NOT NULL
