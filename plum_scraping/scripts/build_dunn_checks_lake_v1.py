#!/usr/bin/env python3
"""Build additive Dunn Brothers historical-check Raw, Bronze, and Silver v1."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import time
from dataclasses import dataclass
from typing import Any


AWS_PROFILE = "gcp-org"
AWS_REGION = "us-west-1"
ATHENA_WORKGROUP = "ETL_Workgroup"

RAW_DATABASE = "gcp_raw"
BRONZE_DATABASE = "gcp_bronze"
SILVER_DATABASE = "gcp_silver"

RAW_TLOG_NAME = "dunn_plum_transition_tlog_raw_v1"
RAW_CONTROL_NAME = "dunn_check_daily_control_v1"
BRONZE_HISTORICAL_NAME = "dunn_checks_plum_historical_canonical_v1"
BRONZE_CONTROL_NAME = "dunn_check_daily_control_typed_v1"
BRONZE_QU_SOURCE_NAME = "dunn_checks_qu_source_v1"
BRONZE_HISTORICAL_SOURCE_NAME = "dunn_checks_plum_historical_source_v1"
BRONZE_WEBHOOK_SOURCE_NAME = "dunn_checks_webhook_source_v1"
BRONZE_ALL_SOURCES_NAME = "dunn_checks_all_sources_v1"

SILVER_QUALITY_NAME = "dunn_check_source_day_quality_v1"
SILVER_CANONICAL_NAME = "dunn_checks_canonical_v1"
SILVER_QUARANTINE_NAME = "dunn_checks_quarantine_v1"
SILVER_VALIDATION_NAME = "dunn_check_validation_store_day_v1"

RAW_TLOG = f"{RAW_DATABASE}.{RAW_TLOG_NAME}"
RAW_CONTROL = f"{RAW_DATABASE}.{RAW_CONTROL_NAME}"
BRONZE_HISTORICAL = f"{BRONZE_DATABASE}.{BRONZE_HISTORICAL_NAME}"
BRONZE_CONTROL = f"{BRONZE_DATABASE}.{BRONZE_CONTROL_NAME}"
BRONZE_QU_SOURCE = f"{BRONZE_DATABASE}.{BRONZE_QU_SOURCE_NAME}"
BRONZE_HISTORICAL_SOURCE = (
    f"{BRONZE_DATABASE}.{BRONZE_HISTORICAL_SOURCE_NAME}"
)
BRONZE_WEBHOOK_SOURCE = f"{BRONZE_DATABASE}.{BRONZE_WEBHOOK_SOURCE_NAME}"
BRONZE_ALL_SOURCES = f"{BRONZE_DATABASE}.{BRONZE_ALL_SOURCES_NAME}"

SILVER_QUALITY = f"{SILVER_DATABASE}.{SILVER_QUALITY_NAME}"
SILVER_CANONICAL = f"{SILVER_DATABASE}.{SILVER_CANONICAL_NAME}"
SILVER_QUARANTINE = f"{SILVER_DATABASE}.{SILVER_QUARANTINE_NAME}"
SILVER_VALIDATION = f"{SILVER_DATABASE}.{SILVER_VALIDATION_NAME}"

ARCHIVE_ROOT = (
    "s3://gcp-lake-dev/raw/historical_data/dunn_brothers/"
    "plum_transition_checks"
)
RAW_TLOG_LOCATION = f"{ARCHIVE_ROOT}/archive/raw/"
RAW_CONTROL_LOCATION = f"{ARCHIVE_ROOT}/control/v1/daily/"
BRONZE_HISTORICAL_LOCATION = (
    "s3://gcp-lake-dev/bronze/dunn/plum_historical_checks_v1/"
)
SILVER_ROOT = "s3://gcp-lake-dev/silver/dunn_brothers/checks_v1"
SILVER_QUALITY_LOCATION = f"{SILVER_ROOT}/source_day_quality/"
SILVER_CANONICAL_LOCATION = f"{SILVER_ROOT}/canonical/"
SILVER_QUARANTINE_LOCATION = f"{SILVER_ROOT}/quarantine/"
SILVER_VALIDATION_LOCATION = f"{SILVER_ROOT}/validation_store_day/"

PROTECTED_OBJECTS = [
    (BRONZE_DATABASE, "dunn_checks_legacy_canonical"),
    (BRONZE_DATABASE, "dunn_checks_legacy_latest"),
    (BRONZE_DATABASE, "plum_checks_canonical"),
    (BRONZE_DATABASE, "plum_checks_latest"),
    (BRONZE_DATABASE, "dunn_checks_combined_latest"),
]


RAW_TLOG_DDL = rf"""
CREATE EXTERNAL TABLE {RAW_TLOG} (
  raw_line string
)
ROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.lazy.LazySimpleSerDe'
WITH SERDEPROPERTIES (
  'field.delim' = '\u0001',
  'serialization.format' = '\u0001'
)
STORED AS TEXTFILE
LOCATION '{RAW_TLOG_LOCATION}'
TBLPROPERTIES (
  'classification' = 'json',
  'compressionType' = 'gzip',
  'source_system' = 'plum',
  'ingestion_mode' = 'historical_transition_backfill',
  'immutable_archive' = 'true'
)
""".strip()


RAW_CONTROL_DDL = f"""
CREATE EXTERNAL TABLE {RAW_CONTROL} (
  store_id string,
  store_name string,
  registry_is_active string,
  business_date string,
  expected_transactions string,
  expected_net_sales string,
  expected_gross_sales string,
  expected_tax string,
  expected_net_sales_source string,
  expected_transactions_source string,
  has_scraped_row string,
  has_check_row string,
  direct_transactions string,
  direct_net_sales string,
  direct_gross_sales string,
  direct_tax string,
  direct_source string,
  plum_start_date string,
  transition_evidence string,
  source_refreshed_at string
)
ROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.OpenCSVSerde'
WITH SERDEPROPERTIES (
  'separatorChar' = ',',
  'quoteChar' = '"'
)
STORED AS TEXTFILE
LOCATION '{RAW_CONTROL_LOCATION}'
TBLPROPERTIES (
  'skip.header.line.count' = '1',
  'classification' = 'csv',
  'source_system' = 'neon',
  'control_version' = 'v1'
)
""".strip()


BRONZE_HISTORICAL_SELECT = f"""
WITH raw_ranges AS (
  SELECT
    trim(json_extract_scalar(raw_line, '$.store_id')) AS raw_store_id,
    json_extract_scalar(raw_line, '$.store_name') AS store_name,
    TRY_CAST(json_extract_scalar(raw_line, '$.ssPK') AS BIGINT) AS plum_site_pk,
    TRY_CAST(json_extract_scalar(raw_line, '$.start_date') AS DATE) AS request_start_date,
    TRY_CAST(json_extract_scalar(raw_line, '$.end_date') AS DATE) AS request_end_date,
    CAST(
      TRY(from_iso8601_timestamp(
        json_extract_scalar(raw_line, '$.scraped_at_utc')
      )) AS TIMESTAMP(3)
    ) AS scraped_at,
    COALESCE(
      TRY(CAST(
        json_extract(raw_line, '$.response.data.checks') AS ARRAY(JSON)
      )),
      CAST(ARRAY[] AS ARRAY(JSON))
    ) AS checks,
    "$path" AS source_s3_uri
  FROM {RAW_TLOG}
  WHERE lower(COALESCE(
    json_extract_scalar(raw_line, '$.response.isError'),
    'false'
  )) = 'false'
),
exploded AS (
  SELECT
    ranges.*,
    check_json
  FROM raw_ranges AS ranges
  CROSS JOIN UNNEST(ranges.checks) AS checks(check_json)
),
typed AS (
  SELECT
    CAST('dunn_brothers' AS VARCHAR) AS brand_key,
    lpad(CAST(TRY_CAST(raw_store_id AS BIGINT) AS VARCHAR), 3, '0') AS store_id,
    CAST(store_name AS VARCHAR) AS store_name,
    CAST(
      TRY(date_parse(
        json_extract_scalar(check_json, '$.busiDate'),
        '%m/%d/%Y'
      )) AS DATE
    ) AS business_date,
    CAST(
      TRY_CAST(
        json_extract_scalar(check_json, '$.primaryKey') AS BIGINT
      ) AS VARCHAR
    ) AS source_check_id,
    CAST(json_extract_scalar(check_json, '$.checkNum') AS VARCHAR) AS check_num,
    CAST(json_extract_scalar(check_json, '$.orderNum') AS VARCHAR) AS order_num,
    CAST(
      TRY(date_parse(
        json_extract_scalar(check_json, '$.openedAt'),
        '%m/%d/%Y %H:%i:%s'
      )) AS TIMESTAMP(3)
    ) AS opened_at,
    CAST(
      TRY(date_parse(
        json_extract_scalar(check_json, '$.closedAt'),
        '%m/%d/%Y %H:%i:%s'
      )) AS TIMESTAMP(3)
    ) AS closed_at,
    CAST(json_extract_scalar(check_json, '$.busiTime') AS VARCHAR) AS business_time,
    CAST(json_extract_scalar(check_json, '$.orderType') AS VARCHAR) AS order_type,
    CAST(json_extract_scalar(check_json, '$.revPosID') AS VARCHAR) AS revenue_center_id,
    CAST(json_extract_scalar(check_json, '$.revCenterName') AS VARCHAR) AS revenue_center_name,
    CAST(COALESCE(
      json_extract_scalar(check_json, '$.employeeID'),
      json_extract_scalar(check_json, '$.empPosID')
    ) AS VARCHAR) AS employee_id,
    CAST(json_extract_scalar(check_json, '$.employeeName') AS VARCHAR) AS employee_name,
    CAST(COALESCE(
      json_extract_scalar(check_json, '$.status'),
      json_extract_scalar(check_json, '$.checkStatus')
    ) AS VARCHAR) AS check_status,
    COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.isRefund') AS BOOLEAN),
      false
    ) AS is_refund,
    COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.isVoid') AS BOOLEAN),
      false
    ) AS is_void,
    COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.isDeleted') AS BOOLEAN),
      false
    ) AS is_deleted,
    COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.isAutoClosed') AS BOOLEAN),
      false
    ) AS is_auto_closed,
    TRY_CAST(json_extract_scalar(check_json, '$.guestCount') AS BIGINT) AS guest_count,
    TRY_CAST(json_extract_scalar(check_json, '$.totalItems') AS DOUBLE) AS item_count,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.netSales') AS DOUBLE),
      0
    )) AS BIGINT) AS net_sales_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.grossSales') AS DOUBLE),
      TRY_CAST(json_extract_scalar(check_json, '$.adjGrossSales') AS DOUBLE),
      0
    )) AS BIGINT) AS gross_sales_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.revTax') AS DOUBLE),
      TRY_CAST(json_extract_scalar(check_json, '$.tax') AS DOUBLE),
      0
    )) AS BIGINT) AS taxes_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.ttlTip') AS DOUBLE),
      TRY_CAST(json_extract_scalar(check_json, '$.tip') AS DOUBLE),
      0
    )) AS BIGINT) AS tips_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.totalDiscount') AS DOUBLE),
      TRY_CAST(json_extract_scalar(check_json, '$.discount') AS DOUBLE),
      0
    )) AS BIGINT) AS discounts_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.servicefeesAmount') AS DOUBLE),
      TRY_CAST(json_extract_scalar(check_json, '$.feeTotal') AS DOUBLE),
      0
    )) AS BIGINT) AS service_charges_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.totalAmount') AS DOUBLE),
      0
    )) AS BIGINT) AS total_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.giftCardIssued') AS DOUBLE),
      0
    )) AS BIGINT) AS gift_card_issued_cents,
    CAST(round(COALESCE(
      TRY_CAST(json_extract_scalar(check_json, '$.giftCardReloaded') AS DOUBLE),
      0
    )) AS BIGINT) AS gift_card_reloaded_cents,
    CAST(
      TRY(date_parse(
        json_extract_scalar(check_json, '$.lastUpdatedAt'),
        '%m/%d/%Y %H:%i:%s'
      )) AS TIMESTAMP(3)
    ) AS source_record_updated_at,
    scraped_at AS ingested_at,
    source_s3_uri,
    plum_site_pk,
    request_start_date,
    request_end_date,
    CAST(json_format(check_json) AS VARCHAR) AS raw_json
  FROM exploded
),
ranked AS (
  SELECT
    typed.*,
    row_number() OVER (
      PARTITION BY store_id, business_date, source_check_id
      ORDER BY
        source_record_updated_at DESC NULLS LAST,
        ingested_at DESC NULLS LAST,
        source_s3_uri DESC
    ) AS source_rank
  FROM typed
  WHERE store_id IS NOT NULL
    AND business_date BETWEEN DATE '2025-01-01' AND DATE '2026-01-18'
    AND source_check_id IS NOT NULL
)
SELECT
  brand_key,
  store_id,
  store_name,
  business_date,
  CAST(concat(
    'plum_historical_tlog|',
    store_id,
    '|',
    CAST(business_date AS VARCHAR),
    '|',
    source_check_id
  ) AS VARCHAR) AS check_key,
  CAST('plum' AS VARCHAR) AS source_system,
  CAST('plum_historical_tlog' AS VARCHAR) AS source_dataset,
  CAST('historical_transition_backfill' AS VARCHAR) AS ingestion_mode,
  source_check_id,
  check_num,
  order_num,
  opened_at,
  closed_at,
  business_time,
  order_type,
  revenue_center_id,
  revenue_center_name,
  employee_id,
  employee_name,
  check_status,
  is_refund,
  is_void,
  is_deleted,
  is_auto_closed,
  guest_count,
  item_count,
  net_sales_cents,
  net_sales_cents - least(
    greatest(net_sales_cents, 0),
    greatest(gift_card_issued_cents, 0)
      + greatest(gift_card_reloaded_cents, 0)
  ) AS gift_field_adjusted_net_sales_cents,
  gross_sales_cents,
  taxes_cents,
  tips_cents,
  discounts_cents,
  service_charges_cents,
  total_cents,
  gift_card_issued_cents,
  gift_card_reloaded_cents,
  source_record_updated_at,
  ingested_at,
  source_s3_uri,
  CAST(concat(
    source_s3_uri,
    '#',
    store_id,
    '|',
    CAST(business_date AS VARCHAR),
    '|',
    source_check_id
  ) AS VARCHAR) AS source_record_key,
  plum_site_pk,
  request_start_date,
  request_end_date,
  raw_json
