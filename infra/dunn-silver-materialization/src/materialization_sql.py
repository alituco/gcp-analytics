"""Athena SQL for the Dunn Brothers canonical-check materializer."""

from __future__ import annotations

from datetime import date

CONTROL_VIEW = "gcp_bronze.dunn_check_daily_control_typed_v1"
ALL_SOURCES_VIEW = "gcp_bronze.dunn_checks_all_sources_v1"
REPAIR_SOURCE_VIEW = "gcp_bronze.dunn_checks_plum_targeted_repair_source_v1"

QUALITY_TABLE = "gcp_silver.dunn_check_source_day_quality_v1"
CANONICAL_TABLE = "gcp_silver.dunn_checks_canonical_v1"
QUARANTINE_TABLE = "gcp_silver.dunn_checks_quarantine_v1"
VALIDATION_TABLE = "gcp_silver.dunn_check_validation_store_day_v1"

TARGET_LOCATIONS = {
    QUALITY_TABLE: (
        "s3://gcp-lake-dev/silver/dunn_brothers/audit/"
        "source_day_quality_v1"
    ),
    CANONICAL_TABLE: (
        "s3://gcp-lake-dev/silver/dunn_brothers/materialized/checks_v1"
    ),
    QUARANTINE_TABLE: (
        "s3://gcp-lake-dev/silver/dunn_brothers/audit/quarantine_v1"
    ),
    VALIDATION_TABLE: (
        "s3://gcp-lake-dev/silver/dunn_brothers/audit/"
        "validation_store_day_v1"
    ),
}


def date_text(value: str) -> str:
    """Validate an ISO date before placing it in generated SQL."""

    return date.fromisoformat(str(value).strip()).isoformat()


def _predicate(column: str, start_date: str, end_date: str) -> str:
    start = date_text(start_date)
    end = date_text(end_date)
    if start > end:
        raise ValueError("start_date must be on or before end_date")
    return f"{column} BETWEEN DATE '{start}' AND DATE '{end}'"


def required_control_rows_sql(start_date: str, end_date: str) -> str:
    control_predicate = _predicate(
        "control.business_date", start_date, end_date
    )
    repair_predicate = _predicate("busi_date", start_date, end_date)
    return f"""
WITH repair_days AS (
  SELECT DISTINCT
    store_id,
    busi_date AS business_date
  FROM {REPAIR_SOURCE_VIEW}
  WHERE {repair_predicate}
)
SELECT
  control.*,
  CASE
    WHEN repair.store_id IS NOT NULL THEN 'plum_targeted_repair'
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
    WHEN repair.store_id IS NOT NULL
      THEN 'Audited direct Plum repair for a missing or severely partial webhook store-day.'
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
FROM {CONTROL_VIEW} AS control
LEFT JOIN repair_days AS repair
  ON repair.store_id = control.store_id
 AND repair.business_date = control.business_date
WHERE {control_predicate}
""".strip()


def quality_rows_sql(start_date: str, end_date: str) -> str:
    required = required_control_rows_sql(start_date, end_date)
    source_predicate = _predicate("busi_date", start_date, end_date)
    return f"""
WITH expected AS (
  {required}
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
  FROM {ALL_SOURCES_VIEW}
  WHERE {source_predicate}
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
  CAST(current_timestamp AS TIMESTAMP(3)) AS materialized_at
FROM combined
""".strip()


def canonical_rows_sql(start_date: str, end_date: str) -> str:
    source_predicate = _predicate("source.busi_date", start_date, end_date)
    quality_predicate = _predicate(
        "quality.business_date", start_date, end_date
    )
    return f"""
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
  CAST(current_timestamp AS TIMESTAMP(3)) AS materialized_at
FROM {ALL_SOURCES_VIEW} AS source
INNER JOIN {QUALITY_TABLE} AS quality
  ON quality.store_id = source.store_id
 AND quality.business_date = source.busi_date
 AND quality.source_dataset = source.source_dataset
 AND quality.is_required_source
 AND quality.source_store_day_present
WHERE {source_predicate}
  AND {quality_predicate}
""".strip()


