"""Scheduled Rusty Taco Silver materialization Lambda."""

from __future__ import annotations

import json
import os
import time
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import boto3

from materialization_sql import (
    ITEM_SCHEMA_COLUMNS,
    MaterializationConfig,
    aggregate_bootstrap_sql,
    aggregate_merge_sql,
    aggregate_validation_sql,
    checks_bootstrap_sql,
    checks_merge_sql,
    checks_validation_sql,
    date_text,
    items_bootstrap_sql,
    items_context_enrichment_sql,
    items_context_fingerprint_sql,
    items_merge_sql,
    items_source_preflight_sql,
    items_validation_sql,
)

REGION = os.environ.get("AWS_REGION", "us-west-1")
WORKGROUP = os.environ.get("ATHENA_WORKGROUP", "ETL_Workgroup")
DATABASE = os.environ.get("ATHENA_DATABASE", "gcp_silver")
LOOKBACK_DAYS = int(os.environ.get("LOOKBACK_DAYS", "35"))
FULL_START_DATE = os.environ.get("FULL_START_DATE", "2024-01-01")
BUSINESS_TIMEZONE = ZoneInfo("America/Los_Angeles")
OPTIONAL_CONTEXT_MIN_REMAINING_MS = 240_000
OPTIONAL_CONTEXT_BUDGET_MS = 180_000
OPTIONAL_CONTEXT_RESERVE_MS = 60_000

athena = boto3.client("athena", region_name=REGION)
glue = boto3.client("glue", region_name=REGION)


def _config() -> MaterializationConfig:
    return MaterializationConfig(
        source_checks_view=os.environ.get(
            "SOURCE_CHECKS_VIEW", "gcp_silver.rusty_checks_clean_v6"
        ),
        source_items_view=os.environ.get(
            "SOURCE_ITEMS_VIEW", "gcp_silver.rusty_items_clean_v6"
        ),
        target_checks_table=os.environ.get(
            "TARGET_CHECKS_TABLE",
            "gcp_silver.rusty_checks_materialized_v1",
        ),
        target_items_table=os.environ.get(
            "TARGET_ITEMS_TABLE",
            "gcp_silver.rusty_items_materialized_v1",
        ),
        target_aggregate_table=os.environ.get(
            "TARGET_AGGREGATE_TABLE",
            "gcp_silver.rusty_validation_store_day_v2",
        ),
        checks_location=os.environ.get(
            "CHECKS_LOCATION",
            (
                "s3://gcp-lake-dev/silver/rusty_taco/"
                "materialized/checks_v1/"
            ),
        ),
        items_location=os.environ.get(
            "ITEMS_LOCATION",
            (
                "s3://gcp-lake-dev/silver/rusty_taco/"
                "materialized/items_v1/"
            ),
        ),
        aggregate_location=os.environ.get(
            "AGGREGATE_LOCATION",
            (
                "s3://gcp-lake-dev/silver/rusty_taco/"
                "materialized/validation_store_day_v2/"
            ),
        ),
    ).validated()


def _log(event: str, **values: Any) -> None:
    print(json.dumps({"event": event, **values}, default=str, sort_keys=True))


def _table_exists(qualified_table: str) -> bool:
    database, table = qualified_table.split(".", 1)
    try:
        glue.get_table(DatabaseName=database, Name=table)
        return True
    except glue.exceptions.EntityNotFoundException:
        return False


def _require_item_context_schema(config: MaterializationConfig) -> None:
    database, table = config.target_items_table.split(".", 1)
    metadata = glue.get_table(DatabaseName=database, Name=table)["Table"]
    columns = {column["Name"]: column["Type"].lower()
               for column in metadata.get("StorageDescriptor", {}).get("Columns", [])}
    missing = [column for column in ITEM_SCHEMA_COLUMNS if column not in columns]
    wrong_types = [column for column in ITEM_SCHEMA_COLUMNS
                   if column in columns and columns[column] not in {"string", "varchar"}]
    if missing or wrong_types:
        raise RuntimeError(
            "Run the explicit item context schema migration before this writer; "
            f"missing={missing}, invalid_types={wrong_types}"
        )