FROM ranked
WHERE source_rank = 1
""".strip()


BRONZE_HISTORICAL_CTAS = f"""
CREATE TABLE {BRONZE_HISTORICAL}
WITH (
  table_type = 'ICEBERG',
  location = '{BRONZE_HISTORICAL_LOCATION}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(business_date)']
) AS
{BRONZE_HISTORICAL_SELECT}
""".strip()


BRONZE_CONTROL_VIEW = f"""
CREATE VIEW {BRONZE_CONTROL} AS
SELECT
  lpad(CAST(TRY_CAST(store_id AS BIGINT) AS VARCHAR), 3, '0') AS store_id,
  CAST(store_name AS VARCHAR) AS store_name,
  COALESCE(TRY_CAST(registry_is_active AS BOOLEAN), false)
    AS registry_is_active,
  TRY_CAST(business_date AS DATE) AS business_date,
  COALESCE(TRY_CAST(expected_transactions AS BIGINT), 0)
    AS expected_transactions,
  CAST(round(COALESCE(TRY_CAST(expected_net_sales AS DOUBLE), 0) * 100)
    AS BIGINT) AS expected_net_sales_cents,
  CAST(round(COALESCE(TRY_CAST(expected_gross_sales AS DOUBLE), 0) * 100)
    AS BIGINT) AS expected_gross_sales_cents,
  CAST(round(COALESCE(TRY_CAST(expected_tax AS DOUBLE), 0) * 100)
    AS BIGINT) AS expected_tax_cents,
  CAST(expected_net_sales_source AS VARCHAR) AS expected_net_sales_source,
  CAST(expected_transactions_source AS VARCHAR)
    AS expected_transactions_source,
  COALESCE(TRY_CAST(has_scraped_row AS BOOLEAN), false) AS has_scraped_row,
  COALESCE(TRY_CAST(has_check_row AS BOOLEAN), false) AS has_check_row,
  TRY_CAST(direct_transactions AS BIGINT) AS direct_transactions,
  CAST(round(TRY_CAST(direct_net_sales AS DOUBLE) * 100) AS BIGINT)
    AS direct_net_sales_cents,
  CAST(round(TRY_CAST(direct_gross_sales AS DOUBLE) * 100) AS BIGINT)
    AS direct_gross_sales_cents,
  CAST(round(TRY_CAST(direct_tax AS DOUBLE) * 100) AS BIGINT)
    AS direct_tax_cents,
  CAST(direct_source AS VARCHAR) AS direct_source,
  TRY_CAST(plum_start_date AS DATE) AS plum_start_date,
  CAST(transition_evidence AS VARCHAR) AS transition_evidence,
  CAST(TRY(from_iso8601_timestamp(source_refreshed_at)) AS TIMESTAMP(3))
    AS source_refreshed_at
