"""Manual ezCater Raw -> Bronze runner."""
import hashlib
import json
import os
from pathlib import Path
import time
import uuid
from datetime import datetime, timedelta, timezone

import boto3

ACCOUNT = "377790490017"
REGION = "us-west-1"
BUCKET = "gcp-lake-dev"
STATE_KEY = "operational/ezcater/bronze-ingestion/state.json"
WORKGROUP = "ETL_Workgroup"
SOURCE = "gcp_raw.rusty_ezcater_order_details_sanitized_v1"
TARGET = "gcp_bronze.ezcater_order_snapshots_v1"
SQL_DIR = Path(__file__).parent / "sql"


def statements(cutoff):
    # Never interpolate caller-controlled SQL. Cutoff must be our stored UTC format.
    datetime.strptime(cutoff, "%Y-%m-%d %H:%M:%S.%f")
    predicate = f"captured_at_utc <= TIMESTAMP '{cutoff}'"
    validation = (SQL_DIR / "007_validate.sql").read_text()
    validation = validation.replace(
        f"SELECT *\n  FROM {SOURCE}",
        f"SELECT *\n  FROM {SOURCE} WHERE {predicate} OR captured_at_utc IS NULL",
    )
    # Bound physical details to the same capture cutoff. Malformed dates remain
    # visible so they fail validation rather than silently disappearing.
    captured = "TRY(from_iso8601_timestamp(json_extract_scalar(TRY(json_parse(raw_line)), '$.captured_at_utc')))"
    validation = validation.replace(
        "FROM gcp_raw.rusty_ezcater_order_details_raw_v1\n",
        "FROM gcp_raw.rusty_ezcater_order_details_raw_v1\n"
        f"  WHERE {captured} <= from_iso8601_timestamp('{cutoff.replace(' ', 'T')}Z') OR {captured} IS NULL\n",
    )
    validation = validation.replace(
        f"SELECT *\n  FROM {TARGET}",
        f"SELECT *\n  FROM {TARGET} WHERE {predicate} OR captured_at_utc IS NULL",
    )
    # These must be checked on source BEFORE insertion, and again after it.
    validation = validation.replace(
        "SELECT\n  (SELECT count(*) FROM webhook_physical)",
        "SELECT\n"
        "  (SELECT count(*) FROM raw_source WHERE lower(trim(coalesce(store_name, ''))) <> 'rusty taco') AS unknown_brand_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE captured_at_utc IS NULL) AS invalid_capture_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE coalesce(trim(notification_id), '') = '' OR coalesce(trim(order_id), '') = '' OR coalesce(trim(request_order_id), '') = '') AS empty_id_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE source_webhook_s3_key IS NULL) AS missing_webhook_paths,\n"
        "  (SELECT count(*) FROM webhook_physical)",
    )
    preflight = validation.replace(
        f"SELECT *\n  FROM {TARGET} WHERE {predicate} OR captured_at_utc IS NULL",
        "SELECT *, CAST(NULL AS timestamp) AS ingested_at_utc FROM raw_source",
    )
    merge = (SQL_DIR / "006_merge_new_snapshots.sql").read_text().replace(
        f"FROM {SOURCE} AS source",
        f"FROM {SOURCE} AS source WHERE {predicate}\n"
        "      AND lower(trim(store_name)) = 'rusty taco'",
    )
    pending = (
        f"SELECT count(*) AS pending_rows FROM {SOURCE} s "
        f"WHERE {predicate} AND NOT EXISTS (SELECT 1 FROM {TARGET} b "
        "WHERE b.brand_key = s.brand_key AND b.notification_id = s.notification_id)"
    )
    return {"preflight": preflight, "pending": pending, "merge": merge, "validate": validation}


def validate_counts(row):
    informational = {
        "physical_webhook_rows", "webhook_event_rows", "physical_raw_rows",
        "raw_rows", "raw_distinct_notification_ids", "bronze_rows",
        "bronze_distinct_notification_ids", "distinct_orders", "currencies",
        "latest_capture_at_utc", "latest_ingested_at_utc",
    }
    errors = {k: v for k, v in row.items() if k not in informational and int(v or 0) != 0}
    for left, right in [
        ("physical_raw_rows", "raw_rows"),
        ("raw_rows", "raw_distinct_notification_ids"),
        ("bronze_rows", "bronze_distinct_notification_ids"),
        ("physical_webhook_rows", "webhook_event_rows"),
    ]:
        if row[left] != row[right]:
            errors[f"{left}_vs_{right}"] = [row[left], row[right]]
    if errors:
        raise ValueError("Validation failed: " + json.dumps(errors, sort_keys=True))


