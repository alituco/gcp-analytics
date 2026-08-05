"""Table inventory and Athena SQL for the source-faithful Olo Silver layer."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date

IDENTIFIER_RE = re.compile(r"^[a-z_][a-z0-9_]*$")
QUALIFIED_NAME_RE = re.compile(r"^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$")
S3_LOCATION_RE = re.compile(r"^s3://[a-z0-9][a-z0-9.-]*/[A-Za-z0-9_./=-]+/$")
TYPE_RE = re.compile(r"^[a-zA-Z0-9_(),.<>: ]+$")


@dataclass(frozen=True)
class TableSpec:
    source_table: str
    target_table: str
    location: str
    refresh_strategy: str = "order"

    @property
    def source(self) -> str:
        return f"gcp_bronze.{self.source_table}"

    @property
    def target(self) -> str:
        return f"gcp_silver.{self.target_table}"

    def validated(self) -> "TableSpec":
        qualified_name(self.source)
        qualified_name(self.target)
        s3_location(self.location)
        if self.refresh_strategy not in {"order", "landing_date", "full"}:
            raise ValueError(
                f"Invalid refresh strategy for {self.target}: "
                f"{self.refresh_strategy!r}"
            )
        return self


TABLE_SPECS = (
    TableSpec(
        "olo_customer_login_providers",
        "olo_customer_login_providers_v1",
        "s3://gcp-lake-dev/silver_secure/olo/customer_login_providers_v1/",
    ),
    TableSpec(
        "olo_customers_secure",
        "olo_customers_secure_v1",
        "s3://gcp-lake-dev/silver_secure/olo/customers_v1/",
    ),
    TableSpec(
        "olo_delivery_addresses_secure",
        "olo_delivery_addresses_secure_v1",
        "s3://gcp-lake-dev/silver_secure/olo/delivery_addresses_v1/",
    ),
    TableSpec(
        "olo_item_custom_values",
        "olo_item_custom_values_v1",
        "s3://gcp-lake-dev/silver/olo/item_custom_values_v1/",
    ),
    TableSpec(
        "olo_modifier_custom_fields",
        "olo_modifier_custom_fields_v1",
        "s3://gcp-lake-dev/silver/olo/modifier_custom_fields_v1/",
    ),
    TableSpec(
        "olo_order_coupons",
        "olo_order_coupons_v1",
        "s3://gcp-lake-dev/silver/olo/order_coupons_v1/",
    ),
    TableSpec(
        "olo_order_custom_fees",
        "olo_order_custom_fees_v1",
        "s3://gcp-lake-dev/silver/olo/order_custom_fees_v1/",
    ),
    TableSpec(
        "olo_order_custom_fields",
        "olo_order_custom_fields_v1",
        "s3://gcp-lake-dev/silver/olo/order_custom_fields_v1/",
    ),
    TableSpec(
        "olo_order_donations",
        "olo_order_donations_v1",
        "s3://gcp-lake-dev/silver/olo/order_donations_v1/",
    ),
    TableSpec(
        "olo_order_items",
        "olo_order_items_v1",
        "s3://gcp-lake-dev/silver/olo/order_items_v1/",
    ),
    TableSpec(
        "olo_order_modifiers",
        "olo_order_modifiers_v1",
        "s3://gcp-lake-dev/silver/olo/order_modifiers_v1/",
    ),
    TableSpec(
        "olo_order_raw_payloads",
        "olo_order_raw_payloads_secure_v1",
        "s3://gcp-lake-dev/silver_secure/olo/order_raw_payloads_v1/",
        "landing_date",
    ),
    TableSpec(
        "olo_order_replacements",
        "olo_order_replacements_v1",
        "s3://gcp-lake-dev/silver/olo/order_replacements_v1/",
    ),
    TableSpec(
        "olo_orders_clean",
        "olo_orders_v1",
        "s3://gcp-lake-dev/silver/olo/orders_v1/",
    ),
    TableSpec(
        "olo_payments",
        "olo_payments_v1",
        "s3://gcp-lake-dev/silver/olo/payments_v1/",
    ),
    TableSpec(
        "olo_store_vendor_map",
        "olo_store_vendor_map_v1",
        "s3://gcp-lake-dev/silver/olo/store_vendor_map_v1/",
        "full",
    ),
)


def identifier(value: str) -> str:
    normalized = str(value).strip().lower()
    if not IDENTIFIER_RE.fullmatch(normalized):
        raise ValueError(f"Invalid Athena identifier: {value!r}")
    return normalized


def qualified_name(value: str) -> str:
    normalized = str(value).strip().lower()
    if not QUALIFIED_NAME_RE.fullmatch(normalized):
        raise ValueError(f"Invalid qualified Athena name: {value!r}")
    return normalized


def s3_location(value: str) -> str:
    normalized = str(value).strip()
    if not S3_LOCATION_RE.fullmatch(normalized):
        raise ValueError(f"Invalid S3 location: {value!r}")
    return normalized


def date_text(value: str) -> str:
    return date.fromisoformat(str(value).strip()).isoformat()


def column_type(value: str) -> str:
    normalized = str(value).strip().lower()
    if not normalized or not TYPE_RE.fullmatch(normalized):
        raise ValueError(f"Invalid Athena column type: {value!r}")
    return normalized


def validated_columns(columns: list[tuple[str, str]]) -> list[tuple[str, str]]:
    if not columns:
        raise ValueError("A materialized table must have source columns")
    result = [(identifier(name), column_type(kind)) for name, kind in columns]
    names = [name for name, _ in result]
    if len(names) != len(set(names)):
        raise ValueError("Duplicate source columns are not allowed")
    if "landing_date" not in names:
        raise ValueError("Every Olo source table must retain landing_date")
    if "raw_row_hash" not in names:
        raise ValueError("Every Olo source table must retain raw_row_hash")
    return result


def bootstrap_sql(spec: TableSpec, columns: list[tuple[str, str]]) -> str:
    spec.validated()
    selected = ",\n  ".join(name for name, _ in validated_columns(columns))
    return f"""