FROM {RAW_CONTROL}
WHERE TRY_CAST(store_id AS BIGINT) IS NOT NULL
  AND TRY_CAST(business_date AS DATE) BETWEEN DATE '2025-01-01'
    AND CURRENT_DATE - INTERVAL '1' DAY
""".strip()


BRONZE_QU_SOURCE_VIEW = f"""
CREATE VIEW {BRONZE_QU_SOURCE} AS
SELECT
  CAST('dunn_brothers' AS VARCHAR) AS restaurant,
  CAST('qu' AS VARCHAR) AS source_system,
  CAST('qu_legacy' AS VARCHAR) AS source_dataset,
  CAST('historical_qu_archive' AS VARCHAR) AS ingestion_mode,
  lpad(
    CAST(TRY_CAST(trim(store_id) AS BIGINT) AS VARCHAR),
    greatest(3, length(CAST(TRY_CAST(trim(store_id) AS BIGINT) AS VARCHAR))),
    '0'
  ) AS store_id,
  CAST(store_name AS VARCHAR) AS store_name,
  busi_date,
  CAST(COALESCE(
    reference_number,
    check_number,
    concat('raw-', to_hex(md5(to_utf8(COALESCE(raw_json, '')))))
  ) AS VARCHAR) AS check_id,
  check_ts,
  CAST(order_type_name AS VARCHAR) AS order_type,
  CAST(order_channel_name AS VARCHAR) AS order_channel,
  CAST(employee AS VARCHAR) AS employee,
  CAST(check_state AS VARCHAR) AS check_status,
  CAST(items_sold_count AS BIGINT) AS items_sold_count,
  CAST(NULL AS BIGINT) AS guest_count,
  CAST(net_sales_cents AS BIGINT) AS net_sales_cents,
  CAST(net_sales_cents AS BIGINT) AS report_net_sales_cents,
  CAST(gross_sales_cents AS BIGINT) AS gross_sales_cents,
  CAST(taxes_cents AS BIGINT) AS taxes_cents,
  CAST(tips_cents AS BIGINT) AS tips_cents,
  CAST(discounts_cents AS BIGINT) AS discounts_cents,
  CAST(service_charges_cents AS BIGINT) AS service_charges_cents,
  CAST(amount_paid_cents AS BIGINT) AS total_cents,
  CAST(0 AS BIGINT) AS gift_card_issued_cents,
  CAST(0 AS BIGINT) AS gift_card_reloaded_cents,
  CAST(0 AS BIGINT) AS excluded_gift_card_sales_cents,
  CAST(false AS BOOLEAN) AS is_refund,
  CAST(false AS BOOLEAN) AS is_void,
  CAST(false AS BOOLEAN) AS is_deleted,
  CAST(false AS BOOLEAN) AS is_auto_closed,
  CAST(true AS BOOLEAN) AS report_transaction_eligible,
  CAST(true AS BOOLEAN) AS report_sales_eligible,
  CAST(NULL AS TIMESTAMP(3)) AS source_record_updated_at,
  CAST(ingested_at AS TIMESTAMP(3)) AS ingested_at,
  CAST(source_key AS VARCHAR) AS source_key,
  CAST(concat(
    'qu_legacy|',
    lpad(CAST(TRY_CAST(trim(store_id) AS BIGINT) AS VARCHAR), 3, '0'),
    '|', CAST(busi_date AS VARCHAR), '|',
    COALESCE(reference_number, check_number, 'missing')
  ) AS VARCHAR) AS source_record_key,
  CAST(dt AS VARCHAR) AS dt,
  CAST(raw_json AS VARCHAR) AS raw_json
FROM gcp_bronze.dunn_checks_legacy_latest
WHERE busi_date BETWEEN DATE '2025-01-01' AND CURRENT_DATE - INTERVAL '1' DAY
  AND TRY_CAST(trim(store_id) AS BIGINT) IS NOT NULL
