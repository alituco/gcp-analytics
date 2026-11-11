"""Athena SQL generation for Rusty Taco Silver materialization."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date

QUALIFIED_NAME_RE = re.compile(r"^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$")
S3_LOCATION_RE = re.compile(r"^s3://[a-z0-9][a-z0-9.-]*/[A-Za-z0-9!_.*'()/=-]+/$")

# raw_json intentionally stays in Raw and the logical source views. The
# materialized tables retain stable S3/record keys for lineage without
# duplicating the largest unstructured column into Silver.
CHECK_COLUMNS = (
    "brand_key",
    "store_id",
    "business_date",
    "check_key",
    "source_system",
    "source_dataset",
    "ingestion_mode",
    "source_check_id",
    "check_num",
    "order_num",
    "opened_at",
    "closed_at",
    "order_type",
    "revenue_center_id",
    "revenue_center_name",
    "employee_id",
    "employee_name",
    "check_status",
    "is_refund",
    "is_void",
    "is_deleted",
    "guest_count",
    "item_count",
    "net_sales_cents",
    "gross_sales_cents",
    "taxes_cents",
    "tips_cents",
    "discounts_cents",
    "service_charges_cents",
    "total_cents",
    "source_record_updated_at",
    "ingested_at",
    "source_s3_uri",
    "source_record_key",
    "selected_source_priority",
    "source_quality",
    "source_needs_review",
    "selection_reason",
    "registry_store_pk",
    "store_display_name",
    "registry_snapshot_date",
    "silver_quality_status",
)

ITEM_SOURCE_COLUMNS = (
    "brand_key",
    "store_id",
    "business_date",
    "check_key",
    "source_system",
    "source_dataset",
    "ingestion_mode",
    "source_check_id",
    "item_key",
    "source_item_id",
    "item_sequence",
    "item_array",
    "item_id",
    "pos_id",
    "item_name",
    "quantity",
    "price_cents",
    "amount_cents",
    "item_discount_cents",
    "ticket_discount_cents",
    "is_deleted",
    "is_edited",
    "item_created_at",
    "source_record_updated_at",
    "ingested_at",
    "source_s3_uri",
    "source_record_key",
    "selected_source_priority",
    "source_quality",
    "source_needs_review",
    "selection_reason",
    "registry_store_pk",
    "store_display_name",
    "registry_snapshot_date",
    "silver_quality_status",
)

# Additive output only: these fields do not exist on the logical source view
# and must never participate in the original occurrence ordering.
ITEM_CONTEXT_COLUMNS = (
    "combo_context_status",
    "parent_item_id",
    "parent_item_name",
)
# Core provenance, not enrichment output: every item carries the fingerprint
# of its complete logical check snapshot (including raw parent/sibling claims).
ITEM_SNAPSHOT_COLUMNS = ("item_context_snapshot_id",)
ITEM_SCHEMA_COLUMNS = (*ITEM_CONTEXT_COLUMNS, *ITEM_SNAPSHOT_COLUMNS)
ITEM_COLUMNS = (*ITEM_SOURCE_COLUMNS, *ITEM_CONTEXT_COLUMNS, *ITEM_SNAPSHOT_COLUMNS)

AGGREGATE_COLUMNS = (
    "brand_key",
    "store_id",
    "business_date",
    "check_count",
    "check_sales_cents",
    "item_rows",
    "item_check_count",
    "item_sales_cents",
    "reconciled_item_sales_cents",
    "excluded_gift_card_cents",
    "excluded_dispatch_tip_cents",
    "source_checks_materialized_at",
    "source_items_materialized_at",
    "materialized_at",
)


@dataclass(frozen=True)
class MaterializationConfig:
    source_checks_view: str
    source_items_view: str
    target_checks_table: str
    target_items_table: str
    target_aggregate_table: str
    checks_location: str
    items_location: str
    aggregate_location: str

    def validated(self) -> "MaterializationConfig":
        for value in (
            self.source_checks_view,
            self.source_items_view,
            self.target_checks_table,
            self.target_items_table,
            self.target_aggregate_table,
        ):
            qualified_name(value)
        for value in (
            self.checks_location,
            self.items_location,
            self.aggregate_location,
        ):
            s3_location(value)
        return self


def qualified_name(value: str) -> str:
    normalized = str(value).strip().lower()
    if not QUALIFIED_NAME_RE.fullmatch(normalized):
        raise ValueError(f"Invalid qualified Athena name: {value!r}")
    return normalized


def s3_location(value: str) -> str:
    normalized = str(value).strip()
    if not S3_LOCATION_RE.fullmatch(normalized):
        raise ValueError(f"Invalid S3 table location: {value!r}")
    return normalized


def date_text(value: str) -> str:
    return date.fromisoformat(str(value).strip()).isoformat()


def _date_predicate(start_date: str, end_date: str, alias: str = "") -> str:
    start = date_text(start_date)
    end = date_text(end_date)
    if start > end:
        raise ValueError("start_date must be on or before end_date")
    column = f"{alias}.business_date" if alias else "business_date"
    return f"{column} BETWEEN DATE '{start}' AND DATE '{end}'"


def _select_columns(columns: tuple[str, ...], alias: str = "") -> str:
    prefix = f"{alias}." if alias else ""
    return ",\n  ".join(f"{prefix}{column}" for column in columns)


def _ctas_sql(
    source: str,
    target: str,
    location: str,
    columns: tuple[str, ...],
    start_date: str,
    end_date: str,
) -> str:
    source = qualified_name(source)
    target = qualified_name(target)
    location = s3_location(location)
    predicate = _date_predicate(start_date, end_date)
    selected = _select_columns(columns)
    return f"""
