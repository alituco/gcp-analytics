"""Build, inspect, and optionally update only the existing ezCater Lambda code.

Requires the AWS CLI. Deployment is a plan unless --apply is supplied. Keep
artifacts and rollback directories outside the checkout.
"""
import argparse
import ast
import base64
from datetime import datetime, timedelta
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import time
import urllib.request
import zipfile
from zoneinfo import ZoneInfo

ACCOUNT = "377790490017"
REGION = "us-west-1"
FUNCTION = "gcp-ezcater-raw-to-bronze"
SCHEDULE = "gcp-ezcater-raw-to-bronze-daily"
BUCKET = "gcp-lake-dev"
STATE_KEY = "operational/ezcater/bronze-ingestion/state.json"
PREVIOUS_FILES = (
    "caterer_map.py", "customer_data.py", "handler.py",
    "sql/006_merge_new_snapshots.sql", "sql/007_validate.sql",
)
FILES = PREVIOUS_FILES + (
    "incremental_sql.py", "receipt_dates.py",
    "shared-sql/003_create_webhook_events_view.sql", "shared-sql/004_create_sanitized_view.sql",
)
PROTECTED_CONFIG = (
    "Runtime", "Role", "Handler", "Timeout", "MemorySize", "Environment",
    "VpcConfig", "Layers", "Architectures", "EphemeralStorage", "TracingConfig",
    "DeadLetterConfig", "FileSystemConfigs", "LoggingConfig",
)


def digest(body):
    return base64.b64encode(hashlib.sha256(body).digest()).decode()


def write_new(path, body):
    """Never overwrite the evidence needed to roll back a previous deployment."""
    with Path(path).open("xb") as stream:
        Path(path).chmod(0o600)
        stream.write(body)


def build(source):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        for name in FILES:
            body = (Path(source) / name).read_bytes()
            if name.endswith(".py"):
                ast.parse(body, filename=name)
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, body)
    return output.getvalue()


def check_artifact(body):
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        if sorted(archive.namelist()) not in (sorted(FILES), sorted(PREVIOUS_FILES)):
            raise RuntimeError("Expected exactly the current or previous runtime files")
        for name in archive.namelist():
            if name.endswith(".py"):
                ast.parse(archive.read(name), filename=name)


class Aws:
    def __init__(self, profile=None):
        self.options = ["--region", REGION, "--no-cli-pager"]
        if profile:
            self.options += ["--profile", profile]

    def run(self, service, operation, *args):
        result = subprocess.run(
            ["aws", service, operation, *self.options, *args],
            capture_output=True, check=False,
        )
        if result.returncode:
            # Do not echo AWS responses, signed code URLs, or configuration.
            match = re.search(rb"\(([A-Za-z0-9_.-]+)\)", result.stderr)
            code = match.group(1).decode() if match else str(result.returncode)
            raise RuntimeError(f"AWS {service} {operation} failed: {code}")
        return result.stdout

    def json(self, service, operation, **params):
        return json.loads(self.run(
            service, operation, "--cli-input-json", json.dumps(params),
            "--output", "json",
        ))

    def state(self):
        return self.run("s3", "cp", f"s3://{BUCKET}/{STATE_KEY}", "-",
                        "--only-show-errors")


def check_schedule(schedule, timeout, now=None):
    expected = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}"
    if schedule["Target"]["Arn"] != expected:
        raise RuntimeError("Unexpected scheduler target")
    if schedule["State"] == "DISABLED":
        return
    if (schedule["State"] != "ENABLED"
            or schedule["ScheduleExpression"] != "cron(30 5 * * ? *)"
            or schedule.get("ScheduleExpressionTimezone") != "America/Phoenix"
            or schedule["FlexibleTimeWindow"]["Mode"] != "OFF"):
        raise RuntimeError("Unexpected scheduler configuration; inspect before deployment")
    local_now = (now or datetime.now(ZoneInfo("America/Phoenix"))).astimezone(
        ZoneInfo("America/Phoenix"))
    today_run = local_now.replace(hour=5, minute=30, second=0, microsecond=0)
    event_age = schedule["Target"].get("RetryPolicy", {}).get(
        "MaximumEventAgeInSeconds", 86400)
    # Allow scheduled delivery/retries and a complete invocation to finish.
    for run in (today_run - timedelta(days=1), today_run, today_run + timedelta(days=1)):
        if run - timedelta(minutes=5) <= local_now <= run + timedelta(seconds=event_age + timeout):
            raise RuntimeError("Deployment overlaps the scheduler delivery/retry window")