""".strip()


BRONZE_HISTORICAL_SOURCE_VIEW = f"""
CREATE VIEW {BRONZE_HISTORICAL_SOURCE} AS
SELECT
  CAST('dunn_brothers' AS VARCHAR) AS restaurant,
  CAST(source_system AS VARCHAR) AS source_system,
  CAST(source_dataset AS VARCHAR) AS source_dataset,
  CAST(ingestion_mode AS VARCHAR) AS ingestion_mode,
  CAST(store_id AS VARCHAR) AS store_id,
  CAST(store_name AS VARCHAR) AS store_name,
  business_date AS busi_date,
  CAST(source_check_id AS VARCHAR) AS check_id,
  COALESCE(closed_at, opened_at) AS check_ts,
  CAST(order_type AS VARCHAR) AS order_type,
  CAST(revenue_center_name AS VARCHAR) AS order_channel,
  CAST(COALESCE(employee_name, employee_id) AS VARCHAR) AS employee,
  CAST(check_status AS VARCHAR) AS check_status,
  CAST(round(item_count) AS BIGINT) AS items_sold_count,
  CAST(guest_count AS BIGINT) AS guest_count,
  CAST(net_sales_cents AS BIGINT) AS net_sales_cents,
  CAST(gift_field_adjusted_net_sales_cents AS BIGINT)
    AS report_net_sales_cents,
  CAST(gross_sales_cents AS BIGINT) AS gross_sales_cents,
  CAST(taxes_cents AS BIGINT) AS taxes_cents,
  CAST(tips_cents AS BIGINT) AS tips_cents,
  CAST(discounts_cents AS BIGINT) AS discounts_cents,
  CAST(service_charges_cents AS BIGINT) AS service_charges_cents,
  CAST(total_cents AS BIGINT) AS total_cents,
  CAST(gift_card_issued_cents AS BIGINT) AS gift_card_issued_cents,
  CAST(gift_card_reloaded_cents AS BIGINT) AS gift_card_reloaded_cents,
  CAST(net_sales_cents - gift_field_adjusted_net_sales_cents AS BIGINT)
    AS excluded_gift_card_sales_cents,
  CAST(is_refund AS BOOLEAN) AS is_refund,
  CAST(is_void AS BOOLEAN) AS is_void,
  CAST(is_deleted AS BOOLEAN) AS is_deleted,
  CAST(is_auto_closed AS BOOLEAN) AS is_auto_closed,
  CAST(true AS BOOLEAN) AS report_transaction_eligible,
  CAST(true AS BOOLEAN) AS report_sales_eligible,
  source_record_updated_at,
  ingested_at,
  CAST(source_s3_uri AS VARCHAR) AS source_key,
  CAST(source_record_key AS VARCHAR) AS source_record_key,
  CAST(business_date AS VARCHAR) AS dt,
  CAST(raw_json AS VARCHAR) AS raw_json
FROM {BRONZE_HISTORICAL}
WHERE business_date BETWEEN DATE '2025-01-01'
  AND CURRENT_DATE - INTERVAL '1' DAY
""".strip()


BRONZE_WEBHOOK_SOURCE_VIEW = f"""
CREATE VIEW {BRONZE_WEBHOOK_SOURCE} AS
WITH item_base AS (
  SELECT
    CASE
      WHEN trim(site_id) = '1601' THEN '160'
      WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$') THEN
        lpad(
          regexp_extract(trim(site_id), '([0-9]+)$', 1),
          greatest(
            3,
            length(regexp_extract(trim(site_id), '([0-9]+)$', 1))
          ),
          '0'
        )
      WHEN regexp_like(trim(site_id), '^[0-9]+$') THEN
        lpad(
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
          WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$')
            THEN regexp_extract(trim(site_id), '([0-9]+)$', 1)
          ELSE CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR)
        END,
        busi_date,
        trim(COALESCE(order_num, check_num)),
        COALESCE(unique_id, pos_id, CAST(item_jn AS VARCHAR))
      ORDER BY ingested_at DESC, source_key DESC
    ) AS item_rank
  FROM gcp_bronze.plum_items_latest
  WHERE restaurant = 'dunn_brothers'
    AND busi_date BETWEEN DATE '2025-01-01'
      AND CURRENT_DATE - INTERVAL '1' DAY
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
      WHEN regexp_like(lower(trim(site_id)), '^new[0-9]+$') THEN
        lpad(
          regexp_extract(trim(site_id), '([0-9]+)$', 1),
          greatest(
            3,
            length(regexp_extract(trim(site_id), '([0-9]+)$', 1))
          ),
          '0'
        )
      WHEN regexp_like(trim(site_id), '^[0-9]+$') THEN
        lpad(
          CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR),
          greatest(
            3,
            length(CAST(TRY_CAST(trim(site_id) AS BIGINT) AS VARCHAR))
          ),
          '0'
        )
      ELSE trim(site_id)
    END AS normalized_store_id,
    trim(COALESCE(order_num, check_num)) AS normalized_check_id
  FROM gcp_bronze.plum_checks_latest AS checks
  WHERE restaurant = 'dunn_brothers'
    AND busi_date BETWEEN DATE '2025-01-01'
      AND CURRENT_DATE - INTERVAL '1' DAY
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
      - COALESCE(gifts.excluded_gift_card_cents, 0)
    AS BIGINT
  ) AS report_net_sales_cents,
  CAST(checks.gross_amount AS BIGINT) AS gross_sales_cents,
  CAST(checks.rev_tax AS BIGINT) AS taxes_cents,
  CAST(NULL AS BIGINT) AS tips_cents,
  CAST(NULL AS BIGINT) AS discounts_cents,
  CAST(NULL AS BIGINT) AS service_charges_cents,
  CAST(checks.total_amount AS BIGINT) AS total_cents,
  CAST(0 AS BIGINT) AS gift_card_issued_cents,
  CAST(0 AS BIGINT) AS gift_card_reloaded_cents,
  CAST(COALESCE(gifts.excluded_gift_card_cents, 0) AS BIGINT)
    AS excluded_gift_card_sales_cents,
  CAST(COALESCE(checks.is_refund, false) AS BOOLEAN) AS is_refund,
  CAST(false AS BOOLEAN) AS is_void,
  CAST(false AS BOOLEAN) AS is_deleted,
  CAST(false AS BOOLEAN) AS is_auto_closed,
  CAST(lower(trim(COALESCE(checks.check_status, ''))) = 'closed' AS BOOLEAN)
    AS report_transaction_eligible,
  CAST(lower(trim(COALESCE(checks.check_status, ''))) = 'closed' AS BOOLEAN)
    AS report_sales_eligible,
  CAST(NULL AS TIMESTAMP(3)) AS source_record_updated_at,
  CAST(checks.ingested_at AS TIMESTAMP(3)) AS ingested_at,
  CAST(checks.source_key AS VARCHAR) AS source_key,
  CAST(concat(
    'anyconnector_webhook|', checks.normalized_store_id, '|',
    CAST(checks.busi_date AS VARCHAR), '|', checks.normalized_check_id
  ) AS VARCHAR) AS source_record_key,
  CAST(checks.dt AS VARCHAR) AS dt,
  CAST(checks.check_json AS VARCHAR) AS raw_json
FROM check_ranked AS checks
LEFT JOIN gift_card_items AS gifts
  ON gifts.store_id = checks.normalized_store_id
 AND gifts.busi_date = checks.busi_date
 AND gifts.check_id = checks.normalized_check_id
WHERE checks.normalized_rank = 1
""".strip()


BRONZE_ALL_SOURCES_VIEW = f"""
CREATE VIEW {BRONZE_ALL_SOURCES} AS
SELECT * FROM {BRONZE_QU_SOURCE}
UNION ALL
SELECT * FROM {BRONZE_HISTORICAL_SOURCE}
UNION ALL
SELECT * FROM {BRONZE_WEBHOOK_SOURCE}
""".strip()


REQUIRED_CONTROL_SELECT = f"""
SELECT
  control.*,
  CASE
    WHEN control.plum_start_date IS NULL
      AND control.business_date < DATE '2026-01-19'
      THEN 'qu_legacy'
    WHEN control.plum_start_date IS NOT NULL
      AND control.business_date < control.plum_start_date
      THEN 'qu_legacy'
    WHEN control.business_date < DATE '2026-01-19'
      THEN 'plum_historical_tlog'
    ELSE 'anyconnector_webhook'
  END AS required_source_dataset,
  CASE
    WHEN control.plum_start_date IS NULL
      AND control.business_date < DATE '2026-01-19'
      THEN 'No Plum handoff is registered; QU remains authoritative.'
    WHEN control.plum_start_date IS NOT NULL
      AND control.business_date < control.plum_start_date
      THEN 'Business date precedes the registered per-store Plum handoff.'
    WHEN control.business_date < DATE '2026-01-19'
      THEN 'Business date is in the direct historical Plum transition window.'
    ELSE 'Business date is in the AnyConnector webhook window.'
  END AS authority_reason
