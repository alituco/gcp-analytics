WITH missing_rows AS (
  SELECT * FROM gcp_bronze.ezcater_order_snapshots_v1
  EXCEPT
  SELECT * FROM gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1
), extra_rows AS (
  SELECT * FROM gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1
  EXCEPT
  SELECT * FROM gcp_bronze.ezcater_order_snapshots_v1
), changed_raw AS (
  SELECT * FROM gcp_raw.rusty_ezcater_order_details_sanitized_v1
  EXCEPT
  SELECT * FROM gcp_raw.ezcater_order_details_sanitized_v1
  WHERE brand_key = 'rusty_taco'
), extra_raw AS (
  SELECT * FROM gcp_raw.ezcater_order_details_sanitized_v1
  WHERE brand_key = 'rusty_taco'
  EXCEPT
  SELECT * FROM gcp_raw.rusty_ezcater_order_details_sanitized_v1
)
SELECT
  (SELECT count(*) FROM gcp_bronze.ezcater_order_snapshots_v1) AS live_rows,
  (SELECT count(*) FROM gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1) AS candidate_rows,
  (SELECT count(*) FROM missing_rows) AS missing_rows,
  (SELECT count(*) FROM extra_rows) AS extra_rows,
  (SELECT count(*) FROM changed_raw) AS missing_raw_rows,
  (SELECT count(*) FROM extra_raw) AS extra_raw_rows,
  (SELECT count(*) FROM (
    SELECT brand_key, notification_id
    FROM gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1
    GROUP BY 1, 2 HAVING count(*) > 1
  )) AS duplicate_candidate_keys
