"""Manual created-at backfill to isolated S3 files; no deployment or checkpoint writes."""

import argparse
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
from ingestion import Storage, Shopify, collect_batch, parse_time, settings, stamp
from shopify_api import SafeTestError
from fulfillment_history import verify_envelopes


def local_credentials(path):
    from dotenv import dotenv_values
    # Explicit opt-in only. Do not import arbitrary env settings or interpolate secrets.
    values = dotenv_values(path, interpolate=False)
    client_id = values.get("SHOPIFY_CLIENT_ID")
    secret = values.get("SHOPIFY_CLIENT_SECRET") or values.get("SHOPIDY_SECRET")
    if not all(isinstance(value, str) and value.strip() for value in (client_id, secret)):
        raise SafeTestError("configuration", "LOCAL_SHOPIFY_CREDENTIALS_MISSING")
    return client_id, secret


def verify_batch(storage, manifest, seen_orders):
    orders, lines, raw_bytes = {}, {}, 0
    fulfillment_envelopes = []
    for obj in manifest["objects"] + manifest.get("fulfillmentObjects", []):
        response = storage.call("get_object", Key=obj["key"])
        with response["Body"] as stream:
            body = stream.read()
        if (len(body) != obj["bytes"] or hashlib.sha256(body).hexdigest() != obj["sha256"]
                or response.get("ServerSideEncryption") != "AES256"
                or response.get("ContentEncoding") != "gzip"):
            raise SafeTestError("verification", "OBJECT_INTEGRITY_MISMATCH")
        envelope = json.loads(gzip.decompress(body))
        if any(envelope[key] != manifest[key] for key in (
                "runId", "shop", "windowStart", "windowEnd", "dateBasis", "prefix")):
            raise SafeTestError("verification", "ENVELOPE_MISMATCH")
        raw_bytes += len(body)
        data = envelope["response"]["data"]
        if envelope["kind"] == "orders":
            for order in data["orders"]["nodes"]:
                identifier = order["id"]
                if identifier in seen_orders:
                    raise SafeTestError("verification", "DUPLICATE_ORDER")
                if not parse_time(manifest["windowStart"]) <= parse_time(order["createdAt"]) < parse_time(manifest["windowEnd"]):
                    raise SafeTestError("verification", "ORDER_OUTSIDE_CREATED_WINDOW")
                seen_orders.add(identifier)
                orders[identifier] = order["updatedAt"]
                lines[identifier] = {line["id"] for line in order["lineItems"]["nodes"]}
        elif envelope["kind"] == "line_items":
            order = data["order"]
            if orders.get(order["id"]) != order["updatedAt"]:
                raise SafeTestError("verification", "LINE_PARENT_MISMATCH")
            for line in order["lineItems"]["nodes"]:
                if line["id"] in lines[order["id"]]:
                    raise SafeTestError("verification", "DUPLICATE_LINE")
                lines[order["id"]].add(line["id"])
        elif envelope["kind"] == "fulfillment_history":
            fulfillment_envelopes.append(envelope)
        else:
            raise SafeTestError("verification", "UNKNOWN_OBJECT_KIND")
    if len(orders) != manifest["orderCount"] or sum(map(len, lines.values())) != manifest["lineItemCount"]:
        raise SafeTestError("verification", "COUNT_MISMATCH")
    verify_envelopes(manifest, fulfillment_envelopes, orders)
    return raw_bytes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Authorize Shopify extraction and S3 writes")
    parser.add_argument("--fulfillment-history", action="store_true")
    parser.add_argument("--profile", default="default")
    parser.add_argument("--credentials-env", type=Path,
                        help="Explicitly use an authorized local Shopify credentials file instead of Secrets Manager")
    args = parser.parse_args()
    if not args.apply:
        parser.error("--apply is required")
    import boto3
    from botocore.config import Config

    boto3.setup_default_session(profile_name=args.profile, region_name="us-west-1")
    options = Config(connect_timeout=5, read_timeout=30, retries={"total_max_attempts": 3})
    if boto3.client("sts", config=options).get_caller_identity()["Account"] != "377790490017":
        raise SafeTestError("configuration", "UNEXPECTED_AWS_ACCOUNT")
    function = boto3.client("lambda", config=options).get_function_configuration(FunctionName="gcp-shopify-fetch-orders")
    # Read deployed configuration only; never update Lambda or import local env secrets.
    for name, value in function.get("Environment", {}).get("Variables", {}).items():
        if name.startswith("SHOPIFY_") or name in {"LANDING_BUCKET", "LANDING_PREFIX", "CHECKPOINT_KEY", "COMPLETION_PREFIX"}:
            os.environ[name] = value
    config = settings()
    s3 = boto3.client("s3", config=options)
    if s3.get_bucket_location(Bucket=config["bucket"]).get("LocationConstraint") != "us-west-1":
        raise SafeTestError("configuration", "UNEXPECTED_BUCKET_REGION")
    regular = Storage(s3, config)
    checkpoint_before, etag_before = regular.checkpoint()
    now = datetime.now(timezone.utc).replace(microsecond=0)
    lower, upper = now - timedelta(days=60), now
    identifier = uuid4().hex
    prefix = config["prefix"] + "_backfills/" + identifier + "/"
    config = {**config, "prefix": prefix, "completionPrefix": prefix + "completed/",
              "initialStart": stamp(lower)}
    storage, api = Storage(s3, config), Shopify(config, None)
    api.authenticate(local_credentials(args.credentials_env) if args.credentials_env else None)
    print(json.dumps({"status": "started", "windowStart": stamp(lower), "windowEnd": stamp(upper),
                      "dateBasis": "createdAt", "prefix": prefix}), flush=True)
    batches, seen_orders = [], set()
    total_bytes, total_calls, total_cost, total_lines, total_files = 0, 0, 0, 0, 0
    cursor = lower
    while cursor < upper:
        end = min(cursor + timedelta(days=1), upper)
        api.calls, api.cost = 0, 0
        result, _, manifest = collect_batch(config, storage, api, cursor, end, now, uuid4().hex, created=True, fulfillment=args.fulfillment_history)
        # Verify the persisted manifest and every raw page, not just in-memory responses.
        key = config["completionPrefix"] + result["runId"] + ".json"
        persisted = storage.call("get_object", Key=key)
        with persisted["Body"] as stream:
            if json.load(stream) != manifest:
                raise SafeTestError("verification", "MANIFEST_MISMATCH")
        total_bytes += verify_batch(storage, manifest, seen_orders)
        total_calls += api.calls
        total_cost += api.cost
        total_lines += manifest["lineItemCount"]
        total_files += len(manifest["objects"]) + len(manifest.get("fulfillmentObjects", []))
        batches.append({"completionKey": key, "windowStart": stamp(cursor), "windowEnd": stamp(end),
                        "orderCount": manifest["orderCount"], "lineItemCount": manifest["lineItemCount"]})
        print(json.dumps({"status": "day_verified", "day": len(batches),
                          "orders": manifest["orderCount"], "totalOrders": len(seen_orders)}), flush=True)
        cursor = end
    checkpoint_after, etag_after = regular.checkpoint()
    unchanged = checkpoint_before == checkpoint_after and etag_before == etag_after
    result = {"schemaVersion": 1, "mode": "created_at_backfill", "status": "complete", "verified": True,
              "runId": identifier, "shop": config["shop"], "apiVersion": config["apiVersion"],
              "dateBasis": "createdAt", "windowStart": stamp(lower), "windowEnd": stamp(upper),
              "completedAt": stamp(datetime.now(timezone.utc)), "orderCount": len(seen_orders),
              "lineItemCount": total_lines, "rawFiles": total_files, "compressedBytes": total_bytes,
              "apiRequests": total_calls, "queryCost": total_cost, "batches": batches,
              "regularCheckpointUnchanged": unchanged, "checkpointWrittenByBackfill": False}
    key = prefix + "manifest.json"
    storage.put(key, result)
    saved = storage.call("get_object", Key=key)
    with saved["Body"] as stream:
        if json.load(stream) != result:
            raise SafeTestError("verification", "ROOT_MANIFEST_MISMATCH")
    print(json.dumps({**{key: value for key, value in result.items() if key != "batches"},
                      "manifestUri": f's3://{config["bucket"]}/{key}'}, indent=2), flush=True)


if __name__ == "__main__":
    try:
        main()
    except SafeTestError as error:
        raise SystemExit(f"Backfill stopped: stage={error.stage} code={error.code}") from None
    except Exception as error:
        # Never echo credential-bearing SDK/HTTP payloads.
        code = getattr(error, "response", {}).get("Error", {}).get("Code", type(error).__name__)
        import re
        raise SystemExit("Backfill stopped: " + re.sub(r"[^A-Za-z0-9_]", "", str(code))[:80]) from None