FROM {BRONZE_CONTROL} AS control
""".strip()


SILVER_QUALITY_SELECT = f"""
WITH expected AS (
  {REQUIRED_CONTROL_SELECT}
),
source_totals AS (
  SELECT
    store_id,
    busi_date AS business_date,
    source_dataset,
    count_if(report_transaction_eligible) AS actual_transactions,
    COALESCE(sum(
      CASE WHEN report_sales_eligible THEN report_net_sales_cents ELSE 0 END
    ), 0) AS actual_net_sales_cents,
    COALESCE(sum(
      CASE WHEN report_sales_eligible THEN net_sales_cents ELSE 0 END
    ), 0) AS raw_net_sales_cents,
    count(*) AS source_check_rows,
    count_if(NOT report_transaction_eligible) AS non_reporting_check_rows,
    max(ingested_at) AS latest_ingested_at
  FROM {BRONZE_ALL_SOURCES}
  GROUP BY store_id, busi_date, source_dataset
),
candidate_rows AS (
  SELECT
    expected.store_id,
    expected.store_name,
    expected.registry_is_active,
    expected.business_date,
    expected.plum_start_date,
    expected.transition_evidence,
    expected.required_source_dataset,
    expected.authority_reason,
    totals.source_dataset,
    totals.source_dataset = expected.required_source_dataset
      AS is_required_source,
    CAST(true AS BOOLEAN) AS source_store_day_present,
    expected.expected_transactions,
    expected.expected_net_sales_cents,
    expected.expected_gross_sales_cents,
    expected.expected_tax_cents,
    expected.expected_net_sales_source,
    expected.expected_transactions_source,
    expected.direct_transactions,
    expected.direct_net_sales_cents,
    totals.actual_transactions,
    totals.actual_net_sales_cents,
    totals.raw_net_sales_cents,
    totals.source_check_rows,
    totals.non_reporting_check_rows,
    totals.latest_ingested_at
  FROM source_totals AS totals
  INNER JOIN expected
    ON expected.store_id = totals.store_id
   AND expected.business_date = totals.business_date
),
missing_required_rows AS (
  SELECT
    expected.store_id,
    expected.store_name,
    expected.registry_is_active,
    expected.business_date,
    expected.plum_start_date,
    expected.transition_evidence,
    expected.required_source_dataset,
    expected.authority_reason,
    expected.required_source_dataset AS source_dataset,
    CAST(true AS BOOLEAN) AS is_required_source,
    CAST(false AS BOOLEAN) AS source_store_day_present,
    expected.expected_transactions,
    expected.expected_net_sales_cents,
    expected.expected_gross_sales_cents,
    expected.expected_tax_cents,
    expected.expected_net_sales_source,
    expected.expected_transactions_source,
    expected.direct_transactions,
    expected.direct_net_sales_cents,
    CAST(NULL AS BIGINT) AS actual_transactions,
    CAST(NULL AS BIGINT) AS actual_net_sales_cents,
    CAST(NULL AS BIGINT) AS raw_net_sales_cents,
    CAST(0 AS BIGINT) AS source_check_rows,
    CAST(0 AS BIGINT) AS non_reporting_check_rows,
    CAST(NULL AS TIMESTAMP(3)) AS latest_ingested_at
  FROM expected
  LEFT JOIN source_totals AS totals
    ON totals.store_id = expected.store_id
   AND totals.business_date = expected.business_date
   AND totals.source_dataset = expected.required_source_dataset
  WHERE totals.store_id IS NULL
),
combined AS (
  SELECT * FROM candidate_rows
  UNION ALL
  SELECT * FROM missing_required_rows
)
SELECT
  combined.*,
  actual_transactions - expected_transactions AS transaction_difference,
  actual_net_sales_cents - expected_net_sales_cents AS sales_difference_cents,
  raw_net_sales_cents - expected_net_sales_cents
    AS raw_sales_difference_cents,
  greatest(
    CAST(100 AS BIGINT),
    CAST(round(abs(expected_net_sales_cents) * 0.001) AS BIGINT)
  ) AS sales_tolerance_cents,
  CASE
    WHEN NOT is_required_source THEN 'not_authoritative'
    WHEN NOT source_store_day_present
      AND expected_transactions = 0
      AND expected_net_sales_cents = 0
      THEN 'no_data_expected'
    WHEN NOT source_store_day_present THEN 'missing'
    WHEN abs(actual_transactions - expected_transactions) <= 1
      AND abs(actual_net_sales_cents - expected_net_sales_cents) <= greatest(
        CAST(100 AS BIGINT),
        CAST(round(abs(expected_net_sales_cents) * 0.001) AS BIGINT)
      ) THEN 'healthy'
    ELSE 'review_required'
  END AS quality_status,
  current_timestamp AS materialized_at
FROM combined
""".strip()


SILVER_QUALITY_CTAS = f"""
CREATE TABLE {SILVER_QUALITY}
WITH (
  table_type = 'ICEBERG',
  location = '{SILVER_QUALITY_LOCATION}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(business_date)']
) AS
{SILVER_QUALITY_SELECT}
""".strip()


SILVER_CANONICAL_CTAS = f"""
CREATE TABLE {SILVER_CANONICAL}
WITH (
  table_type = 'ICEBERG',
  location = '{SILVER_CANONICAL_LOCATION}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(busi_date)']
) AS
SELECT
  source.restaurant,
  source.source_system,
  source.source_dataset,
  source.ingestion_mode,
  source.store_id,
  COALESCE(source.store_name, quality.store_name) AS store_name,
  source.busi_date,
  source.check_id,
  source.check_ts,
  source.order_type,
  source.order_channel,
  source.employee,
  source.check_status,
  source.items_sold_count,
  source.guest_count,
  source.net_sales_cents,
  source.report_net_sales_cents,
  source.gross_sales_cents,
  source.taxes_cents,
  source.tips_cents,
  source.discounts_cents,
  source.service_charges_cents,
  source.total_cents,
  source.gift_card_issued_cents,
  source.gift_card_reloaded_cents,
  source.excluded_gift_card_sales_cents,
  source.is_refund,
  source.is_void,
  source.is_deleted,
  source.is_auto_closed,
  source.report_transaction_eligible,
  source.report_sales_eligible,
  source.source_record_updated_at,
  source.ingested_at,
  source.source_key,
  source.source_record_key,
  source.dt,
  source.raw_json,
  quality.authority_reason,
  quality.quality_status AS store_day_quality_status,
  current_timestamp AS materialized_at
FROM {BRONZE_ALL_SOURCES} AS source
INNER JOIN {SILVER_QUALITY} AS quality
  ON quality.store_id = source.store_id
 AND quality.business_date = source.busi_date
 AND quality.source_dataset = source.source_dataset
 AND quality.is_required_source
 AND quality.source_store_day_present
""".strip()


SILVER_QUARANTINE_CTAS = f"""
CREATE TABLE {SILVER_QUARANTINE}
WITH (
  table_type = 'ICEBERG',
  location = '{SILVER_QUARANTINE_LOCATION}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(busi_date)']
) AS
WITH expected AS (
  {REQUIRED_CONTROL_SELECT}
)
SELECT
  source.*,
  expected.required_source_dataset,
  CASE
    WHEN expected.store_id IS NULL THEN 'no_control_store_day'
    ELSE 'outside_authoritative_source_window'
  END AS quarantine_reason,
  current_timestamp AS quarantined_at