CREATE TABLE {target}
WITH (
  table_type = 'ICEBERG',
  location = '{location}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(business_date)']
) AS
SELECT
  {selected},
  CAST(current_timestamp AS timestamp(3)) AS materialized_at
FROM {source}
WHERE {predicate}
""".strip()


def checks_bootstrap_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    return _ctas_sql(
        config.source_checks_view,
        config.target_checks_table,
        config.checks_location,
        CHECK_COLUMNS,
        start_date,
        end_date,
    )


def items_bootstrap_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    target = qualified_name(config.target_items_table)
    location = s3_location(config.items_location)
    source = items_normalized_source_sql(config, start_date, end_date, include_context=False)
    return f"""
CREATE TABLE {target}
WITH (
  table_type = 'ICEBERG',
  location = '{location}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(business_date)']
) AS
{source}
""".strip()


def _merge_sql(
    source: str,
    target: str,
    columns: tuple[str, ...],
    key_columns: tuple[str, ...],
    start_date: str,
    end_date: str,
) -> str:
    source = qualified_name(source)
    target = qualified_name(target)
    predicate = _date_predicate(start_date, end_date)
    all_columns = (*columns, "materialized_at")
    selected = _select_columns(columns)
    match = " AND ".join(f"target.{key} = source.{key}" for key in key_columns)
    update_columns = tuple(
        column for column in all_columns if column not in key_columns
    )
    updates = ",\n  ".join(
        f"{column} = source.{column}" for column in update_columns
    )
    insert_columns = ", ".join(all_columns)
    insert_values = ", ".join(f"source.{column}" for column in all_columns)
    return f"""
MERGE INTO {target} AS target
USING (
  SELECT
    {selected},
    CAST(current_timestamp AS timestamp(3)) AS materialized_at
  FROM {source}
  WHERE {predicate}
) AS source
ON {match}
WHEN MATCHED THEN UPDATE SET
  {updates}
WHEN NOT MATCHED THEN INSERT ({insert_columns})
VALUES ({insert_values})
""".strip()


def checks_merge_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    return _merge_sql(
        config.source_checks_view,
        config.target_checks_table,
        CHECK_COLUMNS,
        ("brand_key", "store_id", "business_date", "check_key"),
        start_date,
        end_date,
    )


def _item_source_ctes(
    config: MaterializationConfig, start_date: str, end_date: str,
    *, current_packets_only: bool = False, include_context: bool = True,
) -> str:
    """Preserve every source occurrence without exporting its raw JSON.

    Plum unique_id + jn is not a unique occurrence identity. In the observed
    collision, two legitimate entries differed only in their cjn references.
    Array ordinality is not available in the existing logical view, so assign
    deterministic occurrence numbers by original JSON and lineage. Equal JSON
    copies are retained too; their relative order is immaterial because all
    their persisted values are identical. Full-check reconciliation below
    removes obsolete keys when a later winning snapshot changes occurrences.
    """
    config.validated()
    source = qualified_name(config.source_items_view)
    predicate = _date_predicate(start_date, end_date)
    if current_packets_only:
        predicate += " AND source_dataset = 'plum_current_packets'"
    selected = _select_columns(ITEM_SOURCE_COLUMNS)
    normalized = ",\n  ".join(
        (
            "CASE WHEN source_dataset = 'plum_current_packets' "
            "THEN concat(item_key, '|occurrence-v1:', "
            "CAST(_occurrence AS VARCHAR)) ELSE item_key END AS item_key"
        )
        if column == "item_key" else column
        for column in ITEM_SOURCE_COLUMNS
    )
    # Explicit text casts support DATE/TIMESTAMP fields in Athena's JSON cast;
    # ROW preserves nulls and field boundaries before hashing.
    snapshot_fields = ", ".join(
        f"CAST({column} AS VARCHAR)"
        for column in (*ITEM_SOURCE_COLUMNS, "_identity_raw_json")
    )
    identity_ctes = f"""
item_source_rows AS (
  SELECT
    {selected},
    raw_json AS _identity_raw_json
  FROM {source}
  WHERE {predicate}
),
item_source_ranked AS (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY brand_key, store_id, business_date, item_key
      ORDER BY source_s3_uri, source_record_key,
        COALESCE(_identity_raw_json, ''), item_name,
        quantity, amount_cents, source_record_updated_at, ingested_at
    ) AS _occurrence
  FROM item_source_rows
),
item_snapshot_rows AS (
  SELECT *, to_hex(sha256(to_utf8(json_format(CAST(
    ROW({snapshot_fields}) AS JSON
  ))))) AS _snapshot_row_hash
  FROM item_source_ranked
),
item_snapshot_fingerprints AS (
  SELECT *, to_hex(sha256(to_utf8(array_join(array_sort(array_agg(
    _snapshot_row_hash
  ) OVER (PARTITION BY brand_key, store_id, business_date, check_key)), ''))))
    AS item_context_snapshot_id
  FROM item_snapshot_rows
)
""".strip()
    if not include_context:
        placeholders = ",\n    ".join(
            ("CAST('unknown' AS VARCHAR)" if column == "combo_context_status"
             else "CAST(NULL AS VARCHAR)") + f" AS {column}"
            for column in ITEM_CONTEXT_COLUMNS
        )
        return f"""{identity_ctes},
desired_items AS (
  SELECT {normalized},
    {placeholders},
    item_context_snapshot_id,
    CAST(current_timestamp AS timestamp(3)) AS materialized_at
  FROM item_snapshot_fingerprints
)
""".strip()
    return f"""{identity_ctes},