def quarantine_rows_sql(start_date: str, end_date: str) -> str:
    required = required_control_rows_sql(start_date, end_date)
    source_predicate = _predicate("source.busi_date", start_date, end_date)
    return f"""
WITH expected AS (
  {required}
)
SELECT
  source.*,
  expected.required_source_dataset,
  CASE
    WHEN expected.store_id IS NULL THEN 'no_control_store_day'
    ELSE 'outside_authoritative_source_window'
  END AS quarantine_reason,
  CAST(current_timestamp AS TIMESTAMP(3)) AS quarantined_at
FROM {ALL_SOURCES_VIEW} AS source
LEFT JOIN expected
  ON expected.store_id = source.store_id
 AND expected.business_date = source.busi_date
WHERE {source_predicate}
  AND (
    expected.store_id IS NULL
    OR source.source_dataset <> expected.required_source_dataset
  )
""".strip()


def validation_rows_sql(start_date: str, end_date: str) -> str:
    predicate = _predicate("business_date", start_date, end_date)
    return f"""
SELECT *
FROM {QUALITY_TABLE}
WHERE is_required_source
  AND {predicate}
""".strip()


def delete_window_sql(
    table: str, date_column: str, start_date: str, end_date: str
) -> str:
    if table not in TARGET_LOCATIONS:
        raise ValueError(f"Unsupported target table: {table}")
    if date_column not in {"business_date", "busi_date"}:
        raise ValueError(f"Unsupported date column: {date_column}")
    return f"DELETE FROM {table} WHERE {_predicate(date_column, start_date, end_date)}"


def insert_sql(table: str, rows_sql: str) -> str:
    if table not in TARGET_LOCATIONS:
        raise ValueError(f"Unsupported target table: {table}")
    return f"INSERT INTO {table}\n{rows_sql.strip()}"


def preflight_sql(start_date: str, end_date: str) -> str:
    control_predicate = _predicate("business_date", start_date, end_date)
    source_predicate = _predicate("busi_date", start_date, end_date)
    return f"""
WITH control AS (
  SELECT
    count(*) AS control_rows,
    count(DISTINCT store_id) AS control_stores,
    min(business_date) AS control_min_date,
    max(business_date) AS control_max_date
  FROM {CONTROL_VIEW}
  WHERE {control_predicate}
),
sources AS (
  SELECT
    count(*) AS source_rows,
    count(DISTINCT store_id) AS source_stores,
    min(busi_date) AS source_min_date,
    max(busi_date) AS source_max_date,
    max(CASE WHEN source_dataset = 'anyconnector_webhook' THEN busi_date END)
      AS webhook_max_date
  FROM {ALL_SOURCES_VIEW}
  WHERE {source_predicate}
)
SELECT *
FROM control
CROSS JOIN sources
""".strip()


