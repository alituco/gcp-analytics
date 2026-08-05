"""Run Olo Silver materialization directly with an authenticated AWS CLI."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any

LAMBDA_DIR = Path(__file__).resolve().parent / "lambda"
sys.path.insert(0, str(LAMBDA_DIR))

from materialization import (  # noqa: E402
    TABLE_SPECS,
    add_columns_sql,
    bootstrap_sql,
    delete_sql,
    insert_sql,
    validation_sql,
)

AWS_BIN = os.environ.get("AWS_BIN", "aws")
REGION = os.environ.get("AWS_REGION_NAME", "us-west-1")
WORKGROUP = os.environ.get("ATHENA_WORKGROUP", "ETL_Workgroup")
DATABASE = os.environ.get("ATHENA_DATABASE", "gcp_silver")


def aws(arguments: list[str], expect_json: bool = True) -> Any:
    result = subprocess.run(
        [AWS_BIN, *arguments],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    if not expect_json:
        return result.stdout.strip()
    return json.loads(result.stdout)


def table(qualified_name: str) -> dict[str, Any] | None:
    database, name = qualified_name.split(".", 1)
    result = subprocess.run(
        [
            AWS_BIN,
            "glue",
            "get-table",
            "--region",
            REGION,
            "--database-name",
            database,
            "--name",
            name,
            "--output",
            "json",
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode == 0:
        return json.loads(result.stdout)["Table"]
    if "EntityNotFoundException" in result.stderr:
        return None
    raise RuntimeError(result.stderr.strip())


def columns(qualified_name: str) -> list[tuple[str, str]]:
    definition = table(qualified_name)
    if not definition:
        raise RuntimeError(f"Missing source table: {qualified_name}")
    return [
        (column["Name"], column["Type"])
        for column in definition["StorageDescriptor"].get("Columns", [])
    ]


def start_query(label: str, sql: str, run_id: str) -> dict[str, str]:
    response = aws(
        [
            "athena",
            "start-query-execution",
            "--region",
            REGION,
            "--work-group",
            WORKGROUP,
            "--query-execution-context",
            f"Database={DATABASE}",
            "--client-request-token",
            f"olo-silver:{run_id}:{label}"[:128],
            "--query-string",
            sql,
            "--output",
            "json",
        ]
    )
    query_id = response["QueryExecutionId"]
    print(json.dumps({"event": "query_started", "label": label, "query_id": query_id}))
    return {"label": label, "query_id": query_id}


def run_batch(statements: list[tuple[str, str]]) -> list[dict[str, str]]:
    if not statements:
        return []
    run_id = uuid.uuid4().hex
    pending = {
        query["query_id"]: query["label"]
        for query in (start_query(label, sql, run_id) for label, sql in statements)
    }
    completed = []
    while pending:
        for query_id, label in list(pending.items()):
            response = aws(
                [
                    "athena",
                    "get-query-execution",
                    "--region",
                    REGION,
                    "--query-execution-id",
                    query_id,
                    "--output",
                    "json",
                ]
            )
            status = response["QueryExecution"]["Status"]
            state = status["State"]
            if state in {"QUEUED", "RUNNING"}:
                continue
            if state != "SUCCEEDED":
                raise RuntimeError(
                    f"Athena {label} {state}: "
                    f"{status.get('StateChangeReason', 'unknown error')}"
                )
            completed.append({"label": label, "query_id": query_id})
            del pending[query_id]
            print(
                json.dumps(
                    {"event": "query_succeeded", "label": label, "query_id": query_id}
                )
            )
        if pending:
            time.sleep(2)
    return completed


def first_result(query_id: str) -> dict[str, str | None]:
    response = aws(
        [
            "athena",
            "get-query-results",
            "--region",
            REGION,
            "--query-execution-id",
            query_id,
            "--max-results",
            "2",
            "--output",
            "json",
        ]
    )
    result_set = response["ResultSet"]
    names = [column["Name"] for column in result_set["ResultSetMetadata"]["ColumnInfo"]]
    rows = result_set.get("Rows", [])
    if len(rows) < 2:
        return {}
    values = rows[1].get("Data", [])
    return {
        name: values[index].get("VarCharValue") if index < len(values) else None
        for index, name in enumerate(names)
    }


def source_columns() -> dict[str, list[tuple[str, str]]]:
    return {spec.target: columns(spec.source) for spec in TABLE_SPECS}


def ensure_tables(all_columns: dict[str, list[tuple[str, str]]]) -> None:
    run_batch(
        [
            (
                f"bootstrap_{spec.target_table}",
                bootstrap_sql(spec, all_columns[spec.target]),
            )
            for spec in TABLE_SPECS
            if table(spec.target) is None
        ]
    )


def sync_schemas(all_columns: dict[str, list[tuple[str, str]]]) -> None:
    statements = []
    for spec in TABLE_SPECS:
        source = all_columns[spec.target]
        target = dict(columns(spec.target))
        source_by_name = dict(source)
        incompatible = [
            name for name, kind in source if name in target and target[name] != kind
        ]
        if incompatible:
            raise RuntimeError(
                f"Incompatible source/target types for {spec.target}: "
                + ", ".join(incompatible)
            )
        unexpected = [
            name
            for name in target
            if name != "silvered_at" and name not in source_by_name
        ]
        if unexpected:
            raise RuntimeError(
                f"Unexpected target columns in {spec.target}: " + ", ".join(unexpected)
            )
        additions = [(name, kind) for name, kind in source if name not in target]
        if additions:
            statements.append(
                (f"schema_{spec.target_table}", add_columns_sql(spec, additions))
            )
    run_batch(statements)


def refresh(
    all_columns: dict[str, list[tuple[str, str]]],
    start_date: str,
    end_date: str,
) -> None:
    run_batch(
        [
            (f"delete_{spec.target_table}", delete_sql(spec, start_date, end_date))
            for spec in TABLE_SPECS
        ]
    )
    run_batch(
        [
            (
                f"insert_{spec.target_table}",
                insert_sql(spec, all_columns[spec.target], start_date, end_date),
            )
            for spec in TABLE_SPECS
        ]
    )


def validate() -> list[dict[str, Any]]:
    missing = [spec.target for spec in TABLE_SPECS if table(spec.target) is None]
    if missing:
        raise RuntimeError("Missing Olo Silver tables: " + ", ".join(missing))
    queries = run_batch(
        [
            (f"validate_{spec.target_table}", validation_sql(spec))
            for spec in TABLE_SPECS
        ]
    )
    results = []
    for query in queries:
        result = first_result(query["query_id"])
        result["table"] = query["label"].removeprefix("validate_")
        results.append(result)
        checks = (
            "row_count_matches",
            "hash_groups_match",
            "first_date_matches",
            "latest_date_matches",
        )
        if any(result.get(check) != "true" for check in checks):
            raise RuntimeError("Olo Silver validation failed: " + json.dumps(result))
    return results


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("bootstrap", "incremental", "validate"))
    parser.add_argument("--start-date")
    parser.add_argument("--end-date")
    arguments = parser.parse_args()

    if arguments.mode != "validate":
        all_columns = source_columns()
        ensure_tables(all_columns)
        sync_schemas(all_columns)
        if arguments.mode == "incremental":
            if not arguments.start_date or not arguments.end_date:
                parser.error("incremental requires --start-date and --end-date")
            refresh(all_columns, arguments.start_date, arguments.end_date)

    results = validate()
    print(json.dumps({"ok": True, "tables": results}, indent=2))


if __name__ == "__main__":
    main()