def inspect(aws, now=None):
    if aws.json("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise RuntimeError("Unexpected AWS account")
    function = aws.json("lambda", "get-function", FunctionName=FUNCTION)
    config = function["Configuration"]
    if config["FunctionArn"] != f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}":
        raise RuntimeError("Unexpected Lambda account or region")
    if config.get("State") != "Active" or config.get("LastUpdateStatus") != "Successful":
        raise RuntimeError("Lambda must be active with no update in progress")
    schedule = aws.json("scheduler", "get-schedule", Name=SCHEDULE, GroupName="default")
    check_schedule(schedule, config["Timeout"], now)
    body = aws.state()
    state = json.loads(body)
    states = [state, *state.get("brands", {}).values()]
    if state.get("pipeline_version") != 2 or not state.get("brands"):
        raise RuntimeError("Unexpected ingestion state format")
    if any(item.get("status") not in {"succeeded", "failed"} for item in states):
        raise RuntimeError("Ingestion state is not idle; finish or inspect the existing run")
    ids = sorted({job["id"] for item in states for job in item.get("queries", {}).values()
                  if job.get("id")})
    if ids:
        result = aws.json("athena", "batch-get-query-execution", QueryExecutionIds=ids)
        executions = result.get("QueryExecutions", [])
        if result.get("UnprocessedQueryExecutionIds") or len(executions) != len(ids):
            raise RuntimeError("Could not verify every stored Athena query")
        if any(q["Status"]["State"] not in {"SUCCEEDED", "FAILED", "CANCELLED"}
               for q in executions):
            raise RuntimeError("A stored Athena query is still queued or running")
    return {
        "function": function, "schedule": schedule, "state_sha256": digest(body),
        "stored_query_count": len(ids),
    }


def summary(snapshot, artifact):
    config = snapshot["function"]["Configuration"]
    schedule = snapshot["schedule"]
    return {
        "function": FUNCTION, "region": REGION, "account": ACCOUNT,
        "current_sha256": config["CodeSha256"], "revision_id": config["RevisionId"],
        "artifact_sha256": digest(artifact), "state_sha256": snapshot["state_sha256"],
        "stored_terminal_queries": snapshot["stored_query_count"],
        "schedule_state": schedule["State"],
        "schedule_expression": schedule["ScheduleExpression"],
    }


def deploy(aws, artifact_path, backup_dir, expected_sha, expected_revision, now=None):
    artifact = Path(artifact_path).read_bytes()
    check_artifact(artifact)
    before = inspect(aws, now)
    config = before["function"]["Configuration"]
    if config["CodeSha256"] != expected_sha or config["RevisionId"] != expected_revision:
        raise RuntimeError("Lambda SHA or revision changed; review a new deployment plan")
    if digest(artifact) == expected_sha:
        raise RuntimeError("Artifact already matches the deployed code")
    try:
        with urllib.request.urlopen(before["function"]["Code"]["Location"], timeout=30) as response:
            rollback = response.read()
    except Exception:
        raise RuntimeError("Could not download the existing rollback package") from None
    if digest(rollback) != expected_sha:
        raise RuntimeError("Rollback package hash does not match the deployed Lambda")
    backup = Path(backup_dir)
    backup.mkdir(mode=0o700, parents=True, exist_ok=False)
    write_new(backup / "original-lambda.zip", rollback)
    write_new(backup / "original-metadata.json", json.dumps(
        summary(before, artifact), indent=2, sort_keys=True).encode() + b"\n")
    # Recheck immediately before the only cloud mutation. The revision condition
    # also prevents replacing a function changed by another operator.
    after = inspect(aws, now)
    if (summary(after, artifact) != summary(before, artifact)
            or after["schedule"] != before["schedule"]):
        raise RuntimeError("Lambda, state, or schedule changed during preparation")
    # Deploy the exact bytes inspected above, even if the source artifact changes.
    fixed_artifact = backup / "replacement-lambda.zip"
    write_new(fixed_artifact, artifact)
    result = json.loads(aws.run(
        "lambda", "update-function-code", "--function-name", FUNCTION,
        "--revision-id", expected_revision, "--zip-file", f"fileb://{fixed_artifact}",
        "--output", "json",
    ))
    if result["CodeSha256"] != digest(artifact):
        raise RuntimeError("AWS returned an unexpected deployed code hash")
    deadline = time.monotonic() + 90
    while True:
        current = aws.json("lambda", "get-function-configuration", FunctionName=FUNCTION)
        if current.get("LastUpdateStatus") == "Successful":
            break
        if current.get("LastUpdateStatus") == "Failed" or time.monotonic() >= deadline:
            raise RuntimeError("Lambda update did not finish successfully; rollback package retained")
        time.sleep(2)
    if current["CodeSha256"] != digest(artifact) or any(
            current.get(key) != config.get(key) for key in PROTECTED_CONFIG):
        raise RuntimeError("Post-deployment hash/configuration verification failed")
    return {"updated": True, "sha256": current["CodeSha256"],
            "revision_id": current["RevisionId"], "rollback_zip": str(backup / "original-lambda.zip")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    pack = commands.add_parser("build")
    pack.add_argument("--output", required=True)
    push = commands.add_parser("deploy")
    push.add_argument("--profile")
    push.add_argument("--artifact", required=True)
    push.add_argument("--apply", action="store_true")
    push.add_argument("--expected-sha256")
    push.add_argument("--expected-revision")
    push.add_argument("--backup-dir")
    args = parser.parse_args()
    if args.command == "build":
        body = build(Path(__file__).parent)
        write_new(args.output, body)
        result = {"artifact": args.output, "sha256": digest(body), "files": list(FILES)}
    else:
        body = Path(args.artifact).read_bytes()
        check_artifact(body)
        aws = Aws(args.profile)
        if args.apply:
            if not all((args.expected_sha256, args.expected_revision, args.backup_dir)):
                parser.error("--apply requires --expected-sha256, --expected-revision and --backup-dir")
            result = deploy(aws, args.artifact, args.backup_dir,
                            args.expected_sha256, args.expected_revision)
        else:
            result = {"updated": False, **summary(inspect(aws), body)}
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