item_source_occurrences AS (
  SELECT
    {normalized},
    _occurrence,
    item_context_snapshot_id,
    TRY(json_parse(_identity_raw_json)) AS _context_json
  FROM item_snapshot_fingerprints
),
{_item_context_ctes()},
desired_items AS (
  SELECT
    {_select_columns(ITEM_SOURCE_COLUMNS)},
    _context_status AS combo_context_status,
    CASE WHEN _context_status = 'linked' THEN _parent_item_id END AS parent_item_id,
    CASE WHEN _context_status = 'linked' THEN _parent_item_name END AS parent_item_name,
    item_context_snapshot_id,
    CAST(current_timestamp AS timestamp(3)) AS materialized_at
  FROM item_context_resolved
)
""".strip()


def _item_context_ctes() -> str:
    """Immediate receipt parents, without changing item identity or cardinality.

    Verified current packets use positive native jn references (not array
    positions). An absent pjn means no parent only for this supported object
    shape, with no contrary cjn claim. Other source formats remain unknown.
    """
    scope = "brand_key, store_id, business_date, check_key, source_dataset, source_s3_uri"
    return rf"""
item_context_parsed AS (
  SELECT *,
    TRY_CAST(json_extract_scalar(_context_json, '$.jn') AS BIGINT) AS _context_jn,
    TRY_CAST(json_extract_scalar(_context_json, '$.pjn') AS BIGINT) AS _context_pjn,
    json_extract(_context_json, '$.pjn') IS NOT NULL AS _context_pjn_present,
    COALESCE(json_extract_scalar(_context_json, '$.cjn'),
      json_format(json_extract(_context_json, '$.cjn'))) AS _context_children,
    COALESCE(NULLIF(TRIM(pos_id), ''), NULLIF(TRIM(item_id), '')) AS _context_item_id,
    COALESCE(source_dataset = 'plum_current_packets'
      AND NULLIF(source_s3_uri, '') IS NOT NULL
      AND json_extract_scalar(_context_json, '$.buttonName') = item_name
      AND COALESCE(NULLIF(TRIM(json_extract_scalar(_context_json, '$.posID')), ''),
        NULLIF(TRIM(json_extract_scalar(_context_json, '$.itemID')), ''))
        = COALESCE(NULLIF(TRIM(pos_id), ''), NULLIF(TRIM(item_id), ''))
      AND NULLIF(TRIM(item_name), '') IS NOT NULL, false) AS _context_supported
  FROM item_source_occurrences
),
item_context_metadata AS (
  SELECT *,
    _context_children IS NULL OR regexp_like(_context_children,
      '^\[\s*([1-9][0-9]*\s*(,\s*[1-9][0-9]*\s*)*)?\]$') AS _context_children_valid,
    concat(',', regexp_replace(_context_children, '[\[\]\s]', ''), ',') AS _context_child_list
  FROM item_context_parsed
),
item_context_rows AS (
  SELECT *,
    count(*) OVER (PARTITION BY {scope}, _context_jn) AS _context_jn_count,
    min(CASE WHEN _context_supported AND _context_children_valid
      AND (NOT _context_pjn_present OR (_context_pjn > 0 AND _context_pjn < _context_jn))
      THEN 1 ELSE 0 END) OVER (PARTITION BY {scope}) AS _context_check_valid
  FROM item_context_metadata
),
item_context_receipts AS (
  SELECT *, array_agg(CAST(ROW(
    _context_jn, _context_pjn, _context_jn_count, _context_item_id,
    item_name, _context_children, _context_child_list, is_deleted,
    _context_supported, _context_children_valid
  ) AS ROW(jn BIGINT, pjn BIGINT, jn_count BIGINT, item_id VARCHAR,
    item_name VARCHAR, children VARCHAR, child_list VARCHAR, deleted BOOLEAN,
    supported BOOLEAN, children_valid BOOLEAN))) OVER (PARTITION BY {scope})
    AS _context_receipt_items
  FROM item_context_rows
),
item_context_candidates AS (
  SELECT *, filter(_context_receipt_items, parent ->
    _context_supported AND parent.supported AND _context_jn > 0
    AND (_context_pjn = parent.jn
      OR (parent.children_valid AND strpos(parent.child_list,
        concat(',', CAST(_context_jn AS VARCHAR), ',')) > 0))
  ) AS _context_parents
  FROM item_context_receipts
),
item_context_parent AS (
  SELECT *, cardinality(_context_parents) AS _context_parent_count,
    element_at(_context_parents, 1).jn AS _parent_jn,
    element_at(_context_parents, 1).pjn AS _parent_pjn,
    element_at(_context_parents, 1).jn_count AS _parent_jn_count,
    element_at(_context_parents, 1).item_id AS _parent_item_id,
    element_at(_context_parents, 1).item_name AS _parent_item_name,
    element_at(_context_parents, 1).children AS _parent_children,
    element_at(_context_parents, 1).child_list AS _parent_child_list,
    element_at(_context_parents, 1).deleted AS _parent_deleted
  FROM item_context_candidates
),
item_context_resolved AS (
  SELECT *, CASE
    WHEN NOT _context_supported OR _context_check_valid <> 1
      OR _context_jn IS NULL OR _context_jn <= 0 OR _context_jn_count <> 1
      OR COALESCE(is_deleted, false) THEN 'unknown'
    WHEN NOT _context_pjn_present AND _context_parent_count = 0 THEN 'standalone'
    WHEN _context_pjn_present AND _context_pjn > 0 AND _context_pjn <> _context_jn
      AND _context_parent_count = 1 AND _parent_jn = _context_pjn AND _parent_jn_count = 1
      AND _parent_pjn IS DISTINCT FROM _context_jn
      AND NOT COALESCE(_parent_deleted, false)
      AND NULLIF(_parent_item_id, '') IS NOT NULL AND NULLIF(TRIM(_parent_item_name), '') IS NOT NULL
      AND (_parent_children IS NULL OR strpos(_parent_child_list,
        concat(',', CAST(_context_jn AS VARCHAR), ',')) > 0) THEN 'linked'
    ELSE 'unknown' END AS _context_status
  FROM item_context_parent
)
""".strip()


def items_normalized_source_sql(
    config: MaterializationConfig, start_date: str, end_date: str,
    *, include_context: bool = True,
) -> str:
    """The exact item contract shared by bootstrap, merge and validation."""
    ctes = _item_source_ctes(config, start_date, end_date, include_context=include_context)
    selected = _select_columns((*ITEM_COLUMNS, "materialized_at"))
    return f"WITH {ctes}\nSELECT\n  {selected}\nFROM desired_items"


def items_context_schema_sql(target_table: str, columns: tuple[str, ...]) -> str:
    """Explicit additive DDL; never called by a scheduled refresh."""
    target = qualified_name(target_table)
    if not columns or any(column not in ITEM_SCHEMA_COLUMNS for column in columns):
        raise ValueError("Choose only missing item context columns")
    if len(set(columns)) != len(columns):
        raise ValueError("Duplicate context columns")
    definitions = ", ".join(f"{column} string" for column in columns)
    return f"ALTER TABLE {target} ADD COLUMNS ({definitions})"


# Enrichment never replaces a sale, changes its snapshot, or advances fact
# freshness. A changed upstream row waits for an ordinary validated refresh.
ITEM_CONTEXT_GUARD_COLUMNS = (
    "check_key", "source_system", "source_dataset", "ingestion_mode",
    "source_check_id", "source_item_id", "item_sequence", "item_array",
    "item_id", "pos_id", "item_name", "quantity", "price_cents", "amount_cents",
    "item_discount_cents", "ticket_discount_cents", "is_deleted", "is_edited",
    "source_s3_uri", "source_record_key", "source_record_updated_at", "ingested_at",
)


def items_context_enrichment_sql(
    config: MaterializationConfig, start_date: str, end_date: str,
) -> str:
    config.validated()
    ctes = _item_source_ctes(config, start_date, end_date, current_packets_only=True)
    keys = ("brand_key", "store_id", "business_date", "item_key")
    match = " AND ".join(f"target.{key} = source.{key}" for key in keys)
    guard = "\n  AND ".join(
        f"target.{column} IS NOT DISTINCT FROM source.{column}"
        for column in ITEM_CONTEXT_GUARD_COLUMNS
    )
    guard += ("\n  AND target.item_context_snapshot_id = source.item_context_snapshot_id"
              "\n  AND source.item_context_snapshot_id IS NOT NULL")
    changed = " OR ".join(
        f"target.{column} IS DISTINCT FROM source.{column}"
        for column in ITEM_CONTEXT_COLUMNS
    )
    updates = ",\n  ".join(f"{column} = source.{column}" for column in ITEM_CONTEXT_COLUMNS)
    return f"""