def _start_query(sql: str, label: str, request_id: str) -> dict[str, str]:
    response = athena.start_query_execution(
        QueryString=sql,
        QueryExecutionContext={"Database": DATABASE},
        WorkGroup=WORKGROUP,
        ClientRequestToken=f"{request_id}:{label}"[:128],
    )
    query_id = response["QueryExecutionId"]
    _log("query_started", label=label, query_id=query_id)
    return {"label": label, "query_id": query_id}


def _wait_for_queries(
    queries: list[dict[str, str]], context: Any
) -> list[dict[str, Any]]:
    pending = {query["query_id"]: query["label"] for query in queries}
    completed: list[dict[str, Any]] = []

    try:
        while pending:
            if context.get_remaining_time_in_millis() < 20_000:
                raise TimeoutError("Athena query budget exhausted before Lambda timeout")

            for query_id, label in list(pending.items()):
                response = athena.get_query_execution(QueryExecutionId=query_id)
                execution = response.get("QueryExecution", {})
                status = execution.get("Status", {})
                state = status.get("State")
                if state in {"QUEUED", "RUNNING"}:
                    continue
                if state != "SUCCEEDED":
                    reason = status.get("StateChangeReason", "unknown error")
                    if state in {"FAILED", "CANCELLED"}:
                        del pending[query_id]
                    raise RuntimeError(
                        f"Athena {label} query {query_id} {state}: {reason}"
                    )
                statistics = execution.get("Statistics", {})
                result = {
                    "label": label,
                    "query_id": query_id,
                    "data_scanned_bytes": statistics.get(
                        "DataScannedInBytes", 0
                    ),
                    "engine_ms": statistics.get("EngineExecutionTimeInMillis", 0),
                    "total_ms": statistics.get("TotalExecutionTimeInMillis", 0),
                }
                completed.append(result)
                del pending[query_id]
                _log("query_succeeded", **result)

            if pending:
                time.sleep(2)
    except Exception:
        # A polling/API error does not establish that its Athena query stopped.
        # Attempt every outstanding cancellation without masking the first error.
        for query_id, label in pending.items():
            try:
                athena.stop_query_execution(QueryExecutionId=query_id)
                _log("query_cancellation_requested", label=label, query_id=query_id)
            except Exception as cancellation_error:
                _log(
                    "query_cancellation_failed", label=label, query_id=query_id,
                    error_type=type(cancellation_error).__name__,
                    error=str(cancellation_error),
                )
        raise

    return completed


def _run_batch(
    statements: list[tuple[str, str]], context: Any
) -> list[dict[str, Any]]:
    if (isinstance(context, _OptionalEnrichmentContext)
            and context.get_remaining_time_in_millis() < 20_000):
        raise TimeoutError("Optional enrichment budget exhausted before starting another query")
    request_id = context.aws_request_id
    queries = [
        _start_query(sql, label, request_id) for label, sql in statements
    ]
    return _wait_for_queries(queries, context)


def _first_result_row(query_id: str) -> dict[str, str | None]:
    response = athena.get_query_results(
        QueryExecutionId=query_id,
        MaxResults=2,
    )
    result_set = response.get("ResultSet", {})
    columns = [
        column.get("Name", "")
        for column in result_set.get("ResultSetMetadata", {}).get(
            "ColumnInfo", []
        )
    ]
    rows = result_set.get("Rows", [])
    if len(rows) < 2:
        return {}
    cells = rows[1].get("Data", [])
    return {
        column: (
            cells[index].get("VarCharValue")
            if index < len(cells)
            else None
        )
        for index, column in enumerate(columns)
    }


FACT_VALIDATION_FIELDS = (
    "row_count_matches",
    "key_count_matches",
    "source_keys_unique",
    "target_keys_unique",
    "sales_matches",
)
ITEM_VALIDATION_FIELDS = (*FACT_VALIDATION_FIELDS, "quantity_matches")
AGGREGATE_VALIDATION_FIELDS = (
    "row_count_matches",
    "check_count_matches",
    "check_sales_matches",
    "item_rows_match",
    "item_sales_matches",
    "reconciled_item_sales_matches",
    "gift_card_matches",
    "dispatch_tip_matches",
)
ITEM_PREFLIGHT_FIELDS = (
    "normalized_keys_unique",
    "source_rows_preserved",
    "source_identity_fields_valid",
    "snapshot_complete",
    "materialized_snapshots_match",
)