class Runner:
    def __init__(self, context, s3=None, athena=None):
        self.context = context
        self.s3 = s3 or boto3.client("s3", region_name=REGION)
        self.athena = athena or boto3.client("athena", region_name=REGION)
        self.state = None

    def save(self):
        self.s3.put_object(Bucket=BUCKET, Key=STATE_KEY,
                           Body=json.dumps(self.state).encode(), ContentType="application/json")

    def query(self, stage, sql):
        job = self.state["queries"].get(stage)
        if job is None:
            job = {"token": hashlib.sha256((self.state["run_id"] + stage + sql).encode()).hexdigest(), "sql": sql}
            self.state["queries"][stage] = job
            # Save the token AND exact SQL before submission to recover a crash
            # between StartQueryExecution and saving its ID, even after a deploy.
            self.save()
        if "id" not in job:
            response = self.athena.start_query_execution(
                QueryString=job["sql"], ClientRequestToken=job["token"],
                QueryExecutionContext={"Database": "gcp_raw", "Catalog": "AwsDataCatalog"},
                WorkGroup=WORKGROUP,
            )
            job["id"] = response["QueryExecutionId"]
            self.save()
        while True:
            execution = self.athena.get_query_execution(QueryExecutionId=job["id"])["QueryExecution"]
            status = execution["Status"]["State"]
            if status in ("FAILED", "CANCELLED"):
                self.state["status"] = "failed"
                self.save()
                raise RuntimeError(f"Athena {stage} {job['id']}: {execution['Status']}")
            if status == "SUCCEEDED":
                break
            if self.context.get_remaining_time_in_millis() < 30000:
                # Persisted job remains active: next invocation resumes it.
                raise TimeoutError(f"Query {job['id']} still active; invoke again to resume")
            time.sleep(2)
        response = self.athena.get_query_results(QueryExecutionId=job["id"], MaxResults=10)
        job["bytes_scanned"] = execution.get("Statistics", {}).get("DataScannedInBytes", 0)
        self.save()
        if stage == "merge":
            return {"inserted_rows": response.get("UpdateCount", 0)}
        rows = response["ResultSet"]["Rows"]
        names = [c["Name"] for c in response["ResultSet"]["ResultSetMetadata"]["ColumnInfo"]]
        return dict(zip(names, [c.get("VarCharValue") for c in rows[1]["Data"]]))

    def run(self, event):
        mode = event.get("mode", "ingest")
        if mode not in ("ingest", "dry_run") or set(event) - {"mode"}:
            raise ValueError('Accepted input: {"mode":"ingest"} or {"mode":"dry_run"}')
        existing = self.s3.list_objects_v2(Bucket=BUCKET, Prefix=STATE_KEY, MaxKeys=1)
        if any(obj["Key"] == STATE_KEY for obj in existing.get("Contents", [])):
            self.state = json.loads(self.s3.get_object(Bucket=BUCKET, Key=STATE_KEY)["Body"].read())
        else:
            self.state = None
        if self.state and self.state["status"] == "running":
            if mode != self.state["mode"]:
                raise ValueError("An unfinished run exists; resume with its original mode")
        else:
            self.state = {
                "run_id": str(uuid.uuid4()), "status": "running", "mode": mode,
                "cutoff": (datetime.now(timezone.utc) - timedelta(minutes=2)).strftime("%Y-%m-%d %H:%M:%S.%f"),
                "queries": {},
            }
            self.save()
        sql = statements(self.state["cutoff"])
        preflight = self.query("preflight", sql["preflight"])
        try:
            validate_counts(preflight)
        except ValueError:
            self.state["status"] = "failed"
            self.save()
            raise
        pending = int(self.query("pending", sql["pending"])["pending_rows"])
        inserted = 0
        if mode == "ingest":
            # On resume, pending retains its original result for this run.
            if pending:
                inserted = self.query("merge", sql["merge"])["inserted_rows"]
            verification = self.query("validate", sql["validate"])
            try:
                validate_counts(verification)
            except ValueError:
                self.state["status"] = "failed"
                self.save()
                raise
        else:
            verification = preflight
        result = {"run_id": self.state["run_id"], "mode": mode, "cutoff_utc": self.state["cutoff"],
                  "pending_rows": pending, "inserted_rows": inserted, "validation": verification,
                  "query_ids": {k: v["id"] for k, v in self.state["queries"].items()},
                  "bytes_scanned": sum(v.get("bytes_scanned", 0) for v in self.state["queries"].values())}
        self.state.update(status="succeeded", result=result, completed_at_utc=datetime.now(timezone.utc).isoformat())
        self.save()
        print(json.dumps(result))
        return result


def lambda_handler(event, context):
    arn = context.invoked_function_arn.split(":")
    if arn[3] != REGION or arn[4] != ACCOUNT or os.environ.get("AWS_REGION") != REGION:
        raise ValueError("Unexpected deployment account or region")
    return Runner(context).run(event or {})
