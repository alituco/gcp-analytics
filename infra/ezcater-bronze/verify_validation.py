"""Compare deployed and candidate aggregate SELECTs without running ingestion.

Uses the AWS CLI and an already downloaded deployed package/state snapshot.
Only SELECT statements are submitted. Reports contain aggregate counts and
execution statistics, never order/customer values. No operational state changes.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import time
import types


REGION = "us-west-1"
ACCOUNT = "377790490017"
WORKGROUP = "ETL_Workgroup"


def aws(*args):
    result = subprocess.run(
        ["aws", *args, "--region", REGION, "--output", "json"],
        check=True, capture_output=True, text=True,
    )
    return json.loads(result.stdout)


def load_handler(root, name):
    # Query rendering does not instantiate SDK clients. Lambda supplies boto3.
    sys.modules.setdefault("boto3", types.ModuleType("boto3"))
    sys.path.insert(0, str(root))
    try:
        spec = importlib.util.spec_from_file_location(name, root / "handler.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.pop(0)


def table_scans(value):
    counts = {}

    def visit(node):
        if isinstance(node, dict):
            if node.get("Name", "").startswith(("Scan", "TableScan")):
                identifier = json.loads(node.get("Identifier", "{}"))
                table = identifier.get("table", "unknown")
                counts[table] = counts.get(table, 0) + 1
            for child in node.values():
                visit(child)
        elif isinstance(node, list):
            for child in node:
                visit(child)

    visit(value)
    return counts


def execute(sql, directory):
    statement = "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--")).lstrip()
    if not statement.startswith(("WITH ", "SELECT ")):
        raise ValueError("Verification accepts aggregate SELECT statements only")
    directory.mkdir(parents=True, exist_ok=True)
    sql_hash = hashlib.sha256(sql.encode()).hexdigest()
    execution_file = directory / "query.json"
    if execution_file.exists():
        saved = json.loads(execution_file.read_text())
        if saved["sql_sha256"] != sql_hash:
            raise ValueError(f"Changed SQL for saved verification: {directory}")
        query_id = saved["id"]
    else:
        token = hashlib.sha256((str(directory.resolve()) + sql_hash).encode()).hexdigest()
        query_id = aws(
            "athena", "start-query-execution", "--query-string", sql,
            "--client-request-token", token, "--work-group", WORKGROUP,
            "--query-execution-context", "Database=gcp_raw,Catalog=AwsDataCatalog",
        )["QueryExecutionId"]
        execution_file.write_text(json.dumps({"id": query_id, "sql_sha256": sql_hash}))
    deadline = time.monotonic() + 900
    while True:
        execution = aws("athena", "get-query-execution", "--query-execution-id", query_id)["QueryExecution"]
        status = execution["Status"]["State"]
        if status == "SUCCEEDED":
            break
        if status in ("FAILED", "CANCELLED"):
            raise RuntimeError(f"Verification query {query_id}: {execution['Status']}")
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Verification query {query_id} is still active; rerun to resume")
        time.sleep(2)
    result = aws("athena", "get-query-results", "--query-execution-id", query_id, "--max-results", "3")["ResultSet"]
    if len(result["Rows"]) != 2:
        raise ValueError(f"Expected one aggregate result row: {query_id}")
    names = [col["Name"] for col in result["ResultSetMetadata"]["ColumnInfo"]]
    values = [cell.get("VarCharValue") for cell in result["Rows"][1]["Data"]]
    # Runtime statistics may arrive shortly after the query result is ready.
    runtime_deadline = time.monotonic() + 30
    while True:
        runtime = aws("athena", "get-query-runtime-statistics", "--query-execution-id", query_id)
        scans = table_scans(runtime)
        if scans:
            break
        if time.monotonic() >= runtime_deadline:
            raise RuntimeError(f"Runtime plan not available yet for {query_id}; rerun to resume")
        time.sleep(2)
    report = {
        "id": query_id, "result": dict(zip(names, values)),
        "statistics": execution.get("Statistics", {}), "table_scans": scans,
    }
    (directory / "report.json").write_text(json.dumps(report, indent=2))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--brand", action="append", choices=("rusty_taco", "dunn_brothers", "mooyah"))
    args = parser.parse_args()
    identity = aws("sts", "get-caller-identity")
    if identity["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    candidate_root = Path(__file__).resolve().parent
    # This verifier covers the validation-only rewrite. Require the imported
    # helpers to match, so Python's module cache cannot mask a helper change.
    for name in ("customer_data.py", "caterer_map.py"):
        if (args.baseline / name).read_bytes() != (candidate_root / name).read_bytes():
            raise ValueError(f"Unexpected helper change outside validation: {name}")
    baseline = load_handler(args.baseline.resolve(), "baseline_handler")
    candidate = load_handler(candidate_root, "candidate_handler")
    state = json.loads(args.state.read_text())
    summaries = []
    for brand in args.brand or candidate.BRANDS:
        cutoff = state["brands"][brand]["cutoff"]
        old, new = baseline.statements(cutoff, brand), candidate.statements(cutoff, brand)
        for stage in ("pending", "merge", "customer_validate"):
            if old[stage] != new[stage]:
                raise ValueError(f"Unexpected change outside reconciliation: {brand}/{stage}")
        for stage in ("preflight", "validate"):
            with ThreadPoolExecutor(max_workers=2) as pool:
                old_job = pool.submit(execute, old[stage], args.output / brand / stage / "baseline")
                new_job = pool.submit(execute, new[stage], args.output / brand / stage / "candidate")
                reference, optimized = old_job.result(), new_job.result()
            if reference["result"] != optimized["result"]:
                keys = set(reference["result"]) | set(optimized["result"])
                differences = {
                    key: [reference["result"].get(key), optimized["result"].get(key)]
                    for key in sorted(keys)
                    if reference["result"].get(key) != optimized["result"].get(key)
                }
                raise ValueError(f"Aggregate results differ: {brand}/{stage}: {differences}")
            # The saved run already ingested this cutoff; every error gate must
            # still pass, as well as agreeing with the deployed implementation.
            candidate.validate_counts(optimized["result"])
            summary = {
                "brand": brand, "stage": stage, "cutoff": cutoff,
                "columns_equal": len(reference["result"]),
                "baseline_query": reference["id"], "candidate_query": optimized["id"],
                "baseline_scans": reference["table_scans"], "candidate_scans": optimized["table_scans"],
                "baseline_bytes": reference["statistics"].get("DataScannedInBytes"),
                "candidate_bytes": optimized["statistics"].get("DataScannedInBytes"),
            }
            summaries.append(summary)
            print(json.dumps(summary), flush=True)
    (args.output / "summary.json").write_text(json.dumps(summaries, indent=2))


if __name__ == "__main__":
    main()
