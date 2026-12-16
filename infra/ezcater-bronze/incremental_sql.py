"""Bound incremental Athena scans at the projected string partitions.

The catalog views cast their dates and join webhook history to details by
object key. An outer date filter alone cannot constrain both S3 listings.
Reuse the catalog DDL here so the row projections have a single definition.
"""
from datetime import date
from pathlib import Path

from caterer_map import CATERER_BRANDS

SHARED = Path(__file__).parent / "shared-sql"
WEBHOOK = "gcp_raw.ezcater_webhook_raw_v1"
EVENTS = "gcp_raw.ezcater_webhook_events_v1"
DETAILS = "gcp_raw.ezcater_order_details_raw_v1"
SOURCE = "gcp_raw.ezcater_order_details_sanitized_v1"
TARGET = "gcp_bronze.ezcater_order_snapshots_v1"


def _replace(sql, marker, replacement):
    # Fail closed if a template changes, especially a source/target filter.
    if sql.count(marker) != 1:
        raise ValueError(f"Expected one SQL marker: {marker}")
    return sql.replace(marker, replacement)


def _view(filename, name):
    ddl = (SHARED / filename).read_text()
    _, marker, query = ddl.partition(f"CREATE OR REPLACE VIEW {name} AS\n")
    if not marker or not query.startswith("WITH "):
        raise ValueError(f"Unexpected view definition: {name}")
    return query.rstrip().removesuffix(";")


class _Scope:
    def __init__(self, brand, days, inline):
        if brand not in CATERER_BRANDS.values():
            raise ValueError("Unknown brand")
        if not isinstance(days, (list, tuple)) or not days:
            raise ValueError("A nonempty receipt date scope is required")
        if any(not isinstance(d, str) or date.fromisoformat(d).isoformat() != d for d in days):
            raise ValueError("Expected ISO receipt dates")
        strings = ", ".join(f"'{d}'" for d in days)
        dates = ", ".join(f"DATE '{d}'" for d in days)
        self.brand = f"brand_key = '{brand}'"
        self.webhook = f"{self.brand} AND webhook_received_date IN ({strings})"
        self.details = f"{self.brand} AND detail_partition_date IN ({strings})"
        self.bronze = f"detail_partition_date IN ({dates})"
        if not inline:
            # Read-only parity oracle. Exercise the deployed catalog views
            # independently of the bundled definitions and physical filters.
            self.events = f"SELECT * FROM {EVENTS} WHERE {self.brand} AND webhook_received_date IN ({dates})"
            self.source = f"SELECT * FROM {SOURCE} WHERE {self.brand} AND {self.bronze}"
            return

        events = _view("003_create_webhook_events_view.sql", EVENTS)
        self.events = _replace(events, f"FROM {WEBHOOK}\n", f"FROM {WEBHOOK} WHERE {self.webhook}\n")
        source = _view("004_create_sanitized_view.sql", SOURCE)
        source = _replace(source, f"FROM {DETAILS}\n", f"FROM {DETAILS} WHERE {self.details}\n")
        self.source = _replace(source, f"LEFT JOIN {EVENTS} AS webhook",
                               f"LEFT JOIN ({self.events}) AS webhook")


def scoped_source(brand, days, inline=True):
    """All sanitized columns for a receipt scope, before the run's cutoff."""
    return _Scope(brand, days, inline).source


def scoped_statements(base_sqls, brand, days, inline=True):
    """Apply a frozen receipt scope to the standard five ingestion stages."""
    scope = _Scope(brand, days, inline)
    sql = base_sqls.copy()
    if set(sql) != {"preflight", "pending", "merge", "validate", "customer_validate"}:
        raise ValueError("Unexpected ingestion stages")
    if any(scope.brand not in statement for statement in sql.values()):
        raise ValueError("SQL and receipt scope brands disagree")

    for stage in ("preflight", "validate"):
        query = _replace(sql[stage], f"FROM {WEBHOOK} WHERE {scope.brand}", f"FROM {WEBHOOK} WHERE {scope.webhook}")
        query = _replace(query, f"FROM {DETAILS} WHERE {scope.brand}", f"FROM {DETAILS} WHERE {scope.details}")
        sql[stage] = _replace(query, f"FROM {EVENTS}", f"FROM ({scope.events}) AS scoped_events")

    # Replace the caller's source last so direct physical-table rewrites above
    # cannot accidentally alter the nested views or the hidden "$path" column.
    for stage in ("merge", "customer_validate"):
        sql[stage] = _replace(sql[stage], f"FROM {DETAILS}\n", f"FROM {DETAILS} WHERE {scope.details}\n")
    for stage in ("preflight", "validate", "pending", "merge"):
        sql[stage] = _replace(sql[stage], f"FROM {SOURCE}", f"FROM ({scope.source})")

    # Keep the cutoff on the source side and match against all of Bronze.
    # A repeated ID on a different day would evade scoped preflight. Report
    # it separately so the runner can stop before inserting unrelated events.
    pending = _replace(sql["pending"], "SELECT count(*) AS pending_rows",
                       "SELECT brand_key, notification_id, detail_partition_date")
    pending = _replace(pending, f" AND NOT EXISTS (SELECT 1 FROM {TARGET} b WHERE "
                       "b.brand_key = s.brand_key AND b.notification_id = s.notification_id)", "")
    sql["pending"] = f"""SELECT count_if(b.notification_id IS NULL) AS pending_rows,
  count_if(b.notification_id IS NOT NULL AND
    s.detail_partition_date IS DISTINCT FROM b.detail_partition_date) AS other_date_duplicates
FROM ({pending}) AS s
LEFT JOIN {TARGET} b ON b.brand_key = s.brand_key AND b.notification_id = s.notification_id"""

    # Limit Bronze only for post-ingestion reconciliation.
    marker = f"FROM {TARGET} WHERE {scope.brand}"
    sql["validate"] = _replace(sql["validate"], marker, f"{marker} AND {scope.bronze}")
    marker = f"AND b.{scope.brand}"
    sql["customer_validate"] = _replace(sql["customer_validate"], marker, f"{marker} AND b.{scope.bronze}")
    return sql
