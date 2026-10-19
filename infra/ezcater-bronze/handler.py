"""Manual ezCater Raw -> Bronze runner."""
import hashlib
import json
import os
from pathlib import Path
import time
import uuid
from datetime import datetime, timedelta, timezone

import boto3
from customer_data import merge_sql, validation_sql
from caterer_map import CATERER_BRANDS

ACCOUNT = "377790490017"
REGION = "us-west-1"
BUCKET = "gcp-lake-dev"
STATE_KEY = "operational/ezcater/bronze-ingestion/state.json"
WORKGROUP = "ETL_Workgroup"
SOURCE = "gcp_raw.ezcater_order_details_sanitized_v1"
RAW = "gcp_raw.ezcater_order_details_raw_v1"
BRANDS = ("rusty_taco", "dunn_brothers", "mooyah")
TARGET = "gcp_bronze.ezcater_order_snapshots_v1"
SQL_DIR = Path(__file__).parent / "sql"


def statements(cutoff, brand="rusty_taco"):
    datetime.strptime(cutoff, "%Y-%m-%d %H:%M:%S.%f")
    if brand not in BRANDS:
        raise ValueError("Unexpected brand")
    predicate = f"brand_key = '{brand}' AND (captured_at_utc <= TIMESTAMP '{cutoff}' OR captured_at_utc IS NULL)"
    validation = (SQL_DIR / "007_validate.sql").read_text().replace("gcp_raw.rusty_ezcater_", "gcp_raw.ezcater_")
    for table in (SOURCE, TARGET):
        validation = validation.replace(f"SELECT *\n  FROM {table}", f"SELECT *\n  FROM {table} WHERE {predicate}")
    for table in ("gcp_raw.ezcater_webhook_raw_v1", "gcp_raw.ezcater_webhook_events_v1"):
        validation = validation.replace(f"FROM {table}\n", f"FROM {table} WHERE brand_key = '{brand}'\n")
    captured = "TRY(from_iso8601_timestamp(json_extract_scalar(TRY(json_parse(raw_line)), '$.captured_at_utc')))"
    validation = validation.replace(f"FROM {RAW}\n",
        f"FROM {RAW} WHERE brand_key = '{brand}' AND ({captured} <= from_iso8601_timestamp('{cutoff.replace(' ', 'T')}Z') OR {captured} IS NULL)\n")
    ids = ", ".join("'" + uuid + "'" for uuid, mapped in CATERER_BRANDS.items() if mapped == brand)
    validation = validation.replace("SELECT\n  (SELECT count(*) FROM webhook_physical)",
        "SELECT\n"
        f"  (SELECT count(*) FROM raw_source WHERE coalesce(caterer_id, '') NOT IN ({ids})) AS unknown_brand_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE captured_at_utc IS NULL) AS invalid_capture_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE coalesce(trim(notification_id), '') = '' OR coalesce(trim(order_id), '') = '' OR coalesce(trim(request_order_id), '') = '') AS empty_id_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE source_webhook_s3_key IS NULL) AS missing_webhook_paths,\n"
        "  (SELECT count(*) FROM webhook_physical)")
    preflight = validation.replace(f"SELECT *\n  FROM {TARGET} WHERE {predicate}",
        "SELECT *, CAST(NULL AS timestamp) AS ingested_at_utc FROM raw_source")
    template = (SQL_DIR / "006_merge_new_snapshots.sql").read_text().replace("gcp_raw.rusty_ezcater_", "gcp_raw.ezcater_")
    merge = merge_sql(template, SOURCE, RAW).replace(") AS source\n  )",
        f") AS source WHERE brand_key = '{brand}' AND captured_at_utc <= TIMESTAMP '{cutoff}'\n"
        f"      AND caterer_id IN ({ids})\n  )")
    pending = (f"SELECT count(*) AS pending_rows FROM {SOURCE} s WHERE {predicate} "
        f"AND NOT EXISTS (SELECT 1 FROM {TARGET} b WHERE b.brand_key = s.brand_key AND b.notification_id = s.notification_id)")
    customer_validation = validation_sql(TARGET, RAW, cutoff) + f" AND b.brand_key = '{brand}'"
    return {"preflight": preflight, "pending": pending, "merge": merge, "validate": validation,
            "customer_validate": customer_validation}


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
        self.root_state = None
        self.brand = None

    def save(self):
        if self.root_state is not None:
            self.root_state["brands"][self.brand] = self.state
        self.s3.put_object(Bucket=BUCKET, Key=STATE_KEY,
                           Body=json.dumps(self.root_state if self.root_state is not None else self.state).encode(), ContentType="application/json")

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
        saved = None
        if any(obj["Key"] == STATE_KEY for obj in existing.get("Contents", [])):
            saved = json.loads(self.s3.get_object(Bucket=BUCKET, Key=STATE_KEY)["Body"].read())
        if saved and saved.get("pipeline_version") != 2 and saved.get("status") == "running":
            raise ValueError("Finish the legacy ingestion run before upgrading")
        self.root_state = saved if saved and saved.get("pipeline_version") == 2 else {"pipeline_version": 2, "brands": {}}
        self.root_state["status"] = "running"
        results, failures = {}, {}
        for brand in BRANDS:
            self.brand = brand
            self.state = self.root_state["brands"].get(brand)
            try:
                results[brand] = self.run_one(mode, brand)
            except Exception as error:
                failures[brand] = type(error).__name__
                print(json.dumps({"brand": brand, "error_type": type(error).__name__}))
        self.root_state["status"] = "failed" if failures else "succeeded"
        self.root_state["last_results"] = results
        self.root_state["last_failures"] = failures
        self.save()
        if failures:
            raise RuntimeError("Brand ingestion failed; healthy brands completed: " + json.dumps(failures))
        return {"status": "succeeded", "brands": results,
                "inserted_rows": sum(result["inserted_rows"] for result in results.values())}

    def run_one(self, mode, brand):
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
        sql = statements(self.state["cutoff"], brand)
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
                customer_verification = self.query("customer_validate", sql["customer_validate"])
                if any(int(value or 0) != 0 for value in customer_verification.values()):
                    raise ValueError("Customer validation failed: " + json.dumps(customer_verification))
                verification.update(customer_verification)
            except ValueError:
                self.state["status"] = "failed"
                self.save()
                raise
        else:
            verification = preflight
        result = {"brand_key": brand, "run_id": self.state["run_id"], "mode": mode, "cutoff_utc": self.state["cutoff"],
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