MERGE INTO {config.target_items_table} AS target
USING (
  WITH {ctes}
  SELECT * FROM desired_items
) AS source
ON {match}
WHEN MATCHED AND {guard}
  AND ({changed})
THEN UPDATE SET
  {updates}
""".strip()


def items_context_fingerprint_sql(
    config: MaterializationConfig, start_date: str, end_date: str,
) -> str:
    """Order-independent preservation check of every pre-existing item field."""
    config.validated()
    core = ", ".join((*ITEM_SOURCE_COLUMNS, *ITEM_SNAPSHOT_COLUMNS, "materialized_at"))
    return f"""
SELECT count(*) AS row_count,
  count(DISTINCT ROW(brand_key, store_id, business_date, item_key)) AS key_count,
  to_hex(checksum(ROW({core}))) AS core_checksum,
  count(CASE WHEN source_dataset = 'plum_current_packets'
    AND item_context_snapshot_id IS NULL THEN 1 END) AS missing_snapshot_items,
  count(CASE WHEN combo_context_status = 'linked' THEN 1 END) AS linked_context_items,
  count(CASE WHEN combo_context_status = 'standalone' THEN 1 END) AS standalone_context_items,
  count(CASE WHEN COALESCE(combo_context_status, 'unknown') = 'unknown'
    THEN 1 END) AS unknown_context_items
FROM {config.target_items_table}
WHERE {_date_predicate(start_date, end_date)}
""".strip()


def _packet_check_metadata_ctes(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    checks = qualified_name(config.source_checks_view)
    captured = qualified_name(config.target_checks_table)
    predicate = _date_predicate(start_date, end_date)
    return f"""
