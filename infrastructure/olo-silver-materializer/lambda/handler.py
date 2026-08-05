"""Scheduled source-faithful Olo Bronze-to-Silver materializer."""

from __future__ import annotations

import json
import os
import time
from datetime import date, timedelta
from typing import Any

import boto3

from materialization import (
    TABLE_SPECS,
    add_columns_sql,
    bootstrap_sql,
    date_text,
    delete_sql,
    insert_sql,
    validation_sql,
)

REGION = os.environ.get("AWS_REGION", "us-west-1")
WORKGROUP = os.environ.get("ATHENA_WORKGROUP", "ETL_Workgroup")
DATABASE = os.environ.get("ATHENA_DATABASE", "gcp_silver")
LOOKBACK_DAYS = int(os.environ.get("LOOKBACK_DAYS", "7"))

athena = boto3.client("athena", region_name=REGION)
glue = boto3.client("glue", region_name=REGION)


def _log(event: str, **values: Any) -> None:
    print(json.dumps({"event": event, **values}, default=str, sort_keys=True))


def _table_exists(qualified_table: str) -> bool:
    database, table = qualified_table.split(".", 1)
    try:
        glue.get_table(DatabaseName=database, Name=table)
        return True
    except glue.exceptions.EntityNotFoundException:
        return False


def _columns(qualified_table: str) -> list[tuple[str, str]]:
    database, table = qualified_table.split(".", 1)
    response = glue.get_table(DatabaseName=database, Name=table)
    columns = response["Table"]["StorageDescriptor"].get("Columns", [])
    return [(column["Name"], column["Type"]) for column in columns]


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
                        athena.stop_query_execution(QueryExecutionId=pending_query_id)
                raise RuntimeError(f"Athena {label} query {query_id} {state}: {reason}")
            statistics = execution.get("Statistics", {})
            result = {
                "label": label,
                "query_id": query_id,
                "data_scanned_bytes": statistics.get("DataScannedInBytes", 0),
                "engine_ms": statistics.get("EngineExecutionTimeInMillis", 0),
                "total_ms": statistics.get("TotalExecutionTimeInMillis", 0),
            }
            completed.append(result)
            del pending[query_id]
            _log("query_succeeded", **result)

        if pending:
            time.sleep(2)

    return completed


def _run_batch(statements: list[tuple[str, str]], context: Any) -> list[dict[str, Any]]:
    if not statements:
        return []
    request_id = context.aws_request_id
    queries = [_start_query(sql, label, request_id) for label, sql in statements]
    return _wait_for_queries(queries, context)


def _first_result_row(query_id: str) -> dict[str, str | None]:
    response = athena.get_query_results(
        QueryExecutionId=query_id,
        MaxResults=2,
    )
    result_set = response.get("ResultSet", {})
    columns = [
        column.get("Name", "")
        for column in result_set.get("ResultSetMetadata", {}).get("ColumnInfo", [])
    ]
    rows = result_set.get("Rows", [])
    if len(rows) < 2:
        return {}
    cells = rows[1].get("Data", [])
    return {
        column: (cells[index].get("VarCharValue") if index < len(cells) else None)
        for index, column in enumerate(columns)
    }


def _source_columns() -> dict[str, list[tuple[str, str]]]:
    return {spec.target: _columns(spec.source) for spec in TABLE_SPECS}


def _ensure_tables(
    source_columns: dict[str, list[tuple[str, str]]], context: Any
) -> list[dict[str, Any]]:
    statements = []
    for spec in TABLE_SPECS:
        if not _table_exists(spec.target):
            statements.append(
                (
                    f"bootstrap_{spec.target_table}",
                    bootstrap_sql(spec, source_columns[spec.target]),
                )
            )
    return _run_batch(statements, context)


