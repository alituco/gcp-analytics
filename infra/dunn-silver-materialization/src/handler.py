"""Refresh the physical Dunn Brothers canonical-check Silver tables."""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import boto3

from materialization_sql import (
    ALL_SOURCES_VIEW,
    CANONICAL_TABLE,
    CONTROL_VIEW,
    QUALITY_TABLE,
    QUARANTINE_TABLE,
    REPAIR_SOURCE_VIEW,
    TARGET_LOCATIONS,
    VALIDATION_TABLE,
    date_text,
    post_refresh_validation_sql,
    preflight_sql,
    refresh_statements,
)

REGION = os.environ.get("AWS_REGION", "us-west-1")
WORKGROUP = os.environ.get("ATHENA_WORKGROUP", "ETL_Workgroup")
DATABASE = os.environ.get("ATHENA_DATABASE", "gcp_silver")
TIMEZONE = os.environ.get("MATERIALIZATION_TIMEZONE", "America/Los_Angeles")
LOOKBACK_DAYS = int(os.environ.get("LOOKBACK_DAYS", "35"))
MAX_RANGE_DAYS = int(os.environ.get("MAX_RANGE_DAYS", "62"))

athena = boto3.client("athena", region_name=REGION)
glue = boto3.client("glue", region_name=REGION)

SOURCE_OBJECTS = (
    CONTROL_VIEW,
    ALL_SOURCES_VIEW,
    REPAIR_SOURCE_VIEW,
)
TARGET_DATE_COLUMNS = {
    QUALITY_TABLE: "business_date",
    CANONICAL_TABLE: "busi_date",
    QUARANTINE_TABLE: "busi_date",
    VALIDATION_TABLE: "business_date",
}
VALIDATION_FIELDS = (
    "quality_has_rows",
    "quality_keys_unique",
    "canonical_rows_match",
    "canonical_keys_match",
    "canonical_keys_unique",
    "canonical_sales_match",
    "quarantine_rows_match",
    "validation_rows_match",
    "validation_reaches_end_date",
)


def _log(event: str, **values: Any) -> None:
    print(json.dumps({"event": event, **values}, default=str, sort_keys=True))


def _table(database: str, name: str) -> dict[str, Any]:
    try:
        return glue.get_table(DatabaseName=database, Name=name)["Table"]
    except glue.exceptions.EntityNotFoundException as error:
        raise RuntimeError(f"Required Glue object is missing: {database}.{name}") from error


def _verify_catalog_contract() -> None:
    for qualified_name in SOURCE_OBJECTS:
        database, name = qualified_name.split(".", 1)
        _table(database, name)

    for qualified_name, expected_location in TARGET_LOCATIONS.items():
        database, name = qualified_name.split(".", 1)
        current = _table(database, name)
        parameters = current.get("Parameters") or {}
        descriptor = current.get("StorageDescriptor") or {}
        actual_location = str(descriptor.get("Location") or "").rstrip("/")
        if parameters.get("table_type") != "ICEBERG":
            raise RuntimeError(f"Refusing non-Iceberg target: {qualified_name}")
        if actual_location != expected_location.rstrip("/"):
            raise RuntimeError(
                f"Refusing unexpected target location for {qualified_name}: "
                f"{actual_location}"
            )


def _date_range(event: dict[str, Any]) -> tuple[str, str]:
    local_today = datetime.now(ZoneInfo(TIMEZONE)).date()
    default_end = local_today - timedelta(days=1)
    default_start = default_end - timedelta(days=max(LOOKBACK_DAYS - 1, 0))
    start = date_text(str(event.get("start_date", default_start.isoformat())))
    end = date_text(str(event.get("end_date", default_end.isoformat())))
    start_date = datetime.fromisoformat(start).date()
    end_date = datetime.fromisoformat(end).date()
    if start_date > end_date:
        raise ValueError("start_date must be on or before end_date")
    if end_date >= local_today:
        raise ValueError("end_date must be T-1 or earlier in America/Los_Angeles")
    range_days = (end_date - start_date).days + 1
    if range_days > MAX_RANGE_DAYS:
        raise ValueError(
            f"Requested {range_days} days; maximum per invocation is "
            f"{MAX_RANGE_DAYS}. Run historical backfills in monthly chunks."
        )
    return start, end


def _start_query(sql: str, label: str, request_id: str) -> str:
    response = athena.start_query_execution(
        QueryString=sql,
        QueryExecutionContext={"Database": DATABASE},
        WorkGroup=WORKGROUP,
        ClientRequestToken=f"{request_id}:{label}"[:128],
    )
    query_id = response["QueryExecutionId"]
    _log("query_started", label=label, query_id=query_id)
    return query_id