current_packet_checks AS (
  SELECT brand_key, store_id, business_date, check_key, source_s3_uri,
    item_count,
    count(*) OVER (
      PARTITION BY brand_key, store_id, business_date, check_key
    ) AS snapshot_key_count
  FROM {checks}
  WHERE {predicate}
    AND source_dataset = 'plum_current_packets'
),
materialized_packet_checks AS (
  SELECT brand_key, store_id, business_date, check_key, source_s3_uri,
    item_count,
    count(*) OVER (
      PARTITION BY brand_key, store_id, business_date, check_key
    ) AS materialized_snapshot_count
  FROM {captured}
  WHERE {predicate}
    AND source_dataset = 'plum_current_packets'
),
packet_check_metadata AS (
  SELECT checks.*,
    COALESCE(checks.item_count >= 0
      AND checks.item_count = floor(checks.item_count)
      AND TRY_CAST(checks.item_count AS BIGINT) IS NOT NULL
      AND checks.snapshot_key_count = 1
      AND COALESCE(checks.brand_key, '') <> ''
      AND COALESCE(checks.store_id, '') <> ''
      AND checks.business_date IS NOT NULL
      AND COALESCE(checks.check_key, '') <> ''
      AND COALESCE(checks.source_s3_uri, '') <> '', false)
      AS snapshot_metadata_valid,
    COALESCE(captured.materialized_snapshot_count = 1, false)
      AS materialized_snapshot_matches
  FROM current_packet_checks checks
  LEFT JOIN materialized_packet_checks captured
    ON captured.brand_key = checks.brand_key
   AND captured.store_id = checks.store_id
   AND captured.business_date = checks.business_date
   AND captured.check_key = checks.check_key
   AND captured.source_s3_uri = checks.source_s3_uri
   AND captured.item_count = checks.item_count
)
""".strip()


def items_source_preflight_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    """Scan each expensive logical source once, then aggregate its guards.

    Native groups use the same occurrence ranking as the write contract. Every
    current-packet occurrence becomes a unique normalized key; historical keys
    remain unchanged and must already be unique. Check item_count is the
    original JSON items array length, not an inferred sales count.
    """
    config.validated()
    source = _item_source_ctes(config, start_date, end_date, include_context=False)
    checks = _packet_check_metadata_ctes(config, start_date, end_date)
    return f"""
WITH {source},
{checks},
item_check_groups AS (
  SELECT brand_key, store_id, business_date, check_key, source_s3_uri,
    source_dataset,
    count(*) AS item_rows,
    sum(CASE WHEN _occurrence = 1 THEN 1 ELSE 0 END) AS legacy_keys,
    sum(CASE WHEN source_dataset = 'plum_current_packets' OR _occurrence = 1
      THEN 1 ELSE 0 END) AS normalized_keys,
    sum(CASE WHEN COALESCE(brand_key, '') = ''
      OR COALESCE(store_id, '') = '' OR business_date IS NULL
      OR COALESCE(check_key, '') = '' OR COALESCE(item_key, '') = ''
      THEN 1 ELSE 0 END) AS invalid_identities
  FROM item_source_ranked
  GROUP BY 1, 2, 3, 4, 5, 6
),
preflight_totals AS (
  SELECT
    COALESCE(sum(items.item_rows), 0) AS source_row_count,
    COALESCE(sum(items.legacy_keys), 0) AS legacy_source_key_count,
    COALESCE(sum(items.item_rows), 0) AS normalized_row_count,
    COALESCE(sum(items.normalized_keys), 0) AS normalized_key_count,
    COALESCE(sum(items.invalid_identities), 0) AS invalid_identity_count,
    count(checks.check_key) AS current_packet_check_count,
    count(CASE WHEN checks.check_key IS NOT NULL AND (
      NOT checks.snapshot_metadata_valid
      OR checks.item_count <> COALESCE(items.item_rows, 0)
    ) THEN 1 END) AS incomplete_snapshot_count,
    count(DISTINCT CASE WHEN checks.snapshot_key_count <> 1 THEN
      ROW(checks.brand_key, checks.store_id, checks.business_date, checks.check_key)
      END)
      AS duplicate_snapshot_key_count,
    count(CASE WHEN checks.check_key IS NOT NULL
      AND NOT checks.materialized_snapshot_matches THEN 1 END)
      AS mismatched_materialized_snapshot_count,
    COALESCE(sum(CASE WHEN items.source_dataset = 'plum_current_packets'
      AND checks.check_key IS NULL THEN items.item_rows ELSE 0 END), 0)
      AS orphan_current_item_count
  FROM item_check_groups items
  FULL OUTER JOIN packet_check_metadata checks
    ON items.source_dataset = 'plum_current_packets'
   AND checks.brand_key = items.brand_key
   AND checks.store_id = items.store_id
   AND checks.business_date = items.business_date
   AND checks.check_key = items.check_key
   AND checks.source_s3_uri = items.source_s3_uri
)
SELECT *,
  source_row_count = normalized_row_count AS source_rows_preserved,
  normalized_row_count = normalized_key_count AS normalized_keys_unique,
  normalized_row_count = normalized_key_count AS source_keys_unique,
  invalid_identity_count = 0 AS source_identity_fields_valid,
  mismatched_materialized_snapshot_count = 0 AS materialized_snapshots_match,
  incomplete_snapshot_count = 0 AND duplicate_snapshot_key_count = 0
    AND orphan_current_item_count = 0 AS snapshot_complete
