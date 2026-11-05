"""Bounded catalogue maintenance inside the existing Rusty serving Lambda."""
import datetime as dt
import json
import os
import time
from zoneinfo import ZoneInfo

import boto3
from catalog_sync import sync_catalog

BRANDS = ("rusty_taco", "dunn_brothers")
MIN_DATES = {"rusty_taco": "2025-10-31", "dunn_brothers": "2026-01-19"}


def stream_athena_rows(sql, label, remaining_ms):
    """Page results instead of retaining a year's observations in Lambda memory."""
    from botocore.config import Config
    client = boto3.client("athena", region_name=os.getenv("AWS_REGION", "us-west-1"),
                          config=Config(connect_timeout=5, read_timeout=10, retries={"total_max_attempts": 1}))
    args = {"QueryString": sql, "QueryExecutionContext": {"Database": os.getenv("ATHENA_DATABASE", "gcp_bronze")},
            "WorkGroup": os.getenv("ATHENA_WORKGROUP", "ETL_Workgroup")}
    if os.getenv("ATHENA_USE_MANAGED_RESULTS", "true").lower() != "true":
        output = os.getenv("ATHENA_OUTPUT_LOCATION")
        if not output:
            raise ValueError("Existing Athena result location is missing")
        args["ResultConfiguration"] = {"OutputLocation": output}
    qid = None
    complete = False
    try:
        qid = client.start_query_execution(**args)["QueryExecutionId"]
        delay = 0.3
        while True:
            if remaining_ms() < 45000:
                raise TimeoutError("Catalogue query stopped before the Lambda deadline")
            query = client.get_query_execution(QueryExecutionId=qid)["QueryExecution"]
            state = query["Status"]["State"]
            if state == "SUCCEEDED":
                complete = True
                break
            if state in ("FAILED", "CANCELLED"):
                raise RuntimeError(f"Catalogue query {label} {state}: {query['Status'].get('StateChangeReason', '')}")
            time.sleep(delay)
            delay = min(2.0, delay * 1.5)
        print(json.dumps({"event": "item_catalog_query", "label": label, "queryId": qid,
                          "bytesScanned": query.get("Statistics", {}).get("DataScannedInBytes", 0)}))
        token = None
        first = True
        while True:
            if remaining_ms() < 45000:
                raise TimeoutError("Catalogue pagination stopped before the Lambda deadline")
            request = {"QueryExecutionId": qid, "MaxResults": 1000}
            if token:
                request["NextToken"] = token
            result = client.get_query_results(**request)
            names = [x["Name"] for x in result["ResultSet"]["ResultSetMetadata"]["ColumnInfo"]]
            rows = result["ResultSet"].get("Rows", [])
            if first:
                rows = rows[1:]
                first = False
            for row in rows:
                values = row.get("Data", [])
                yield {name: values[i].get("VarCharValue") if i < len(values) else None for i, name in enumerate(names)}
            token = result.get("NextToken")
            if not token:
                break
    finally:
        try:
            if qid and not complete:
                client.stop_query_execution(QueryExecutionId=qid)
        finally:
            client.close()


def _date(value):
    if not isinstance(value, str):
        raise ValueError("Catalogue dates must be YYYY-MM-DD strings")
    result = dt.date.fromisoformat(value)
    if result.isoformat() != value:
        raise ValueError("Catalogue dates must be YYYY-MM-DD strings")
    return result


def run_catalogs(event, context, connect, database_url):
    for flag in ("catalogOnly", "catalogResumeOnly"):
        if not isinstance(event.get(flag, False), bool):
            raise ValueError(f"{flag} must be a boolean")
    only = event.get("catalogOnly", False)
    requested = event.get("catalogBrand")
    if requested is not None and (not only or requested not in BRANDS):
        raise ValueError("catalogBrand is supported only for catalogue-only runs")
    resume = event.get("catalogResumeOnly", False)
    if resume and not only:
        raise ValueError("catalogResumeOnly requires catalogOnly")
    brands = [requested] if requested else list(BRANDS)
    today = dt.datetime.now(ZoneInfo("America/Chicago")).date()
    end = today - dt.timedelta(days=1)
    start = end - dt.timedelta(days=34)
    if only and (event.get("catalogStartDate") or event.get("catalogEndDate")):
        start = _date(event.get("catalogStartDate"))
        end = _date(event.get("catalogEndDate"))
    if start > end or end >= today or (end - start).days >= 366:
        raise ValueError("Choose a completed catalogue window of at most 366 days")
    chunk_days = int(event.get("catalogChunkDays", 35)) if only else 35
    if chunk_days < 1 or chunk_days > 35:
        raise ValueError("catalogChunkDays must be between 1 and 35")
    remaining = context.get_remaining_time_in_millis
    results = {}
    # Each brand records pending work before it begins extraction. Failures for
    # one brand must not prevent the other brand from recording/processing work.
    for brand in brands:
        brand_start = max(start, _date(MIN_DATES[brand]))
        if brand_start > end:
            raise ValueError(f"Catalogue history for {brand} begins {MIN_DATES[brand]}")
        try:
            results[brand] = sync_catalog(
                lambda: connect(database_url),
                lambda sql, label: stream_athena_rows(sql, label, remaining),
                brand, brand_start.isoformat(), end.isoformat(),
                dt.datetime.now(dt.timezone.utc).date().isoformat(),
                remaining_ms_callable=remaining, max_window_days=chunk_days, batch_size=2000,
                register_request=not resume,
            )
        except Exception as error:
            print(json.dumps({"event": "item_catalog_brand_failed", "brand": brand, "errorType": type(error).__name__}))
            results[brand] = {"ok": False, "errorType": type(error).__name__}
    return {"ok": all(value.get("ok", False) for value in results.values()), "brands": results}