def post_refresh_validation_sql(start_date: str, end_date: str) -> str:
    quality_predicate = _predicate("business_date", start_date, end_date)
    canonical_predicate = _predicate("busi_date", start_date, end_date)
    quarantine_predicate = _predicate("busi_date", start_date, end_date)
    validation_predicate = _predicate("business_date", start_date, end_date)
    expected_end = date_text(end_date)
    return f"""
WITH quality AS (
  SELECT
    count(*) AS rows,
    count(DISTINCT concat(
      store_id, '|', CAST(business_date AS VARCHAR), '|', source_dataset
    )) AS keys,
    count_if(is_required_source) AS required_rows
  FROM {QUALITY_TABLE}
  WHERE {quality_predicate}
),
canonical AS (
  SELECT
    count(*) AS rows,
    count(DISTINCT source_record_key) AS keys,
    COALESCE(sum(
      CASE WHEN report_sales_eligible THEN report_net_sales_cents ELSE 0 END
    ), 0) AS sales_cents
  FROM {CANONICAL_TABLE}
  WHERE {canonical_predicate}
),
canonical_expected AS (
  SELECT
    count(*) AS rows,
    count(DISTINCT source.source_record_key) AS keys,
    COALESCE(sum(
      CASE WHEN source.report_sales_eligible
        THEN source.report_net_sales_cents ELSE 0 END
    ), 0) AS sales_cents
  FROM {ALL_SOURCES_VIEW} AS source
  INNER JOIN {QUALITY_TABLE} AS selected
    ON selected.store_id = source.store_id
   AND selected.business_date = source.busi_date
   AND selected.source_dataset = source.source_dataset
   AND selected.is_required_source
   AND selected.source_store_day_present
  WHERE {_predicate('source.busi_date', start_date, end_date)}
    AND {_predicate('selected.business_date', start_date, end_date)}
),
quarantine AS (
  SELECT count(*) AS rows
  FROM {QUARANTINE_TABLE}
  WHERE {quarantine_predicate}
),
quarantine_expected AS (
  SELECT count(*) AS rows
  FROM {ALL_SOURCES_VIEW} AS source
  LEFT JOIN {QUALITY_TABLE} AS selected
    ON selected.store_id = source.store_id
   AND selected.business_date = source.busi_date
   AND selected.source_dataset = source.source_dataset
  WHERE {_predicate('source.busi_date', start_date, end_date)}
    AND COALESCE(selected.is_required_source, false) = false
),
validation AS (
  SELECT
    count(*) AS rows,
    max(business_date) AS max_business_date
  FROM {VALIDATION_TABLE}
  WHERE {validation_predicate}
)
SELECT
  quality.rows > 0 AS quality_has_rows,
  quality.rows = quality.keys AS quality_keys_unique,
  canonical.rows = canonical_expected.rows AS canonical_rows_match,
  canonical.keys = canonical_expected.keys AS canonical_keys_match,
  canonical.rows = canonical.keys AS canonical_keys_unique,
  canonical.sales_cents = canonical_expected.sales_cents
    AS canonical_sales_match,
  quarantine.rows = quarantine_expected.rows AS quarantine_rows_match,
  validation.rows = quality.required_rows AS validation_rows_match,
  validation.max_business_date = DATE '{expected_end}'
    AS validation_reaches_end_date,
  quality.rows AS quality_rows,
  canonical.rows AS canonical_rows,
  quarantine.rows AS quarantine_rows,
  validation.rows AS validation_rows
FROM quality
CROSS JOIN canonical
CROSS JOIN canonical_expected
CROSS JOIN quarantine
CROSS JOIN quarantine_expected
CROSS JOIN validation
""".strip()


def refresh_statements(
    start_date: str, end_date: str
) -> list[tuple[str, str]]:
    return [
        (
            "delete_quality",
            delete_window_sql(
                QUALITY_TABLE,
                "business_date",
                start_date,
                end_date,
            ),
        ),
        (
            "insert_quality",
            insert_sql(QUALITY_TABLE, quality_rows_sql(start_date, end_date)),
        ),
        (
            "delete_canonical",
            delete_window_sql(
                CANONICAL_TABLE, "busi_date", start_date, end_date
            ),
        ),
        (
            "insert_canonical",
            insert_sql(
                CANONICAL_TABLE, canonical_rows_sql(start_date, end_date)
            ),
        ),
        (
            "delete_quarantine",
            delete_window_sql(
                QUARANTINE_TABLE, "busi_date", start_date, end_date
            ),
        ),
        (
            "insert_quarantine",
            insert_sql(
                QUARANTINE_TABLE, quarantine_rows_sql(start_date, end_date)
            ),
        ),
        (
            "delete_validation",
            delete_window_sql(
                VALIDATION_TABLE,
                "business_date",
                start_date,
                end_date,
            ),
        ),
        (
            "insert_validation",
            insert_sql(
                VALIDATION_TABLE, validation_rows_sql(start_date, end_date)
            ),
        ),
    ]