FROM preflight_totals
""".strip()


def items_merge_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    """Reconcile complete check snapshots in one atomic, single-source MERGE.

    A FULL JOIN combines one desired occurrence stream with distinct existing
    keys. Window counts across those rows establish each winning check's exact
    item-array coverage, including an authoritative empty snapshot. Missing or
    partial checks authorize neither inserts/updates nor stale-key deletions.
    External preflight and post-merge validation remain mandatory.
    """
    config.validated()
    target = qualified_name(config.target_items_table)
    source = _item_source_ctes(config, start_date, end_date, include_context=False)
    checks = _packet_check_metadata_ctes(config, start_date, end_date)
    predicate = _date_predicate(start_date, end_date)
    all_columns = (*ITEM_COLUMNS, "materialized_at")
    key_columns = ("brand_key", "store_id", "business_date", "item_key")
    match = " AND ".join(f"target.{key} = source.{key}" for key in key_columns)
    desired_columns = ",\n  ".join(
        f"COALESCE(desired.{column}, existing.{column}) AS {column}"
        if column in (*key_columns, "check_key") else
        (f"CASE WHEN existing._existing_key_count = 1 AND "
         f"existing.item_context_snapshot_id = desired.item_context_snapshot_id "
         f"THEN existing.{column} ELSE desired.{column} END AS {column}")
        if column in ITEM_CONTEXT_COLUMNS else f"desired.{column}"
        for column in all_columns
    )
    selected = _select_columns(all_columns)
    updates = ",\n  ".join(
        f"{column} = source.{column}"
        for column in all_columns if column not in key_columns
    )
    insert_columns = ", ".join(all_columns)
    insert_values = ", ".join(f"source.{column}" for column in all_columns)
    return f"""
MERGE INTO {target} AS target
USING (
WITH {source},
{checks},
existing_item_keys AS (
  SELECT brand_key, store_id, business_date, item_key,
    min(check_key) AS check_key,
    min(source_dataset) AS source_dataset,
    count(*) AS _existing_key_count,
    min(item_context_snapshot_id) AS item_context_snapshot_id,
    min(combo_context_status) AS combo_context_status,
    min(parent_item_id) AS parent_item_id,
    min(parent_item_name) AS parent_item_name
  FROM {target}
  WHERE {predicate}
  GROUP BY 1, 2, 3, 4
),
reconciled_item_rows AS (
  SELECT
    {desired_columns},
    desired.item_key IS NULL AS _delete,
    existing.source_dataset AS _existing_source_dataset,
    checks.item_count AS _expected_item_rows,
    checks.source_s3_uri AS _check_source_uri,
    checks.snapshot_metadata_valid AS _snapshot_metadata_valid,
    checks.materialized_snapshot_matches AS _materialized_snapshot_matches
  FROM desired_items desired
  FULL OUTER JOIN existing_item_keys existing
    ON desired.brand_key = existing.brand_key
   AND desired.store_id = existing.store_id
   AND desired.business_date = existing.business_date
   AND desired.item_key = existing.item_key
  LEFT JOIN packet_check_metadata checks
    ON checks.brand_key = COALESCE(desired.brand_key, existing.brand_key)
   AND checks.store_id = COALESCE(desired.store_id, existing.store_id)
   AND checks.business_date = COALESCE(desired.business_date, existing.business_date)
   AND checks.check_key = COALESCE(desired.check_key, existing.check_key)
),
counted_item_rows AS (
  SELECT *,
    sum(CASE WHEN NOT _delete AND source_dataset = 'plum_current_packets'
      AND source_s3_uri = _check_source_uri THEN 1 ELSE 0 END) OVER (
        PARTITION BY brand_key, store_id, business_date, check_key
      ) AS _actual_item_rows
  FROM reconciled_item_rows
)
SELECT
  {selected},
  _delete
FROM counted_item_rows
WHERE (
  NOT _delete AND source_dataset <> 'plum_current_packets'
) OR (
  COALESCE(source_dataset, _existing_source_dataset) = 'plum_current_packets'
  AND COALESCE(_snapshot_metadata_valid, false)
  AND COALESCE(_materialized_snapshot_matches, false)
  AND _expected_item_rows = _actual_item_rows
  AND (_delete OR source_s3_uri = _check_source_uri)
)
) AS source
ON {match}
WHEN MATCHED AND source._delete THEN DELETE
WHEN MATCHED AND NOT source._delete THEN UPDATE SET
  {updates}
WHEN NOT MATCHED AND NOT source._delete THEN INSERT ({insert_columns})
VALUES ({insert_values})
""".strip()


def _aggregate_source_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    checks = qualified_name(config.target_checks_table)
    items = qualified_name(config.target_items_table)
    checks_predicate = _date_predicate(start_date, end_date)
    joined_checks_predicate = _date_predicate(start_date, end_date, "checks")
    items_predicate = _date_predicate(start_date, end_date)
    return f"""