def _wait_for_query(query_id: str, label: str, context: Any) -> dict[str, Any]:
    while True:
        if context.get_remaining_time_in_millis() < 20_000:
            athena.stop_query_execution(QueryExecutionId=query_id)
            raise TimeoutError(f"Stopped {label} before the Lambda timeout")

        response = athena.get_query_execution(QueryExecutionId=query_id)
        execution = response.get("QueryExecution") or {}
        status = execution.get("Status") or {}
        state = status.get("State")
        if state in {"QUEUED", "RUNNING"}:
            time.sleep(2)
            continue
        if state != "SUCCEEDED":
            reason = status.get("StateChangeReason") or "unknown Athena error"
            raise RuntimeError(f"Athena {label} query {query_id} {state}: {reason}")

        statistics = execution.get("Statistics") or {}
        result = {
            "label": label,
            "query_id": query_id,
            "data_scanned_bytes": statistics.get("DataScannedInBytes", 0),
            "engine_ms": statistics.get("EngineExecutionTimeInMillis", 0),
            "total_ms": statistics.get("TotalExecutionTimeInMillis", 0),
        }
        _log("query_succeeded", **result)
        return result


def _run_query(sql: str, label: str, context: Any) -> dict[str, Any]:
    query_id = _start_query(sql, label, context.aws_request_id)
    return _wait_for_query(query_id, label, context)


def _first_result_row(query_id: str) -> dict[str, str | None]:
    response = athena.get_query_results(QueryExecutionId=query_id, MaxResults=2)
    result_set = response.get("ResultSet") or {}
    metadata = result_set.get("ResultSetMetadata") or {}
    columns = [
        column.get("Name", "") for column in metadata.get("ColumnInfo") or []
    ]
    rows = result_set.get("Rows") or []
    if len(rows) < 2:
        return {}
    cells = rows[1].get("Data") or []
    return {
        column: cells[index].get("VarCharValue") if index < len(cells) else None
        for index, column in enumerate(columns)
    }


def _preflight(start_date: str, end_date: str, context: Any) -> dict[str, Any]:
    result = _run_query(preflight_sql(start_date, end_date), "preflight", context)
    row = _first_result_row(result["query_id"])
    if row.get("control_max_date") != end_date:
        raise RuntimeError(
            "Dunn daily control snapshot is stale: expected through "
            f"{end_date}, found {row.get('control_max_date') or 'no rows'}"
        )
    if int(row.get("control_rows") or 0) <= 0:
        raise RuntimeError("Dunn daily control snapshot has no rows in the window")
    if int(row.get("source_rows") or 0) <= 0:
        raise RuntimeError("Dunn check sources have no rows in the window")
    _log("preflight_succeeded", **row)
    result["result"] = row
    return result


def _validate(start_date: str, end_date: str, context: Any) -> dict[str, Any]:
    result = _run_query(
        post_refresh_validation_sql(start_date, end_date),
        "validate_refresh",
        context,
    )
    row = _first_result_row(result["query_id"])
    failed = [field for field in VALIDATION_FIELDS if row.get(field) != "true"]
    if failed:
        raise RuntimeError(
            "Dunn Silver post-refresh validation failed "
            f"({', '.join(failed)}): {json.dumps(row, sort_keys=True)}"
        )
    _log("validation_succeeded", **row)
    result["result"] = row
    return result


def lambda_handler(event: dict[str, Any] | None, context: Any) -> dict[str, Any]:
    event = event or {}
    mode = str(event.get("mode", "incremental")).strip().lower()
    if mode not in {"incremental", "backfill"}:
        raise ValueError("mode must be incremental or backfill")

    start_date, end_date = _date_range(event)
    started_at = time.monotonic()
    completed: list[dict[str, Any]] = []
    _log(
        "materialization_started",
        mode=mode,
        start_date=start_date,
        end_date=end_date,
        request_id=context.aws_request_id,
    )

    try:
        _verify_catalog_contract()
        completed.append(_preflight(start_date, end_date, context))
        for label, sql in refresh_statements(start_date, end_date):
            completed.append(_run_query(sql, label, context))
        completed.append(_validate(start_date, end_date, context))
    except Exception as error:
        _log(
            "materialization_failed",
            mode=mode,
            start_date=start_date,
            end_date=end_date,
            completed_labels=[query["label"] for query in completed],
            error=str(error),
        )
        raise

    response = {
        "ok": True,
        "mode": mode,
        "start_date": start_date,
        "end_date": end_date,
        "elapsed_seconds": round(time.monotonic() - started_at, 3),
        "queries": completed,
    }
    _log("materialization_succeeded", **response)
    return response