def _assert_results(
    results: list[dict[str, Any]], required_fields: tuple[str, ...]
) -> list[dict[str, Any]]:
    """Validate actual Athena results; a successful query alone is insufficient."""
    for result in results:
        row = _first_result_row(result["query_id"])
        result["result"] = row
        _log("validation_result", label=result["label"], result=row)
        if not all(row.get(field) == "true" for field in required_fields):
            raise RuntimeError(
                f"{result['label']} failed: {json.dumps(row, sort_keys=True)}"
            )
    return results


def _assert_fact_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for result in results:
        _assert_results(
            [result],
            ITEM_VALIDATION_FIELDS
            if result["label"] == "validate_items"
            else FACT_VALIDATION_FIELDS,
        )
    return results


def _date_range(event: dict[str, Any], mode: str) -> tuple[str, str]:
    if mode == "enrich_context" and ("start_date" not in event or "end_date" not in event):
        raise ValueError("enrich_context requires explicit start_date and end_date")
    today = date.today()
    default_start = (
        FULL_START_DATE
        if mode == "bootstrap"
        else (today - timedelta(days=LOOKBACK_DAYS)).isoformat()
    )
    start_date = date_text(str(event.get("start_date", default_start)))
    end_date = date_text(str(event.get("end_date", today.isoformat())))
    if start_date > end_date:
        raise ValueError("start_date must be on or before end_date")
    if mode == "enrich_context" and (date.fromisoformat(end_date) - date.fromisoformat(start_date)).days >= 7:
        raise ValueError("enrich_context accepts at most 7 inclusive dates per invocation")
    return start_date, end_date


