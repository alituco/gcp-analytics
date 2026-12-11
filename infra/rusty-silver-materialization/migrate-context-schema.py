#!/usr/bin/env python3
"""Inspect or add nullable receipt-context/provenance columns to existing items.

Uses the already authenticated AWS CLI; no SDK, credentials, roles, schedules,
or application configuration are created. Default operation is read-only.
"""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
from materialization_sql import ITEM_SCHEMA_COLUMNS, items_context_schema_sql

ACCOUNT = "377790490017"
REGION = "us-west-1"
TABLE = "gcp_silver.rusty_items_materialized_v1"


def missing_columns(table: dict) -> tuple[str, ...]:
    columns = {column["Name"]: column["Type"].lower()
               for column in table.get("StorageDescriptor", {}).get("Columns", [])}
    if table.get("Parameters", {}).get("table_type", "").upper() != "ICEBERG":
        raise RuntimeError("Expected the existing Iceberg item table")
    wrong = [column for column in ITEM_SCHEMA_COLUMNS
             if column in columns and columns[column] not in {"string", "varchar"}]
    if wrong:
        raise RuntimeError(f"Existing context columns have incompatible types: {wrong}")
    return tuple(column for column in ITEM_SCHEMA_COLUMNS if column not in columns)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default=os.environ.get("AWS_PROFILE", "dev"))
    parser.add_argument("--region", default=os.environ.get("AWS_REGION", REGION))
    parser.add_argument("--workgroup", default="ETL_Workgroup")
    parser.add_argument("--apply", action="store_true", help="Apply only the missing nullable columns")
    parser.add_argument("--require-ready", action="store_true", help="Read-only deployment gate: fail if any required column is missing")
    args = parser.parse_args()
    if args.apply and args.require_ready:
        parser.error("--apply and --require-ready cannot be combined")
    if args.region != REGION:
        raise SystemExit(f"Expected region {REGION}")

    def aws(*arguments):
        result = subprocess.run(
            ["aws", "--profile", args.profile, "--region", args.region, *arguments,
             "--output", "json"], check=True, capture_output=True, text=True,
        )
        return json.loads(result.stdout) if result.stdout.strip() else {}

    if aws("sts", "get-caller-identity").get("Account") != ACCOUNT:
        raise SystemExit("Unexpected AWS account; no changes made")
    database, name = TABLE.split(".", 1)

    def inspect():
        return missing_columns(aws("glue", "get-table", "--database-name", database, "--name", name)["Table"])

    missing = inspect()
    if not missing:
        print(json.dumps({"table": TABLE, "status": "ready", "changed": False}))
        return
    if args.require_ready:
        raise SystemExit(f"Required item schema is not ready; missing={missing}")
    sql = items_context_schema_sql(TABLE, missing)
    print(json.dumps({"table": TABLE, "missing_columns": missing, "sql": sql, "apply": args.apply}), flush=True)
    if not args.apply:
        return

    query_id = aws(
        "athena", "start-query-execution", "--query-string", sql,
        "--query-execution-context", json.dumps({"Database": database}),
        "--work-group", args.workgroup,
    )["QueryExecutionId"]
    print(json.dumps({"query_id": query_id}), flush=True)
    deadline = time.monotonic() + 300
    while True:
        execution = aws("athena", "get-query-execution", "--query-execution-id", query_id)["QueryExecution"]
        state = execution["Status"]["State"]
        if state == "SUCCEEDED":
            break
        if state in {"FAILED", "CANCELLED"}:
            raise RuntimeError(f"Schema migration {state}: {execution['Status'].get('StateChangeReason', '')}")
        if time.monotonic() >= deadline:
            aws("athena", "stop-query-execution", "--query-execution-id", query_id)
            raise TimeoutError("Stopped schema migration after five minutes")
        time.sleep(2)
    remaining = inspect()
    if remaining:
        raise RuntimeError(f"Schema verification failed; still missing {remaining}")
    print(json.dumps({"table": TABLE, "status": "ready", "changed": True, "query_id": query_id}))


if __name__ == "__main__":
    main()