WITH check_days AS (
  SELECT
    brand_key,
    store_id,
    business_date,
    count(*) AS check_count,
    sum(net_sales_cents) AS check_sales_cents,
    max(materialized_at) AS source_checks_materialized_at
  FROM {checks}
  WHERE {checks_predicate}
  GROUP BY 1, 2, 3
),
item_checks AS (
  SELECT
    brand_key,
    store_id,
    business_date,
    check_key,
    count(*) AS item_rows,
    sum(
      CASE
        WHEN item_array IN ('sale', 'modifier')
          THEN amount_cents
            - COALESCE(item_discount_cents, 0)
            - COALESCE(ticket_discount_cents, 0)
        ELSE 0
      END
    ) AS item_sales_cents,
    sum(
      CASE
        WHEN item_array IN ('sale', 'modifier')
         AND pos_id IN ('2247', '9999993')
          THEN amount_cents
            - COALESCE(item_discount_cents, 0)
            - COALESCE(ticket_discount_cents, 0)
        ELSE 0
      END
    ) AS excluded_dispatch_tip_cents,
    max(materialized_at) AS source_items_materialized_at
  FROM {items}
  WHERE {items_predicate}
  GROUP BY 1, 2, 3, 4
),
item_days AS (
  SELECT
    brand_key,
    store_id,
    business_date,
    sum(item_rows) AS item_rows,
    sum(CASE WHEN check_key IS NULL THEN 0 ELSE 1 END)
      AS item_check_count,
    sum(item_sales_cents) AS item_sales_cents,
    sum(excluded_dispatch_tip_cents) AS excluded_dispatch_tip_cents,
    max(source_items_materialized_at) AS source_items_materialized_at
  FROM item_checks
  GROUP BY 1, 2, 3
),
reconciled_item_days AS (
  SELECT
    item_checks.brand_key,
    item_checks.store_id,
    item_checks.business_date,
    sum(checks.net_sales_cents) AS reconciled_item_sales_cents,
    sum(item_checks.excluded_dispatch_tip_cents)
      AS excluded_dispatch_tip_cents
  FROM item_checks
  INNER JOIN {checks} AS checks
    ON checks.brand_key = item_checks.brand_key
   AND checks.store_id = item_checks.store_id
   AND checks.business_date = item_checks.business_date
   AND checks.check_key = item_checks.check_key
  WHERE {joined_checks_predicate}
  GROUP BY 1, 2, 3
),
gift_card_checks AS (
  SELECT
    brand_key,
    store_id,
    business_date,
    check_key,
    sum(
      amount_cents
        - COALESCE(item_discount_cents, 0)
        - COALESCE(ticket_discount_cents, 0)
    ) AS gift_card_cents
  FROM {items}
  WHERE {items_predicate}
    AND item_array IN ('sale', 'modifier')
    AND pos_id IN ('2569', '2571')
  GROUP BY 1, 2, 3, 4
),
gift_card_days AS (
  SELECT
    gifts.brand_key,
    gifts.store_id,
    gifts.business_date,
    sum(
      least(
        greatest(gifts.gift_card_cents, 0),
        greatest(checks.net_sales_cents, 0)
      )
    ) AS excluded_gift_card_cents
  FROM gift_card_checks AS gifts
  INNER JOIN {checks} AS checks
    ON checks.brand_key = gifts.brand_key
   AND checks.store_id = gifts.store_id
   AND checks.business_date = gifts.business_date
   AND checks.check_key = gifts.check_key
  WHERE {joined_checks_predicate}
  GROUP BY 1, 2, 3
)
SELECT
  COALESCE(checks.brand_key, items.brand_key) AS brand_key,
  COALESCE(checks.store_id, items.store_id) AS store_id,
  COALESCE(checks.business_date, items.business_date) AS business_date,
  COALESCE(checks.check_count, 0) AS check_count,
  COALESCE(checks.check_sales_cents, 0) AS check_sales_cents,
  COALESCE(items.item_rows, 0) AS item_rows,
  COALESCE(items.item_check_count, 0) AS item_check_count,
  COALESCE(items.item_sales_cents, 0) AS item_sales_cents,
  COALESCE(reconciled.reconciled_item_sales_cents, 0)
    AS reconciled_item_sales_cents,
  COALESCE(gifts.excluded_gift_card_cents, 0)
    AS excluded_gift_card_cents,
  COALESCE(reconciled.excluded_dispatch_tip_cents, 0)
    AS excluded_dispatch_tip_cents,
  checks.source_checks_materialized_at,
  items.source_items_materialized_at,
  CAST(current_timestamp AS timestamp(3)) AS materialized_at
FROM check_days AS checks
FULL OUTER JOIN item_days AS items
  ON items.brand_key = checks.brand_key
 AND items.store_id = checks.store_id
 AND items.business_date = checks.business_date
LEFT JOIN gift_card_days AS gifts
  ON gifts.brand_key = COALESCE(checks.brand_key, items.brand_key)
 AND gifts.store_id = COALESCE(checks.store_id, items.store_id)
 AND gifts.business_date = COALESCE(
   checks.business_date,
   items.business_date
 )
LEFT JOIN reconciled_item_days AS reconciled
  ON reconciled.brand_key = COALESCE(checks.brand_key, items.brand_key)
 AND reconciled.store_id = COALESCE(checks.store_id, items.store_id)
 AND reconciled.business_date = COALESCE(
   checks.business_date,
   items.business_date
 )
""".strip()


def aggregate_bootstrap_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    target = qualified_name(config.target_aggregate_table)
    location = s3_location(config.aggregate_location)
    source = _aggregate_source_sql(config, start_date, end_date)
    return f"""
CREATE TABLE {target}
WITH (
  table_type = 'ICEBERG',
  location = '{location}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month(business_date)']
) AS
{source}
""".strip()


def aggregate_merge_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    target = qualified_name(config.target_aggregate_table)
    source = _aggregate_source_sql(config, start_date, end_date)
    match = " AND ".join(
        f"target.{key} = source.{key}"
        for key in ("brand_key", "store_id", "business_date")
    )
    key_columns = {"brand_key", "store_id", "business_date"}
    updates = ",\n  ".join(
        f"{column} = source.{column}"
        for column in AGGREGATE_COLUMNS
        if column not in key_columns
    )
    insert_columns = ", ".join(AGGREGATE_COLUMNS)
    insert_values = ", ".join(
        f"source.{column}" for column in AGGREGATE_COLUMNS
    )
    return f"""
MERGE INTO {target} AS target
USING (
{source}
) AS source
ON {match}
WHEN MATCHED THEN UPDATE SET
  {updates}