def _bootstrap(
    config: MaterializationConfig,
    start_date: str,
    end_date: str,
    context: Any,
    stage: str,
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    if stage in {"all", "items", "validate"} and _table_exists(config.target_items_table):
        _require_item_context_schema(config)
    fact_statements: list[tuple[str, str]] = []
    if stage in {"all", "checks"} and not _table_exists(
        config.target_checks_table
    ):
        fact_statements.append(
            (
                "bootstrap_checks",
                checks_bootstrap_sql(config, start_date, end_date),
            )
        )
    if stage in {"all", "items"} and not _table_exists(
        config.target_items_table
    ):
        fact_statements.append(
            (
                "bootstrap_items",
                items_bootstrap_sql(config, start_date, end_date),
            )
        )
    if fact_statements:
        results.extend(_run_batch(fact_statements, context))

    if stage in {"all", "aggregate"}:
        missing_facts = [
            table
            for table in (
                config.target_checks_table,
                config.target_items_table,
            )
            if not _table_exists(table)
        ]
        if missing_facts:
            raise RuntimeError(
                "Create materialized fact tables before the aggregate: "
                + ", ".join(missing_facts)
            )
    if stage in {"all", "aggregate"} and not _table_exists(
        config.target_aggregate_table
    ):
        results.extend(
            _run_batch(
                [
                    (
                        "bootstrap_aggregate",
                        aggregate_bootstrap_sql(
                            config, start_date, end_date
                        ),
                    )
                ],
                context,
            )
        )

    if stage not in {"all", "validate"}:
        return results

    missing_tables = [
        table
        for table in (
            config.target_checks_table,
            config.target_items_table,
            config.target_aggregate_table,
        )
        if not _table_exists(table)
    ]
    if missing_tables:
        raise RuntimeError(
            "Create all materialized tables before validation: "
            + ", ".join(missing_tables)
        )

    validations = _run_batch(
        [
            (
                "validate_checks",
                checks_validation_sql(config, start_date, end_date),
            ),
            (
                "validate_items",
                items_validation_sql(config, start_date, end_date),
            ),
            (
                "validate_aggregate",
                aggregate_validation_sql(config, start_date, end_date),
            ),
        ],
        context,
    )
    for validation in validations:
        _assert_results(
            [validation],
            AGGREGATE_VALIDATION_FIELDS
            if validation["label"] == "validate_aggregate"
            else ITEM_VALIDATION_FIELDS
            if validation["label"] == "validate_items"
            else FACT_VALIDATION_FIELDS,
        )
    results.extend(validations)
    return results


def _incremental(
    config: MaterializationConfig,
    start_date: str,
    end_date: str,
    context: Any,
) -> list[dict[str, Any]]:
    missing = [
        table
        for table in (
            config.target_checks_table,
            config.target_items_table,
            config.target_aggregate_table,
        )
        if not _table_exists(table)
    ]
    if missing:
        raise RuntimeError(
            "Materialized tables are missing; run bootstrap first: "
            + ", ".join(missing)
        )

    # Fail before refreshing checks if the explicit additive migration has not
    # been applied. Scheduled executions never ALTER the target schema.
    _require_item_context_schema(config)

    # Finish checks first: item reconciliation must use the exact complete
    # source snapshot represented by the materialized check.
    results = _run_batch(
        [
            (
                "merge_checks",
                checks_merge_sql(config, start_date, end_date),
            ),
        ],
        context,
    )
    results.extend(
        _assert_results(
            _run_batch(
                [("preflight_items", items_source_preflight_sql(
                    config, start_date, end_date
                ))],
                context,
            ),
            ITEM_PREFLIGHT_FIELDS,
        )
    )
    results.extend(
        _run_batch(
            [("merge_items", items_merge_sql(config, start_date, end_date))],
            context,
        )
    )
    # Never publish the aggregate merely because both MERGE queries completed.
    # Preserve row multiplicity, unique identities and exact source amounts.
    results.extend(
        _assert_fact_results(
            _run_batch(
                [
                    ("validate_checks", checks_validation_sql(
                        config, start_date, end_date
                    )),
                    ("validate_items", items_validation_sql(
                        config, start_date, end_date
                    )),
                ],
                context,
            ),
        )
    )
    results.extend(
        _run_batch(
            [
                (
                    "merge_aggregate",
                    aggregate_merge_sql(config, start_date, end_date),
                )
            ],
            context,
        )
    )
    results.extend(
        _assert_results(
            _run_batch(
                [("validate_aggregate", aggregate_validation_sql(
                    config, start_date, end_date
                ))],
                context,
            ),
            AGGREGATE_VALIDATION_FIELDS,
        )
    )
    return results


def _enrich_context(
    config: MaterializationConfig,
    start_date: str,
    end_date: str,
    context: Any,
) -> list[dict[str, Any]]:
    if not _table_exists(config.target_items_table):
        raise RuntimeError("Create materialized items before enriching context")
    _require_item_context_schema(config)
    fingerprint = items_context_fingerprint_sql(config, start_date, end_date)
    results = _run_batch([("context_core_before", fingerprint)], context)
    before = _first_result_row(results[0]["query_id"])
    fields = ("row_count", "key_count", "core_checksum")
    if any(before.get(field) is None for field in fields) or before["row_count"] != before["key_count"]:
        raise RuntimeError("Cannot enrich context without a valid unique-key core fingerprint")
    results.extend(_run_batch([
        ("enrich_item_context", items_context_enrichment_sql(config, start_date, end_date))
    ], context))
    after_results = _run_batch([("context_core_after", fingerprint)], context)
    after = _first_result_row(after_results[0]["query_id"])
    results.extend(after_results)
    if any(after.get(field) != before[field] for field in fields):
        raise RuntimeError("Item core changed during context enrichment; inspect concurrent refreshes")
    _log("context_core_preserved", **before)
    _log("context_enrichment_coverage", **{
        name: after.get(name) for name in (
            "missing_snapshot_items", "linked_context_items",
            "standalone_context_items", "unknown_context_items",
        )
    })
    return results


class _OptionalEnrichmentContext:
    """Give optional work a shorter clock while reserving real Lambda time."""

    def __init__(self, context: Any):
        self._context = context
        self._deadline = time.monotonic() + OPTIONAL_CONTEXT_BUDGET_MS / 1000
        self.aws_request_id = f"{context.aws_request_id}:recent-context"

    def get_remaining_time_in_millis(self) -> int:
        budget = int((self._deadline - time.monotonic()) * 1000)
        actual = self._context.get_remaining_time_in_millis() - OPTIONAL_CONTEXT_RESERVE_MS
        return max(0, min(budget, actual))


def _recent_context_range(
    start_date: str, end_date: str, *, now: datetime | None = None,
) -> tuple[str, str] | None:
    current = now if now is not None else datetime.now(BUSINESS_TIMEZONE)
    completed = current.astimezone(BUSINESS_TIMEZONE).date() - timedelta(days=1)
    end = min(date.fromisoformat(end_date), completed)
    start = max(date.fromisoformat(start_date), end - timedelta(days=6))
    return (start.isoformat(), end.isoformat()) if start <= end else None


def _optional_recent_context(
    config: MaterializationConfig, start_date: str, end_date: str, context: Any,
) -> dict[str, Any]:
    """Optional failures never rewrite the already committed core outcome."""
    result: dict[str, Any] = {}
    started_at = time.monotonic()
    try:
        dates = _recent_context_range(start_date, end_date)
        if dates is None:
            result = {"status": "skipped", "reason": "no_completed_dates"}
        else:
            result.update(start_date=dates[0], end_date=dates[1])
            remaining = context.get_remaining_time_in_millis()
            result["remaining_ms_at_start"] = remaining
            if remaining < OPTIONAL_CONTEXT_MIN_REMAINING_MS:
                result.update(status="skipped", reason="insufficient_time")
            else:
                result["budget_ms"] = OPTIONAL_CONTEXT_BUDGET_MS
                result["queries"] = _enrich_context(
                    config, *dates, _OptionalEnrichmentContext(context),
                )
                result["status"] = "succeeded"
    except Exception as error:
        result.update(status="failed", error_type=type(error).__name__, error=str(error))
    result["elapsed_seconds"] = round(time.monotonic() - started_at, 3)
    _log("optional_context_enrichment", **result)
    return result


def lambda_handler(event: dict[str, Any] | None, context: Any) -> dict[str, Any]:
    event = event or {}
    mode = str(event.get("mode", "incremental")).strip().lower()
    if mode not in {"bootstrap", "incremental", "backfill", "enrich_context"}:
        raise ValueError("mode must be bootstrap, incremental, backfill, or enrich_context")

    config = _config()
    start_date, end_date = _date_range(event, mode)
    bootstrap_stage = str(event.get("stage", "all")).strip().lower()
    if bootstrap_stage not in {
        "all",
        "checks",
        "items",
        "aggregate",
        "validate",
    }:
        raise ValueError(
            "bootstrap stage must be all, checks, items, aggregate, or validate"
        )
    started_at = time.monotonic()
    _log(
        "materialization_started",
        mode=mode,
        start_date=start_date,
        end_date=end_date,
        stage=bootstrap_stage if mode == "bootstrap" else None,
        request_id=context.aws_request_id,
    )

    try:
        if mode == "bootstrap":
            queries = _bootstrap(
                config,
                start_date,
                end_date,
                context,
                bootstrap_stage,
            )
        elif mode == "enrich_context":
            queries = _enrich_context(config, start_date, end_date, context)
        else:
            queries = _incremental(config, start_date, end_date, context)
    except Exception as error:
        _log(
            "materialization_failed",
            mode=mode,
            start_date=start_date,
            end_date=end_date,
            request_id=context.aws_request_id,
            elapsed_seconds=round(time.monotonic() - started_at, 3),
            error_type=type(error).__name__,
            error=str(error),
        )
        raise

    optional_enrichment = None
    if mode in {"incremental", "backfill"}:
        _log(
            "core_materialization_succeeded", mode=mode,
            start_date=start_date, end_date=end_date,
            request_id=context.aws_request_id,
            elapsed_seconds=round(time.monotonic() - started_at, 3),
        )
    if mode == "incremental":
        optional_enrichment = _optional_recent_context(config, start_date, end_date, context)

    response = {
        "ok": True,
        "mode": mode,
        "start_date": start_date,
        "end_date": end_date,
        "stage": bootstrap_stage if mode == "bootstrap" else None,
        "elapsed_seconds": round(time.monotonic() - started_at, 3),
        "queries": queries,
    }
    if optional_enrichment is not None:
        response["optional_enrichment"] = optional_enrichment
    _log("materialization_succeeded", **response)
    return response