FROM {BRONZE_ALL_SOURCES} AS source
LEFT JOIN expected
  ON expected.store_id = source.store_id
 AND expected.business_date = source.busi_date
WHERE expected.store_id IS NULL
   OR source.source_dataset <> expected.required_source_dataset
""".strip()


SILVER_VALIDATION_CTAS = f"""
CREATE TABLE {SILVER_VALIDATION}
WITH (
  table_type = 'ICEBERG',
  location = '{SILVER_VALIDATION_LOCATION}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(business_date)']
) AS
SELECT *
FROM {SILVER_QUALITY}
WHERE is_required_source
""".strip()


VALIDATION_QUERIES = {
    "raw_tlog": f"""
      SELECT
        count(*) AS response_rows,
        count_if(json_extract_scalar(raw_line, '$.store_id') IS NULL)
          AS missing_store_rows,
        min(TRY_CAST(json_extract_scalar(raw_line, '$.start_date') AS DATE))
          AS min_request_date,
        max(TRY_CAST(json_extract_scalar(raw_line, '$.end_date') AS DATE))
          AS max_request_date
      FROM {RAW_TLOG}
    """,
    "raw_control": f"""
      SELECT
        count(*) AS control_rows,
        count(DISTINCT store_id) AS stores,
        min(TRY_CAST(business_date AS DATE)) AS min_date,
        max(TRY_CAST(business_date AS DATE)) AS max_date
      FROM {RAW_CONTROL}
    """,
    "bronze_historical": f"""
      SELECT
        count(*) AS checks,
        count(DISTINCT concat(store_id, '|', CAST(business_date AS VARCHAR)))
          AS store_days,
        count(DISTINCT store_id) AS stores,
        min(business_date) AS min_date,
        max(business_date) AS max_date,
        count(*) - count(DISTINCT check_key) AS duplicate_check_keys,
        sum(net_sales_cents) AS net_sales_cents,
        sum(gift_field_adjusted_net_sales_cents)
          AS gift_field_adjusted_net_sales_cents
      FROM {BRONZE_HISTORICAL}
    """,
    "bronze_sources": f"""
      SELECT
        source_dataset,
        count(*) AS checks,
        count(DISTINCT store_id) AS stores,
        count(DISTINCT concat(store_id, '|', CAST(busi_date AS VARCHAR)))
          AS store_days,
        min(busi_date) AS min_date,
        max(busi_date) AS max_date,
        count(*) - count(DISTINCT source_record_key)
          AS duplicate_source_record_keys
      FROM {BRONZE_ALL_SOURCES}
      GROUP BY source_dataset
      ORDER BY source_dataset
    """,
    "silver_quality": f"""
      SELECT
        source_dataset,
        is_required_source,
        quality_status,
        count(*) AS store_days,
        sum(COALESCE(expected_transactions, 0)) AS expected_transactions,
        sum(COALESCE(actual_transactions, 0)) AS actual_transactions,
        sum(COALESCE(expected_net_sales_cents, 0))
          AS expected_net_sales_cents,
        sum(COALESCE(actual_net_sales_cents, 0)) AS actual_net_sales_cents
      FROM {SILVER_QUALITY}
      GROUP BY source_dataset, is_required_source, quality_status
      ORDER BY source_dataset, is_required_source DESC, quality_status
    """,
    "silver_canonical": f"""
      SELECT
        source_dataset,
        count(*) AS checks,
        count(DISTINCT store_id) AS stores,
        count(DISTINCT concat(store_id, '|', CAST(busi_date AS VARCHAR)))
          AS store_days,
        min(busi_date) AS min_date,
        max(busi_date) AS max_date,
        count(*) - count(DISTINCT source_record_key)
          AS duplicate_source_record_keys,
        sum(CASE WHEN report_sales_eligible THEN report_net_sales_cents ELSE 0 END)
          AS report_net_sales_cents
      FROM {SILVER_CANONICAL}
      GROUP BY source_dataset
      ORDER BY source_dataset
    """,
    "silver_quarantine": f"""
      SELECT
        source_dataset,
        quarantine_reason,
        count(*) AS checks,
        count(DISTINCT concat(store_id, '|', CAST(busi_date AS VARCHAR)))
          AS store_days
      FROM {SILVER_QUARANTINE}
      GROUP BY source_dataset, quarantine_reason
      ORDER BY source_dataset, quarantine_reason
    """,
    "silver_validation": f"""
      SELECT
        quality_status,
        count(*) AS store_days,
        count(DISTINCT store_id) AS stores,
        sum(COALESCE(expected_transactions, 0)) AS expected_transactions,
        sum(COALESCE(actual_transactions, 0)) AS actual_transactions,
        sum(COALESCE(expected_net_sales_cents, 0))
          AS expected_net_sales_cents,
        sum(COALESCE(actual_net_sales_cents, 0)) AS actual_net_sales_cents
      FROM {SILVER_VALIDATION}
      GROUP BY quality_status
      ORDER BY quality_status
    """,
    "silver_monthly_audit": f"""
      SELECT
        CAST(date_trunc('month', business_date) AS VARCHAR) AS month,
        required_source_dataset,
        count(*) AS control_store_days,
        count_if(quality_status = 'healthy') AS healthy_store_days,
        count_if(quality_status = 'missing') AS missing_store_days,
        count_if(quality_status = 'review_required') AS review_store_days,
        count_if(quality_status = 'no_data_expected')
          AS no_data_expected_store_days,
        sum(COALESCE(expected_transactions, 0)) AS expected_transactions,
        sum(COALESCE(actual_transactions, 0)) AS actual_transactions,
        sum(COALESCE(actual_transactions, 0))
          - sum(COALESCE(expected_transactions, 0)) AS transaction_difference,
        sum(COALESCE(expected_net_sales_cents, 0))
          AS expected_net_sales_cents,
        sum(COALESCE(actual_net_sales_cents, 0)) AS actual_net_sales_cents,
        sum(COALESCE(actual_net_sales_cents, 0))
          - sum(COALESCE(expected_net_sales_cents, 0))
          AS sales_difference_cents
      FROM {SILVER_VALIDATION}
      GROUP BY date_trunc('month', business_date), required_source_dataset
      ORDER BY date_trunc('month', business_date), required_source_dataset
    """,
    "silver_missing_detail": f"""
      SELECT
        store_id,
        store_name,
        CAST(business_date AS VARCHAR) AS business_date,
        required_source_dataset,
        expected_transactions,
        expected_net_sales_cents,
        expected_transactions_source,
        expected_net_sales_source,
        plum_start_date,
        transition_evidence
      FROM {SILVER_VALIDATION}
      WHERE quality_status = 'missing'
      ORDER BY expected_net_sales_cents DESC, business_date, store_id
      LIMIT 100
    """,
    "silver_review_detail": f"""
      SELECT
        store_id,
        store_name,
        CAST(business_date AS VARCHAR) AS business_date,
        required_source_dataset,
        expected_transactions,
        actual_transactions,
        transaction_difference,
        expected_net_sales_cents,
        actual_net_sales_cents,
        sales_difference_cents,
        raw_sales_difference_cents,
        source_check_rows,
        non_reporting_check_rows,
        latest_ingested_at
      FROM {SILVER_VALIDATION}
      WHERE quality_status = 'review_required'
      ORDER BY abs(sales_difference_cents) DESC, business_date, store_id
      LIMIT 100
    """,
}


@dataclass(frozen=True)
class QueryExecution:
    query_id: str
    bytes_scanned: int
    elapsed_ms: int


def run(command: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    completed = subprocess.run(command, capture_output=True, text=True, check=False)
    if check and completed.returncode != 0:
        detail = completed.stderr.strip() or completed.stdout.strip()
        raise RuntimeError(f"Command failed ({completed.returncode}): {detail}")
    return completed


def aws_json(args: argparse.Namespace, command: list[str]) -> dict[str, Any]:
    completed = run(
        [
            "aws",
            *command,
            "--profile",
            args.profile,
            "--region",
            args.region,
            "--output",
            "json",
        ]
    )
    return json.loads(completed.stdout)


def catalog_object(
    args: argparse.Namespace, database: str, name: str
) -> dict[str, Any] | None:
    completed = run(
        [
            "aws",
            "glue",
            "get-table",
            "--database-name",
            database,
            "--name",
            name,
            "--profile",
            args.profile,
            "--region",
            args.region,
            "--output",
            "json",
        ],
        check=False,
    )
    if completed.returncode == 0:
        return json.loads(completed.stdout)["Table"]
    detail = f"{completed.stderr}\n{completed.stdout}"
    if "EntityNotFoundException" in detail:
        return None
    raise RuntimeError(detail.strip())


def fingerprint(value: dict[str, Any]) -> str:
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def protected_fingerprints(args: argparse.Namespace) -> dict[str, str]:
    values: dict[str, str] = {}
    for database, name in PROTECTED_OBJECTS:
        current = catalog_object(args, database, name)
        if current is None:
            raise RuntimeError(f"Protected object is missing: {database}.{name}")
        values[f"{database}.{name}"] = fingerprint(current)
    return values


def verify_protected(args: argparse.Namespace, before: dict[str, str]) -> None:
    after = protected_fingerprints(args)
    changed = sorted(name for name in before if before[name] != after[name])
    if changed:
        raise RuntimeError("Protected objects changed: " + ", ".join(changed))
    print(f"protected_objects: unchanged ({len(before)} verified)", flush=True)


def start_query(
    args: argparse.Namespace, *, name: str, sql: str, database: str
) -> str:
    response = aws_json(
        args,
        [
            "athena",
            "start-query-execution",
            "--work-group",
            args.workgroup,
            "--query-execution-context",
            f"Database={database}",
            "--query-string",
            sql,
        ],
    )
    query_id = str(response["QueryExecutionId"])
    print(f"{name}: started {query_id}", flush=True)
    return query_id


def wait_for_query(
    args: argparse.Namespace, *, name: str, query_id: str
) -> QueryExecution:
    while True:
        response = aws_json(
            args,
            ["athena", "get-query-execution", "--query-execution-id", query_id],
        )
        execution = response["QueryExecution"]
        status = execution["Status"]
        state = str(status["State"])
        if state in {"QUEUED", "RUNNING"}:
            time.sleep(2)
            continue
        if state != "SUCCEEDED":
            reason = status.get("StateChangeReason") or "unknown Athena failure"
            raise RuntimeError(f"{name} failed ({query_id}): {reason}")
        statistics = execution.get("Statistics") or {}
        result = QueryExecution(
            query_id=query_id,
            bytes_scanned=int(statistics.get("DataScannedInBytes") or 0),
            elapsed_ms=int(statistics.get("EngineExecutionTimeInMillis") or 0),
        )
        print(
            f"{name}: succeeded; scanned={result.bytes_scanned:,} bytes; "
            f"engine_ms={result.elapsed_ms:,}",
            flush=True,
        )
        return result


def execute(
    args: argparse.Namespace, *, name: str, sql: str, database: str
) -> QueryExecution:
    query_id = start_query(args, name=name, sql=sql, database=database)
    return wait_for_query(args, name=name, query_id=query_id)


def query_rows(args: argparse.Namespace, query_id: str) -> list[list[str | None]]:
    response = aws_json(
        args,
        [
            "athena",
            "get-query-results",
            "--query-execution-id",
            query_id,
            "--max-results",
            "1000",
        ],
    )
    return [
        [cell.get("VarCharValue") if cell else None for cell in row.get("Data") or []]
        for row in response["ResultSet"].get("Rows") or []
    ]


def ensure_unused(args: argparse.Namespace, database: str, name: str) -> None:
    if catalog_object(args, database, name) is not None:
        raise RuntimeError(f"Refusing to overwrite {database}.{name}")


def ensure_empty_prefix(args: argparse.Namespace, prefix: str) -> None:
    response = aws_json(
        args,
        [
            "s3api",
            "list-objects-v2",
            "--bucket",
            "gcp-lake-dev",
            "--prefix",
            prefix,
            "--max-keys",
            "1",
        ],
    )
    if int(response.get("KeyCount") or 0) != 0:
        raise RuntimeError(f"Refusing to write into non-empty prefix: {prefix}")


def create_raw(args: argparse.Namespace) -> None:
    ensure_unused(args, RAW_DATABASE, RAW_TLOG_NAME)
    ensure_unused(args, RAW_DATABASE, RAW_CONTROL_NAME)
    execute(
        args,
        name=RAW_TLOG_NAME,
        sql=RAW_TLOG_DDL,
        database=RAW_DATABASE,
    )
    execute(
        args,
        name=RAW_CONTROL_NAME,
        sql=RAW_CONTROL_DDL,
        database=RAW_DATABASE,
    )


def create_bronze(args: argparse.Namespace) -> None:
    if catalog_object(args, RAW_DATABASE, RAW_TLOG_NAME) is None:
        raise RuntimeError(f"Required Raw table is missing: {RAW_TLOG}")
    ensure_unused(args, BRONZE_DATABASE, BRONZE_HISTORICAL_NAME)
    ensure_empty_prefix(args, "bronze/dunn/plum_historical_checks_v1/")
    execute(
        args,
        name=BRONZE_HISTORICAL_NAME,
        sql=BRONZE_HISTORICAL_CTAS,
        database=BRONZE_DATABASE,
    )


def create_source_views(args: argparse.Namespace) -> None:
    required_objects = [
        (RAW_DATABASE, RAW_CONTROL_NAME),
        (BRONZE_DATABASE, BRONZE_HISTORICAL_NAME),
        (BRONZE_DATABASE, "dunn_checks_legacy_latest"),
        (BRONZE_DATABASE, "plum_checks_latest"),
        (BRONZE_DATABASE, "plum_items_latest"),
    ]
    for database, name in required_objects:
        if catalog_object(args, database, name) is None:
            raise RuntimeError(f"Required source is missing: {database}.{name}")

    views = [
        (BRONZE_CONTROL_NAME, BRONZE_CONTROL_VIEW),
        (BRONZE_QU_SOURCE_NAME, BRONZE_QU_SOURCE_VIEW),
        (BRONZE_HISTORICAL_SOURCE_NAME, BRONZE_HISTORICAL_SOURCE_VIEW),
        (BRONZE_WEBHOOK_SOURCE_NAME, BRONZE_WEBHOOK_SOURCE_VIEW),
        (BRONZE_ALL_SOURCES_NAME, BRONZE_ALL_SOURCES_VIEW),
    ]
    for name, sql in views:
        ensure_unused(args, BRONZE_DATABASE, name)
        execute(
            args,
            name=name,
            sql=sql,
            database=BRONZE_DATABASE,
        )


def update_source_views(args: argparse.Namespace) -> None:
    views = [
        (BRONZE_CONTROL_NAME, BRONZE_CONTROL_VIEW),
        (BRONZE_QU_SOURCE_NAME, BRONZE_QU_SOURCE_VIEW),
        (BRONZE_HISTORICAL_SOURCE_NAME, BRONZE_HISTORICAL_SOURCE_VIEW),
        (BRONZE_WEBHOOK_SOURCE_NAME, BRONZE_WEBHOOK_SOURCE_VIEW),
        (BRONZE_ALL_SOURCES_NAME, BRONZE_ALL_SOURCES_VIEW),
    ]
    for name, sql in views:
        current = catalog_object(args, BRONZE_DATABASE, name)
        if current is None or current.get("TableType") != "VIRTUAL_VIEW":
            raise RuntimeError(
                f"Refusing to replace non-v1 view target: {BRONZE_DATABASE}.{name}"
            )
        replace_sql = sql.replace("CREATE VIEW", "CREATE OR REPLACE VIEW", 1)
        execute(
            args,
            name=f"replace_{name}",
            sql=replace_sql,
            database=BRONZE_DATABASE,
        )


def create_silver(args: argparse.Namespace) -> None:
    if catalog_object(args, BRONZE_DATABASE, BRONZE_ALL_SOURCES_NAME) is None:
        raise RuntimeError(f"Required source view is missing: {BRONZE_ALL_SOURCES}")

    targets = [
        (SILVER_QUALITY_NAME, "silver/dunn_brothers/checks_v1/source_day_quality/"),
        (SILVER_CANONICAL_NAME, "silver/dunn_brothers/checks_v1/canonical/"),
        (SILVER_QUARANTINE_NAME, "silver/dunn_brothers/checks_v1/quarantine/"),
        (
            SILVER_VALIDATION_NAME,
            "silver/dunn_brothers/checks_v1/validation_store_day/",
        ),
    ]
    for name, prefix in targets:
        ensure_unused(args, SILVER_DATABASE, name)
        ensure_empty_prefix(args, prefix)

    statements = [
        (SILVER_QUALITY_NAME, SILVER_QUALITY_CTAS),
        (SILVER_CANONICAL_NAME, SILVER_CANONICAL_CTAS),
        (SILVER_QUARANTINE_NAME, SILVER_QUARANTINE_CTAS),
        (SILVER_VALIDATION_NAME, SILVER_VALIDATION_CTAS),
    ]
    for name, sql in statements:
        execute(
            args,
            name=name,
            sql=sql,
            database=SILVER_DATABASE,
        )


def rebuild_silver(args: argparse.Namespace) -> None:
    targets = [
        (SILVER_QUALITY_NAME, SILVER_QUALITY_LOCATION),
        (SILVER_CANONICAL_NAME, SILVER_CANONICAL_LOCATION),
        (SILVER_QUARANTINE_NAME, SILVER_QUARANTINE_LOCATION),
        (SILVER_VALIDATION_NAME, SILVER_VALIDATION_LOCATION),
    ]
    for name, expected_location in targets:
        current = catalog_object(args, SILVER_DATABASE, name)
        if current is None:
            raise RuntimeError(
                f"Refusing rebuild; target is missing: {SILVER_DATABASE}.{name}"
            )
        actual_location = str(
            (current.get("StorageDescriptor") or {}).get("Location") or ""
        ).rstrip("/")
        table_type = str((current.get("Parameters") or {}).get("table_type") or "")
        if actual_location != expected_location.rstrip("/") or table_type != "ICEBERG":
            raise RuntimeError(
                "Refusing rebuild for non-owned target: "
                f"{SILVER_DATABASE}.{name} at {actual_location} ({table_type})"
            )

    for name, _ in reversed(targets):
        execute(
            args,
            name=f"drop_{name}",
            sql=f"DROP TABLE {SILVER_DATABASE}.{name}",
            database=SILVER_DATABASE,
        )

    for _, location in targets:
        completed = run(
            [
                "aws",
                "s3",
                "rm",
                location,
                "--recursive",
                "--profile",
                args.profile,
                "--region",
                args.region,
                "--only-show-errors",
            ],
            check=False,
        )
        if completed.returncode != 0:
            detail = completed.stderr.strip() or completed.stdout.strip()
            raise RuntimeError(f"Failed to clear owned prefix {location}: {detail}")

    create_silver(args)


def validate(args: argparse.Namespace, names: list[str]) -> None:
    for name in names:
        if name.startswith("raw_"):
            database = RAW_DATABASE
        elif name.startswith("silver_"):
            database = SILVER_DATABASE
        else:
            database = BRONZE_DATABASE
        execution = execute(
            args,
            name=f"validate_{name}",
            sql=VALIDATION_QUERIES[name].strip(),
            database=database,
        )
        rows = query_rows(args, execution.query_id)
        print(json.dumps({"validation": name, "rows": rows}), flush=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default=AWS_PROFILE)
    parser.add_argument("--region", default=AWS_REGION)
    parser.add_argument("--workgroup", default=ATHENA_WORKGROUP)
    parser.add_argument(
        "--phase",
        choices=(
            "raw",
            "bronze",
            "sources",
            "update-sources",
            "silver",
            "rebuild-silver",
            "all",
            "validate",
            "audit",
        ),
        default="validate",
    )
    parser.add_argument("--print-sql", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.print_sql:
        print("-- Raw TLOG\n" + RAW_TLOG_DDL)
        print("\n-- Raw control\n" + RAW_CONTROL_DDL)
        print("\n-- Bronze historical checks\n" + BRONZE_HISTORICAL_CTAS)
        print("\n-- Bronze typed control\n" + BRONZE_CONTROL_VIEW)
        print("\n-- Bronze QU adapter\n" + BRONZE_QU_SOURCE_VIEW)
        print("\n-- Bronze historical Plum adapter\n" + BRONZE_HISTORICAL_SOURCE_VIEW)
        print("\n-- Bronze webhook adapter\n" + BRONZE_WEBHOOK_SOURCE_VIEW)
        print("\n-- Bronze all sources\n" + BRONZE_ALL_SOURCES_VIEW)
        print("\n-- Silver source-day quality\n" + SILVER_QUALITY_CTAS)
        print("\n-- Silver canonical checks\n" + SILVER_CANONICAL_CTAS)
        print("\n-- Silver quarantine\n" + SILVER_QUARANTINE_CTAS)
        print("\n-- Silver validation\n" + SILVER_VALIDATION_CTAS)
        return 0

    before = protected_fingerprints(args)
    if args.phase in {"raw", "all"}:
        create_raw(args)
        validate(args, ["raw_tlog", "raw_control"])
    if args.phase in {"bronze", "all"}:
        create_bronze(args)
        validate(args, ["bronze_historical"])
    if args.phase in {"sources", "all"}:
        create_source_views(args)
        validate(args, ["bronze_sources"])
    if args.phase == "update-sources":
        update_source_views(args)
        validate(args, ["bronze_sources"])
    if args.phase in {"silver", "all"}:
        create_silver(args)
        validate(
            args,
            [
                "silver_quality",
                "silver_canonical",
                "silver_quarantine",
                "silver_validation",
            ],
        )
    if args.phase == "rebuild-silver":
        rebuild_silver(args)
        validate(
            args,
            [
                "silver_quality",
                "silver_canonical",
                "silver_quarantine",
                "silver_validation",
            ],
        )
    if args.phase == "validate":
        validate(args, list(VALIDATION_QUERIES))
    if args.phase == "audit":
        validate(
            args,
            [
                "silver_monthly_audit",
                "silver_missing_detail",
                "silver_review_detail",
            ],
        )
    verify_protected(args, before)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise
    except Exception as error:
        print(f"ERROR: {error}", file=sys.stderr)
        raise SystemExit(1)