WHEN NOT MATCHED THEN INSERT ({insert_columns})
VALUES ({insert_values})
""".strip()


def validation_sql(
    source: str,
    target: str,
    key_column: str,
    sales_expression: str,
    start_date: str,
    end_date: str,
    *,
    source_sql: str | None = None,
    compare_quantity: bool = False,
) -> str:
    source = qualified_name(source)
    target = qualified_name(target)
    if not re.fullmatch(r"[a-z_][a-z0-9_]*", key_column):
        raise ValueError(f"Invalid key column: {key_column!r}")
    if sales_expression not in {
        "net_sales_cents",
        (
            "CASE WHEN item_array IN ('sale', 'modifier') "
            "THEN amount_cents - COALESCE(item_discount_cents, 0) "
            "- COALESCE(ticket_discount_cents, 0) ELSE 0 END"
        ),
    }:
        raise ValueError("Unsupported validation sales expression")
    source_predicate = _date_predicate(start_date, end_date)
    target_predicate = _date_predicate(start_date, end_date)
    source_relation = f"({source_sql})" if source_sql is not None else source
    # Decimal aggregation avoids false mismatches from different parallel
    # summation orders over the same stored DOUBLE quantities.
    quantity_total = (
        ", COALESCE(sum(CAST(quantity AS DECIMAL(30,9))), 0) AS quantity_total"
        if compare_quantity else ""
    )
    quantity_result = (
        ", source.quantity_total AS source_quantity, "
        "target.quantity_total AS target_quantity, "
        "source.quantity_total = target.quantity_total AS quantity_matches"
        if compare_quantity else ""
    )
    return f"""
WITH source_totals AS (
  SELECT
    count(*) AS row_count,
    count(DISTINCT {key_column}) AS key_count,
    COALESCE(sum({sales_expression}), 0) AS sales_cents{quantity_total}
  FROM {source_relation}
  WHERE {source_predicate}
),
target_totals AS (
  SELECT
    count(*) AS row_count,
    count(DISTINCT {key_column}) AS key_count,
    COALESCE(sum({sales_expression}), 0) AS sales_cents{quantity_total}
  FROM {target}
  WHERE {target_predicate}
)
SELECT
  source.row_count AS source_row_count,
  target.row_count AS target_row_count,
  source.key_count AS source_key_count,
  target.key_count AS target_key_count,
  source.sales_cents AS source_sales_cents,
  target.sales_cents AS target_sales_cents,
  source.row_count = target.row_count AS row_count_matches,
  source.key_count = target.key_count AS key_count_matches,
  source.row_count = source.key_count AS source_keys_unique,
  target.row_count = target.key_count AS target_keys_unique,
  source.sales_cents = target.sales_cents AS sales_matches{quantity_result}
FROM source_totals AS source
CROSS JOIN target_totals AS target
""".strip()


def checks_validation_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    return validation_sql(
        config.source_checks_view,
        config.target_checks_table,
        "check_key",
        "net_sales_cents",
        start_date,
        end_date,
    )


def items_validation_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    item_sales = (
        "CASE WHEN item_array IN ('sale', 'modifier') "
        "THEN amount_cents - COALESCE(item_discount_cents, 0) "
        "- COALESCE(ticket_discount_cents, 0) ELSE 0 END"
    )
    return validation_sql(
        config.source_items_view,
        config.target_items_table,
        "item_key",
        item_sales,
        start_date,
        end_date,
        source_sql=items_normalized_source_sql(config, start_date, end_date, include_context=False),
        compare_quantity=True,
    )


def aggregate_validation_sql(
    config: MaterializationConfig, start_date: str, end_date: str
) -> str:
    config.validated()
    source = _aggregate_source_sql(config, start_date, end_date)
    target = qualified_name(config.target_aggregate_table)
    target_predicate = _date_predicate(start_date, end_date)
    return f"""
WITH source_rows AS (
{source}
),
source_totals AS (
  SELECT
    count(*) AS row_count,
    COALESCE(sum(check_count), 0) AS check_count,
    COALESCE(sum(check_sales_cents), 0) AS check_sales_cents,
    COALESCE(sum(item_rows), 0) AS item_rows,
    COALESCE(sum(item_sales_cents), 0) AS item_sales_cents,
    COALESCE(sum(reconciled_item_sales_cents), 0)
      AS reconciled_item_sales_cents,
    COALESCE(sum(excluded_gift_card_cents), 0)
      AS excluded_gift_card_cents,
    COALESCE(sum(excluded_dispatch_tip_cents), 0)
      AS excluded_dispatch_tip_cents
  FROM source_rows
),
target_totals AS (
  SELECT
    count(*) AS row_count,
    COALESCE(sum(check_count), 0) AS check_count,
    COALESCE(sum(check_sales_cents), 0) AS check_sales_cents,
    COALESCE(sum(item_rows), 0) AS item_rows,
    COALESCE(sum(item_sales_cents), 0) AS item_sales_cents,
    COALESCE(sum(reconciled_item_sales_cents), 0)
      AS reconciled_item_sales_cents,
    COALESCE(sum(excluded_gift_card_cents), 0)
      AS excluded_gift_card_cents,
    COALESCE(sum(excluded_dispatch_tip_cents), 0)
      AS excluded_dispatch_tip_cents
  FROM {target}
  WHERE {target_predicate}
)
SELECT
  source.row_count = target.row_count AS row_count_matches,
  source.check_count = target.check_count AS check_count_matches,
  source.check_sales_cents = target.check_sales_cents
    AS check_sales_matches,
  source.item_rows = target.item_rows AS item_rows_match,
  source.item_sales_cents = target.item_sales_cents
    AS item_sales_matches,
  source.reconciled_item_sales_cents =
    target.reconciled_item_sales_cents
    AS reconciled_item_sales_matches,
  source.excluded_gift_card_cents = target.excluded_gift_card_cents
    AS gift_card_matches,
  source.excluded_dispatch_tip_cents =
    target.excluded_dispatch_tip_cents AS dispatch_tip_matches
FROM source_totals AS source
CROSS JOIN target_totals AS target
""".strip()
