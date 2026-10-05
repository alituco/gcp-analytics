"""Explicitly authorized, bounded Athena creation/insertion test. No Lambda deployment."""

import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import re
import time
from uuid import uuid4

from schema import DATABASE, ORDERS, ITEMS, BATCHES, SCHEMAS, LOCATIONS, ORDER_MONEY, ITEM_MONEY
from schema import create_sql, merge_sql, quoted

ACCOUNT = "377790490017"
REGION = "us-west-1"
BUCKET = "gcp-lake-dev"
RAW = "raw/landing/shopify/dbac/"
SHOP = "dunn-brothers-coffee.myshopify.com"
TRANSFORM = "shopify-api-bronze-v1"


from transform import timestamp, identifier, money, convert, normalized


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--manifest-key", required=True)
    args = parser.parse_args()
    if not args.apply:
        parser.error("--apply is required for table creation and paid Athena queries")
    if not re.fullmatch(re.escape(RAW) + r"_control/completed/[a-f0-9]{32}\.json", args.manifest_key):
        parser.error("Expected an incremental Shopify completion manifest")
    import boto3
    from botocore.config import Config
    session = boto3.Session(profile_name="default", region_name=REGION)
    opts = Config(connect_timeout=5, read_timeout=30, retries={"total_max_attempts": 3})
    client = lambda name: session.client(name, config=opts)
    if client("sts").get_caller_identity()["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    s3, glue, athena = client("s3"), client("glue"), client("athena")
    if s3.get_bucket_location(Bucket=BUCKET).get("LocationConstraint") != REGION:
        raise ValueError("Unexpected bucket region")
    if athena.get_work_group(WorkGroup="ETL_Workgroup")["WorkGroup"]["Configuration"]["EngineVersion"]["EffectiveEngineVersion"] != "Athena engine version 3":
        raise ValueError("Athena engine 3 required")
    def download(key):
        response = s3.get_object(Bucket=BUCKET, Key=key)
        with response["Body"] as stream:
            raw = stream.read(10_000_001)
        if len(raw) > 10_000_000:
            raise ValueError("Bounded source object size exceeded")
        return raw
    raw = download(args.manifest_key)
    manifest = json.loads(raw)
    from fulfillments import has_history
    from financial_snapshots import has_history as has_financials
    if has_history(manifest) or has_financials(manifest):
        raise ValueError('Use worker.process_batch for enriched manifests; legacy bootstrap cannot publish histories')
    if (manifest["shop"] != SHOP or manifest["status"] != "complete" or manifest["prefix"] != RAW
            or not 0 < manifest["orderCount"] <= 50 or not 0 < manifest["lineItemCount"] <= 100
            or len(manifest["objects"]) > 12):
        raise ValueError("Source outside bounded test scope")
    envelopes = []
    for obj in manifest["objects"]:
        if not re.fullmatch(re.escape(RAW) + r"received_date=\d{4}-\d{2}-\d{2}/" + manifest["runId"] + r"-page-\d+\.json\.gz", obj["key"]):
            raise ValueError("Unexpected source key")
        body = download(obj["key"])
        if len(body) != obj["bytes"] or hashlib.sha256(body).hexdigest() != obj["sha256"]:
            raise ValueError("Source integrity mismatch")
        envelopes.append((obj["key"], json.loads(gzip.decompress(body))))
    now = timestamp(datetime.now(timezone.utc).replace(microsecond=0).isoformat())
    orders, items = convert(manifest, args.manifest_key, envelopes, now)
    print(json.dumps({"sourceVerified": True, "orders": len(orders), "items": len(items)}), flush=True)
    query_log = []
    def query(label, sql, results=False):
        qid = athena.start_query_execution(QueryString=sql, ClientRequestToken=uuid4().hex,
            QueryExecutionContext={"Database": DATABASE, "Catalog": "AwsDataCatalog"},
            WorkGroup="ETL_Workgroup", ResultReuseConfiguration={"ResultReuseByAgeConfiguration": {"Enabled": False}})["QueryExecutionId"]
        print(json.dumps({"stage": label, "queryId": qid}), flush=True)
        deadline = time.monotonic() + 180
        while True:
            execution = athena.get_query_execution(QueryExecutionId=qid)["QueryExecution"]
            state = execution["Status"]["State"]
            if state in {"SUCCEEDED", "FAILED", "CANCELLED"}:
                break
            if time.monotonic() > deadline or execution.get("Statistics", {}).get("DataScannedInBytes", 0) > 100_000_000:
                athena.stop_query_execution(QueryExecutionId=qid)
                raise ValueError(f"Stopped bounded test query {qid}")
            time.sleep(1)
        query_log.append({"stage": label, "id": qid, "state": state,
                          "scannedBytes": execution.get("Statistics", {}).get("DataScannedInBytes", 0)})
        if state != "SUCCEEDED":
            raise RuntimeError(f"{label}: {execution['Status'].get('StateChangeReason', state)}")
        if results:
            output = athena.get_query_results(QueryExecutionId=qid, MaxResults=1000)
            if output.get("NextToken"):
                raise ValueError("Unexpected result size")
            return [[v.get("VarCharValue") for v in row["Data"]] for row in output["ResultSet"]["Rows"][1:]]
    for table in SCHEMAS:
        try:
            existing = glue.get_table(DatabaseName=DATABASE, Name=table)["Table"]
        except glue.exceptions.EntityNotFoundException:
            query("create_" + table, create_sql(table))
            existing = glue.get_table(DatabaseName=DATABASE, Name=table)["Table"]
        if (existing.get("Parameters", {}).get("table_type") != "ICEBERG"
                or existing["StorageDescriptor"]["Location"].rstrip("/") != LOCATIONS[table].rstrip("/")
                or [(col["Name"], col["Type"]) for col in existing["StorageDescriptor"]["Columns"]] != SCHEMAS[table]):
            raise ValueError("Refuse to write incompatible existing table: " + table)
    def verify(table, rows, label):
        columns = ", ".join(name for name, _ in SCHEMAS[table])
        actual = query(label, f"SELECT {columns} FROM {DATABASE}.{table} WHERE shop_domain={quoted(SHOP)} AND source_batch_id={quoted(manifest['runId'])}", True)
        expected = [[normalized(row[name], kind) for name, kind in SCHEMAS[table]] for row in rows]
        actual = [[normalized(val, kind) for val, (_, kind) in zip(row, SCHEMAS[table])] for row in actual]
        # Existing ingestion/publication timestamps may differ on a later manual rerun.
        ignored = {i for i, (name, _) in enumerate(SCHEMAS[table]) if name in {"ingested_at", "published_at"}}
        signature = lambda row: json.dumps([val for i, val in enumerate(row) if i not in ignored])
        if sorted(map(signature, expected)) != sorted(map(signature, actual)):
            raise ValueError(f"Full field/count reconciliation failed for {table}")
    for table, rows in ((ORDERS, orders), (ITEMS, items)):
        query("insert_" + table, merge_sql(table, rows))
        verify(table, rows, "verify_initial_" + table)
    def snapshot(table):
        entry = glue.get_table(DatabaseName=DATABASE, Name=table)["Table"]
        location = entry["Parameters"]["metadata_location"]
        if not location.startswith(LOCATIONS[table]):
            raise ValueError("Unexpected Iceberg metadata location")
        metadata = json.loads(download(location.removeprefix(f"s3://{BUCKET}/")))
        if metadata["format-version"] != 2:
            raise ValueError("Expected Iceberg v2")
        return metadata["current-snapshot-id"]
    batch = dict(brand_id="dunn_brothers", shop_domain=SHOP, source_system="shopify_api",
        source_batch_id=manifest["runId"], source_manifest_key=args.manifest_key,
        source_manifest_hash=hashlib.sha256(raw).hexdigest(), source_mode="incremental",
        source_window_start=timestamp(manifest["windowStart"]), source_window_end=timestamp(manifest["windowEnd"]),
        source_date_basis="updatedAt", order_count=len(orders), line_item_count=len(items),
        orders_iceberg_snapshot_id=snapshot(ORDERS), items_iceberg_snapshot_id=snapshot(ITEMS),
        published_at=now, transform_version=TRANSFORM)
    query("publish_batch", merge_sql(BATCHES, [batch]))
    # Deliberately replay identical requests: key-guarded INSERT via MERGE must be a no-op.
    for table, rows in ((ORDERS, orders), (ITEMS, items), (BATCHES, [batch])):
        query("replay_" + table, merge_sql(table, rows))
        verify(table, rows, "verify_replay_" + table)
    print(json.dumps({"verified": True, "orders": len(orders), "items": len(items), "publishedBatches": 1,
        "sourceBatchId": manifest["runId"], "duplicateReplayVerified": True,
        "totalScannedBytes": sum(q["scannedBytes"] for q in query_log), "queries": query_log}, indent=2), flush=True)


if __name__ == "__main__":
    main()
