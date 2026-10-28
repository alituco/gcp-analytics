"""Scheduled Rusty Taco Silver materialization Lambda."""

from __future__ import annotations

import json
import os
import time
from datetime import date, timedelta
from typing import Any

import boto3

from materialization_sql import (
    MaterializationConfig,
    aggregate_bootstrap_sql,
    aggregate_merge_sql,
    aggregate_validation_sql,
    checks_bootstrap_sql,
    checks_merge_sql,
    checks_validation_sql,
    date_text,
    items_bootstrap_sql,
    items_merge_sql,
    items_source_preflight_sql,
    items_validation_sql,
)

REGION = os.environ.get("AWS_REGION", "us-west-1")
WORKGROUP = os.environ.get("ATHENA_WORKGROUP", "ETL_Workgroup")
DATABASE = os.environ.get("ATHENA_DATABASE", "gcp_silver")
LOOKBACK_DAYS = int(os.environ.get("LOOKBACK_DAYS", "35"))
FULL_START_DATE = os.environ.get("FULL_START_DATE", "2024-01-01")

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

    while pending:
        if context.get_remaining_time_in_millis() < 20_000:
            for query_id in pending:
                athena.stop_query_execution(QueryExecutionId=query_id)
            raise TimeoutError("Stopped Athena queries before Lambda timeout")

        for query_id, label in list(pending.items()):
            response = athena.get_query_execution(QueryExecutionId=query_id)
            execution = response.get("QueryExecution", {})
            status = execution.get("Status", {})
            state = status.get("State")
            if state in {"QUEUED", "RUNNING"}:
                continue
            if state != "SUCCEEDED":
                reason = status.get("StateChangeReason", "unknown error")
                for pending_query_id in pending:
                    if pending_query_id != query_id:
                        athena.stop_query_execution(
                            QueryExecutionId=pending_query_id
                        )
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

    return completed


def _run_batch(
    statements: list[tuple[str, str]], context: Any
) -> list[dict[str, Any]]:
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
    return start_date, end_date


def _bootstrap(
    config: MaterializationConfig,
    start_date: str,
    end_date: str,
    context: Any,
    stage: str,
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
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


def lambda_handler(event: dict[str, Any] | None, context: Any) -> dict[str, Any]:
    event = event or {}
    mode = str(event.get("mode", "incremental")).strip().lower()
    if mode not in {"bootstrap", "incremental", "backfill"}:
        raise ValueError("mode must be bootstrap, incremental, or backfill")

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

    response = {
        "ok": True,
        "mode": mode,
        "start_date": start_date,
        "end_date": end_date,
        "stage": bootstrap_stage if mode == "bootstrap" else None,
        "elapsed_seconds": round(time.monotonic() - started_at, 3),
        "queries": queries,
    }
    _log("materialization_succeeded", **response)
    return response