def _sync_schemas(
    source_columns: dict[str, list[tuple[str, str]]], context: Any
) -> list[dict[str, Any]]:
    statements = []
    for spec in TABLE_SPECS:
        source = source_columns[spec.target]
        target = _columns(spec.target)
        source_by_name = dict(source)
        target_by_name = dict(target)

        incompatible = [
            name
            for name, kind in source
            if name in target_by_name and target_by_name[name] != kind
        ]
        if incompatible:
            raise RuntimeError(
                f"Incompatible source/target types for {spec.target}: "
                + ", ".join(incompatible)
            )

        unexpected = [
            name
            for name in target_by_name
            if name != "silvered_at" and name not in source_by_name
        ]
        if unexpected:
            raise RuntimeError(
                f"Target columns no longer exist in {spec.source}: "
                + ", ".join(unexpected)
            )

        additions = [
            (name, kind) for name, kind in source if name not in target_by_name
        ]
        if additions:
            statements.append(
                (
                    f"schema_{spec.target_table}",
                    add_columns_sql(spec, additions),
                )
            )
    return _run_batch(statements, context)


def _refresh(
    source_columns: dict[str, list[tuple[str, str]]],
    start_date: str,
    end_date: str,
    context: Any,
) -> list[dict[str, Any]]:
    results = _run_batch(
        [
            (
                f"delete_{spec.target_table}",
                delete_sql(spec, start_date, end_date),
            )
            for spec in TABLE_SPECS
        ],
        context,
    )
    results.extend(
        _run_batch(
            [
                (
                    f"insert_{spec.target_table}",
                    insert_sql(
                        spec,
                        source_columns[spec.target],
                        start_date,
                        end_date,
                    ),
                )
                for spec in TABLE_SPECS
            ],
            context,
        )
    )
    return results


def _validate(context: Any) -> list[dict[str, Any]]:
    missing = [spec.target for spec in TABLE_SPECS if not _table_exists(spec.target)]
    if missing:
        raise RuntimeError("Missing Olo Silver tables: " + ", ".join(missing))

    validations = _run_batch(
        [
            (f"validate_{spec.target_table}", validation_sql(spec))
            for spec in TABLE_SPECS
        ],
        context,
    )
    failed = []
    for validation in validations:
        result = _first_result_row(validation["query_id"])
        validation["result"] = result
        checks = (
            "row_count_matches",
            "hash_groups_match",
            "first_date_matches",
            "latest_date_matches",
        )
        if any(result.get(field) != "true" for field in checks):
            failed.append({"label": validation["label"], "result": result})
    if failed:
        raise RuntimeError("Olo Silver parity validation failed: " + json.dumps(failed))
    return validations


def _date_range(event: dict[str, Any]) -> tuple[str, str]:
    today = date.today()
    default_start = (today - timedelta(days=LOOKBACK_DAYS)).isoformat()
    start = date_text(str(event.get("start_date", default_start)))
    end = date_text(str(event.get("end_date", today.isoformat())))
    if start > end:
        raise ValueError("start_date must be on or before end_date")
    return start, end


def lambda_handler(event: dict[str, Any] | None, context: Any) -> dict[str, Any]:
    payload = event or {}
    mode = str(payload.get("mode", "incremental")).strip().lower()
    if mode not in {"bootstrap", "incremental", "validate"}:
        raise ValueError("mode must be bootstrap, incremental, or validate")

    _log("materialization_started", mode=mode)
    results: list[dict[str, Any]] = []

    if mode != "validate":
        source_columns = _source_columns()
        results.extend(_ensure_tables(source_columns, context))
        results.extend(_sync_schemas(source_columns, context))
        if mode == "incremental":
            start_date, end_date = _date_range(payload)
            results.extend(
                _refresh(
                    source_columns,
                    start_date,
                    end_date,
                    context,
                )
            )

    validations = _validate(context)
    response = {
        "ok": True,
        "mode": mode,
        "table_count": len(TABLE_SPECS),
        "queries": results,
        "validations": validations,
    }
    _log(
        "materialization_succeeded",
        mode=mode,
        table_count=len(TABLE_SPECS),
        query_count=len(results) + len(validations),
    )
    return response
