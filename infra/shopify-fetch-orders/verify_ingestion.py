"""Read-only verification of one completed S3 batch, hashes, counts, and progress."""

import argparse
from decimal import Decimal
import sys
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile


sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
from fulfillment_history import verify_envelopes

PREFIX = "raw/landing/shopify/dbac/"
BUCKET = "gcp-lake-dev"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--completion-key", required=True)
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()
    if not re.fullmatch(re.escape(PREFIX) + r"_control/completed/[0-9a-f]{32}\.json", args.completion_key):
        raise SystemExit("Expected one DBAC completion key")
    base = ["aws", "--profile", args.profile, "--region", "us-west-1"]
    identity = json.loads(subprocess.check_output(base + ["sts", "get-caller-identity", "--output", "json"]))
    if identity["Account"] != "377790490017":
        raise SystemExit("Unexpected AWS account")

    with tempfile.TemporaryDirectory(prefix="shopify-verify-") as temporary:
        target = Path(temporary) / "object"

        def download(key):
            metadata = json.loads(subprocess.check_output(base + [
                "s3api", "get-object", "--bucket", BUCKET, "--key", key,
                str(target), "--output", "json"]))
            return target.read_bytes(), metadata

        raw, _ = download(args.completion_key)
        manifest = json.loads(raw)
        if manifest["status"] != "complete" or manifest["prefix"] != PREFIX:
            raise SystemExit("Invalid completion record")
        orders, lines, raw_bytes, headers = {}, {}, 0, 0
        continuations = []
        fulfillment_envelopes = []
        for object in manifest["objects"] + manifest.get("fulfillmentObjects", []):
            key = object["key"]
            expected = re.escape(PREFIX) + r"received_date=\d{4}-\d{2}-\d{2}/" + re.escape(manifest["runId"]) + r"(?:-fulfillment)?-page-\d+\.json\.gz"
            if not re.fullmatch(expected, key):
                raise SystemExit("Unexpected raw key")
            body, metadata = download(key)
            if (hashlib.sha256(body).hexdigest() != object["sha256"]
                    or len(body) != object["bytes"]
                    or metadata.get("ContentEncoding") != "gzip"
                    or metadata.get("ServerSideEncryption") != "AES256"):
                raise SystemExit("Raw object integrity or metadata mismatch")
            envelope = json.loads(gzip.decompress(body))
            if any(envelope[field] != manifest[field] for field in (
                    "runId", "shop", "apiVersion", "windowStart", "windowEnd", "contractVersion")):
                raise SystemExit("Raw object belongs to another batch")
            raw_bytes += len(body)
            data = envelope["response"]["data"]
            if envelope["kind"] == "orders":
                headers += 1
                for order in data["orders"]["nodes"]:
                    if order["id"] in orders:
                        raise SystemExit("Duplicate order")
                    orders[order["id"]] = order
                    lines[order["id"]] = {line["id"] for line in order["lineItems"]["nodes"]}
            elif envelope["kind"] == "line_items":
                continuations.append(data["order"])
            elif envelope["kind"] == "fulfillment_history":
                fulfillment_envelopes.append(envelope)
            else:
                raise SystemExit("Unexpected raw response type")
        for order in continuations:
            if order["id"] not in orders or order["updatedAt"] != orders[order["id"]]["updatedAt"]:
                raise SystemExit("Line item parent mismatch")
            for line in order["lineItems"]["nodes"]:
                if line["id"] in lines[order["id"]]:
                    raise SystemExit("Duplicate line item")
                lines[order["id"]].add(line["id"])
        count = sum(len(ids) for ids in lines.values())
        if (len(orders) != manifest["orderCount"] or count != manifest["lineItemCount"]
                or headers != manifest["orderPages"]
                or len(continuations) != manifest["extraLineItemPages"]):
            raise SystemExit("Manifest count mismatch")
        fulfillment_counts = verify_envelopes(manifest, fulfillment_envelopes,
                                              {oid: order["updatedAt"] for oid, order in orders.items()})
        checkpoint_raw, _ = download(PREFIX + "_control/fetch-state.json")
        checkpoint = json.loads(checkpoint_raw)
        if checkpoint["completionKey"] != args.completion_key or checkpoint["windowEnd"] != manifest["windowEnd"]:
            raise SystemExit("Checkpoint does not reference this batch; a later run may have advanced it")
        totals = {}
        for order in orders.values():
            money = order["currentTotalPriceSet"]["shopMoney"]
            currency = money["currencyCode"]
            totals[currency] = totals.get(currency, Decimal(0)) + Decimal(money["amount"])
        print(json.dumps({"verified": True, "completionKey": args.completion_key,
                          "windowStart": manifest["windowStart"], "windowEnd": manifest["windowEnd"],
                          "orderCount": len(orders), "lineItemCount": count,
                          "rawFiles": len(manifest["objects"]) + len(manifest.get("fulfillmentObjects", [])),
                          **fulfillment_counts, "compressedBytes": raw_bytes,
                          "currentOrderTotals": {currency: str(total) for currency, total in totals.items()},
                          "checkpointMatches": True}, indent=2))


if __name__ == "__main__":
    main()