CREATE TABLE {spec.target}
WITH (
  table_type = 'ICEBERG',
  location = '{spec.location}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(landing_date)']
) AS
SELECT
  {selected},
  CAST(current_timestamp AS timestamp(3)) AS silvered_at
FROM {spec.source}
""".strip()


def add_columns_sql(spec: TableSpec, columns: list[tuple[str, str]]) -> str:
    spec.validated()
    additions = ",\n  ".join(
        f"{identifier(name)} {column_type(kind)}" for name, kind in columns
    )
    if not additions:
        raise ValueError("At least one column is required")
    return f"ALTER TABLE {spec.target} ADD COLUMNS (\n  {additions}\n)"


def _date_predicate(start_date: str, end_date: str, alias: str = "") -> str:
    start = date_text(start_date)
    end = date_text(end_date)
    if start > end:
        raise ValueError("start_date must be on or before end_date")
    prefix = f"{identifier(alias)}." if alias else ""
    return f"{prefix}landing_date BETWEEN DATE '{start}' AND DATE '{end}'"


def touched_orders_sql(start_date: str, end_date: str) -> str:
    predicate = _date_predicate(start_date, end_date)
    return f"""
SELECT DISTINCT order_id
FROM gcp_bronze.olo_order_raw_payloads
WHERE {predicate}
  AND order_id IS NOT NULL
""".strip()


def delete_sql(spec: TableSpec, start_date: str, end_date: str) -> str:
    spec.validated()
    if spec.refresh_strategy == "full":
        return f"DELETE FROM {spec.target}"
    if spec.refresh_strategy == "landing_date":
        return f"DELETE FROM {spec.target}\nWHERE " + _date_predicate(
            start_date, end_date
        )
    return f"""
DELETE FROM {spec.target}
WHERE order_id IN (
  {touched_orders_sql(start_date, end_date)}
)
""".strip()


def insert_sql(
    spec: TableSpec,
    columns: list[tuple[str, str]],
    start_date: str,
    end_date: str,
) -> str:
    spec.validated()
    source_columns = [name for name, _ in validated_columns(columns)]
    insert_columns = ", ".join((*source_columns, "silvered_at"))
    selected = ",\n  ".join(f"source.{name}" for name in source_columns)
    if spec.refresh_strategy == "full":
        predicate = ""
    elif spec.refresh_strategy == "landing_date":
        predicate = "\nWHERE " + _date_predicate(start_date, end_date, "source")
    else:
        predicate = f"""
WHERE source.order_id IN (
  {touched_orders_sql(start_date, end_date)}
)"""
    return f"""
INSERT INTO {spec.target} ({insert_columns})
SELECT
  {selected},
  CAST(current_timestamp AS timestamp(3)) AS silvered_at
FROM {spec.source} AS source{predicate}
""".strip()


def validation_sql(spec: TableSpec) -> str:
    spec.validated()
    return f"""
WITH source_stats AS (
  SELECT
    count(*) AS row_count,
    min(landing_date) AS first_landing_date,
    max(landing_date) AS latest_landing_date
  FROM {spec.source}
),
target_stats AS (
  SELECT
    count(*) AS row_count,
    min(landing_date) AS first_landing_date,
    max(landing_date) AS latest_landing_date
  FROM {spec.target}
),
source_hashes AS (
  SELECT raw_row_hash, count(*) AS occurrences
  FROM {spec.source}
  GROUP BY raw_row_hash
),
target_hashes AS (
  SELECT raw_row_hash, count(*) AS occurrences
  FROM {spec.target}
  GROUP BY raw_row_hash
),
hash_differences AS (
  SELECT count(*) AS mismatch_count
  FROM source_hashes
  FULL OUTER JOIN target_hashes
    ON source_hashes.raw_row_hash = target_hashes.raw_row_hash
  WHERE source_hashes.occurrences IS DISTINCT FROM target_hashes.occurrences
)
SELECT
  source_stats.row_count AS source_rows,
  target_stats.row_count AS target_rows,
  source_stats.first_landing_date AS source_first_landing_date,
  target_stats.first_landing_date AS target_first_landing_date,
  source_stats.latest_landing_date AS source_latest_landing_date,
  target_stats.latest_landing_date AS target_latest_landing_date,
  source_stats.row_count = target_stats.row_count AS row_count_matches,
  hash_differences.mismatch_count = 0 AS hash_groups_match,
  source_stats.first_landing_date IS NOT DISTINCT FROM
    target_stats.first_landing_date AS first_date_matches,
  source_stats.latest_landing_date IS NOT DISTINCT FROM
    target_stats.latest_landing_date AS latest_date_matches
FROM source_stats
CROSS JOIN target_stats
CROSS JOIN hash_differences
""".strip()
