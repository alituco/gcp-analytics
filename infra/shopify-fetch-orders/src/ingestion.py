"""Incremental Shopify order snapshots with durable completion and CAS progress."""

from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
import os
import re
import time
from urllib.parse import urlencode
from uuid import uuid4

from shopify_api import SafeTestError, post_json, read_credentials


LINE_FIELDS = """
  id name title sku quantity currentQuantity
  originalUnitPriceSet { shopMoney { amount currencyCode } }
  discountedUnitPriceSet { shopMoney { amount currencyCode } }
  originalTotalSet { shopMoney { amount currencyCode } }
  discountedTotalSet { shopMoney { amount currencyCode } }
  product { id title } variant { id title sku }
"""
ORDER_QUERY = """
query IngestOrders($query: String!, $after: String) {
  orders(first: 10, sortKey: UPDATED_AT, query: $query, after: $after) {
    nodes {
      id name createdAt updatedAt processedAt cancelledAt cancelReason test
      currencyCode presentmentCurrencyCode taxesIncluded
      displayFinancialStatus displayFulfillmentStatus
      totalPriceSet { shopMoney { amount currencyCode } }
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      subtotalPriceSet { shopMoney { amount currencyCode } }
      currentSubtotalPriceSet { shopMoney { amount currencyCode } }
      totalDiscountsSet { shopMoney { amount currencyCode } }
      currentTotalDiscountsSet { shopMoney { amount currencyCode } }
      totalTaxSet { shopMoney { amount currencyCode } }
      currentTotalTaxSet { shopMoney { amount currencyCode } }
      totalShippingPriceSet { shopMoney { amount currencyCode } }
      totalRefundedSet { shopMoney { amount currencyCode } }
      lineItems(first: 10) {
        nodes { LINE_FIELDS }
        pageInfo { hasNextPage endCursor }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}
""".replace("LINE_FIELDS", LINE_FIELDS)
LINE_QUERY = """
query RemainingLineItems($id: ID!, $after: String!) {
  order(id: $id) {
    id updatedAt
    lineItems(first: 50, after: $after) {
      nodes { LINE_FIELDS }
      pageInfo { hasNextPage endCursor }
    }
  }
}
""".replace("LINE_FIELDS", LINE_FIELDS)


def stamp(value):
    return value.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_time(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise ValueError()
        return parsed.astimezone(timezone.utc)
    except (ValueError, TypeError, AttributeError):
        raise SafeTestError("configuration", "INVALID_UTC_TIMESTAMP") from None


def settings():
    config = {
        "shop": os.environ.get("SHOPIFY_SHOP_DOMAIN", ""),
        "apiVersion": os.environ.get("SHOPIFY_API_VERSION", ""),
        "secretArn": os.environ.get("SHOPIFY_SECRET_ARN", ""),
        "secretRegion": os.environ.get("SHOPIFY_SECRET_REGION", ""),
        "bucket": os.environ.get("LANDING_BUCKET", ""),
        "prefix": os.environ.get("LANDING_PREFIX", ""),
        "checkpointKey": os.environ.get("CHECKPOINT_KEY", ""),
        "completionPrefix": os.environ.get("COMPLETION_PREFIX", ""),
        "initialStart": os.environ.get("SHOPIFY_INITIAL_START_UTC", ""),
    }
    if (config["bucket"] != "gcp-lake-dev"
            or config["prefix"] != "raw/landing/shopify/dbac/"
            or config["shop"] != "dunn-brothers-coffee.myshopify.com"
            or config["checkpointKey"] != config["prefix"] + "_control/fetch-state.json"
            or config["completionPrefix"] != config["prefix"] + "_control/completed/"
            or config["secretRegion"] != "us-east-1"
            or config["secretArn"] != "arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7"
            or not re.fullmatch(r"\d{4}-(01|04|07|10)", config["apiVersion"])):
        raise SafeTestError("configuration", "UNEXPECTED_SHOP_OR_STORAGE_SCOPE")
    parse_time(config["initialStart"])
    return config


def require_time(context):
    if context and context.get_remaining_time_in_millis() < 45000:
        raise SafeTestError("ingestion", "TIME_BUDGET_EXHAUSTED_RETRY_WINDOW")


def window(config, checkpoint, now):
    initial = parse_time(config["initialStart"])
    watermark = parse_time(checkpoint["windowEnd"]) if checkpoint else initial
    if watermark < initial or watermark > now:
        raise SafeTestError("checkpoint", "INVALID_WATERMARK")
    upper = min(now - timedelta(minutes=2), watermark + timedelta(hours=24))
    if upper <= watermark:
        return None
    lower = max(initial, watermark - timedelta(minutes=10))
    return lower, upper


class Storage:
    def __init__(self, client, config):
        self.client, self.config = client, config

    def call(self, method, **kwargs):
        try:
            return getattr(self.client, method)(Bucket=self.config["bucket"], **kwargs)
        except Exception as error:
            code = getattr(error, "response", {}).get("Error", {}).get("Code", "AWS_ERROR")
            safe = re.sub(r"[^A-Za-z0-9_]", "", str(code))[:80]
            raise SafeTestError("s3", safe) from None

    def checkpoint(self):
        key = self.config["checkpointKey"]
        # List the authorized control prefix first: a missing object may return
        # 403 for GetObject when ListBucket is only granted conditionally.
        listing = self.call("list_objects_v2", Prefix=key, MaxKeys=1)
        if not any(item["Key"] == key for item in listing.get("Contents", [])):
            return None, None
        response = self.call("get_object", Key=key)
        try:
            with response["Body"] as body:
                checkpoint = json.loads(body.read(65536))
            if (checkpoint["schemaVersion"] != 1 or checkpoint["contractVersion"] != 1
                    or checkpoint["shop"] != self.config["shop"]
                    or checkpoint["coverageStart"] != self.config["initialStart"]
                    or checkpoint["prefix"] != self.config["prefix"]
                    or not checkpoint["completionKey"].startswith(self.config["completionPrefix"])):
                raise ValueError()
            parse_time(checkpoint["windowEnd"])
            return checkpoint, response["ETag"]
        except (KeyError, ValueError, TypeError):
            raise SafeTestError("checkpoint", "INVALID_EXISTING_CHECKPOINT") from None

    def put(self, key, payload, compressed=False, etag=None, immutable=True):
        raw = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
        body = gzip.compress(raw, mtime=0) if compressed else raw
        digest = hashlib.sha256(body).hexdigest()
        args = {"Key": key, "Body": body, "ContentType": "application/json",
                "ServerSideEncryption": "AES256", "Metadata": {"sha256": digest}}
        if compressed:
            args["ContentEncoding"] = "gzip"
        if etag is not None:
            args["IfMatch"] = etag
        elif immutable:
            args["IfNoneMatch"] = "*"
        self.call("put_object", **args)
        return {"key": key, "bytes": len(body), "sha256": digest}


class Shopify:
    def __init__(self, config, context):
        self.config, self.context = config, context
        self.calls, self.cost, self.token = 0, 0, None

    def authenticate(self):
        require_time(self.context)
        client_id, secret = read_credentials(self.config["secretArn"], self.config["secretRegion"])
        payload, _ = post_json(
            f'https://{self.config["shop"]}/admin/oauth/access_token',
            urlencode({"grant_type": "client_credentials", "client_id": client_id,
                       "client_secret": secret}).encode(),
            {"Content-Type": "application/x-www-form-urlencoded"}, "authentication")
        self.token = payload.get("access_token")
        if not isinstance(self.token, str) or not self.token:
            raise SafeTestError("authentication", "ACCESS_TOKEN_MISSING")

    def query(self, query, variables):
        if self.token is None:
            self.authenticate()
        transient = {"HTTP_429", "HTTP_500", "HTTP_502", "HTTP_503", "HTTP_504",
                     "NETWORK_ERROR", "THROTTLED", "INTERNAL_SERVER_ERROR"}
        for attempt in range(4):
            require_time(self.context)
            if self.calls >= 300:
                raise SafeTestError("shopify", "REQUEST_LIMIT_RETRY_WINDOW")
            self.calls += 1
            try:
                payload, version = post_json(
                    f'https://{self.config["shop"]}/admin/api/{self.config["apiVersion"]}/graphql.json',
                    json.dumps({"query": query, "variables": variables}).encode(),
                    {"Content-Type": "application/json", "X-Shopify-Access-Token": self.token,
                     "Shopify-Search-Query-Debug": "1"}, "shopify")
                errors = payload.get("errors")
                if errors:
                    codes = {error.get("extensions", {}).get("code") for error in errors}
                    code = ("THROTTLED" if codes == {"THROTTLED"} else
                            "INTERNAL_SERVER_ERROR" if codes == {"INTERNAL_SERVER_ERROR"} else
                            "ACCESS_DENIED" if "ACCESS_DENIED" in codes else "GRAPHQL_ERROR")
                    raise SafeTestError("shopify", code)
                if not isinstance(payload.get("data"), dict):
                    raise SafeTestError("shopify", "INCOMPLETE_RESPONSE")
                if version != self.config["apiVersion"]:
                    raise SafeTestError("shopify", "UNEXPECTED_API_VERSION")
                extension = payload.get("extensions", {})
                if any(entry.get("warnings") for entry in extension.get("search", [])):
                    raise SafeTestError("shopify", "INVALID_SEARCH_FILTER")
                self.cost += extension.get("cost", {}).get("actualQueryCost", 0) or 0
                return payload
            except SafeTestError as error:
                if error.code not in transient or attempt == 3:
                    raise
                time.sleep(2 ** (attempt + 1))


def connection(value, seen):
    if not isinstance(value, dict) or not isinstance(value.get("nodes"), list):
        raise SafeTestError("shopify", "INCOMPLETE_CONNECTION")
    page = value.get("pageInfo") or {}
    if not isinstance(page.get("hasNextPage"), bool):
        raise SafeTestError("shopify", "MISSING_PAGE_INFO")
    for node in value["nodes"]:
        if not isinstance(node, dict) or not isinstance(node.get("id"), str) or node["id"] in seen:
            raise SafeTestError("shopify", "DUPLICATE_OR_INVALID_NODE")
        seen.add(node["id"])
    cursor = page.get("endCursor") if page["hasNextPage"] else None
    if page["hasNextPage"] and (not cursor or not value["nodes"]):
        raise SafeTestError("shopify", "INCOMPLETE_PAGINATION")
    return value["nodes"], cursor


def ingest(config, storage, api, context=None, now=None):
    now = (now or datetime.now(timezone.utc)).replace(microsecond=0)
    run_id = uuid4().hex
    checkpoint, etag = storage.checkpoint()
    selected = window(config, checkpoint, now)
    if selected is None:
        return {"ok": True, "status": "caught_up", "checkpointAdvanced": False}
    lower, upper = selected
    metadata = {"schemaVersion": 1, "contractVersion": 1, "runId": run_id,
                "shop": config["shop"], "apiVersion": config["apiVersion"],
                "windowStart": stamp(lower), "windowEnd": stamp(upper),
                "coverageStart": config["initialStart"], "prefix": config["prefix"]}
    objects, seen_orders, cursor, order_cursors = [], set(), None, set()
    lines, order_pages, extra_line_pages = 0, 0, 0

    def save(kind, query, variables, response):
        require_time(context)
        key = (f'{config["prefix"]}received_date={now.date().isoformat()}/'
               f'{run_id}-page-{len(objects) + 1:04d}.json.gz')
        payload = {**metadata, "kind": kind, "capturedAt": stamp(datetime.now(timezone.utc)),
                   "query": query, "variables": variables, "response": response}
        objects.append({**storage.put(key, payload, compressed=True), "kind": kind})

    while True:
        variables = {"query": f"updated_at:>='{stamp(lower)}' updated_at:<'{stamp(upper)}'",
                     "after": cursor}
        payload = api.query(ORDER_QUERY, variables)
        orders, next_cursor = connection(payload["data"].get("orders"), seen_orders)
        for order in orders:
            if not lower <= parse_time(order.get("updatedAt")) < upper:
                raise SafeTestError("shopify", "ORDER_CHANGED_OUTSIDE_WINDOW")
        save("orders", ORDER_QUERY, variables, payload)
        order_pages += 1
        for order in orders:
            seen_lines, line_cursors = set(), set()
            items, line_cursor = connection(order.get("lineItems"), seen_lines)
            lines += len(items)
            while line_cursor:
                if line_cursor in line_cursors:
                    raise SafeTestError("shopify", "REPEATED_LINE_CURSOR")
                line_cursors.add(line_cursor)
                variables = {"id": order["id"], "after": line_cursor}
                extra = api.query(LINE_QUERY, variables)
                parent = extra["data"].get("order") or {}
                if parent.get("id") != order["id"] or parent.get("updatedAt") != order["updatedAt"]:
                    raise SafeTestError("shopify", "ORDER_CHANGED_DURING_PAGINATION")
                items, line_cursor = connection(parent.get("lineItems"), seen_lines)
                lines += len(items)
                save("line_items", LINE_QUERY, variables, extra)
                extra_line_pages += 1
        if not next_cursor:
            break
        if next_cursor in order_cursors:
            raise SafeTestError("shopify", "REPEATED_ORDER_CURSOR")
        order_cursors.add(next_cursor)
        cursor = next_cursor
    require_time(context)
    manifest_key = config["completionPrefix"] + run_id + ".json"
    manifest = {**metadata, "status": "complete", "completedAt": stamp(datetime.now(timezone.utc)),
                "orderCount": len(seen_orders), "lineItemCount": lines,
                "orderPages": order_pages, "extraLineItemPages": extra_line_pages,
                "apiRequests": api.calls, "queryCost": api.cost, "objects": objects}
    storage.put(manifest_key, manifest)
    # Completion first. Conditional writes prevent a competing run from moving
    # progress backwards or replacing a checkpoint it never read.
    storage.put(config["checkpointKey"], {
        **metadata, "completionKey": manifest_key, "completedAt": manifest["completedAt"],
    }, etag=etag)
    return {"ok": True, "status": "complete", "runId": run_id,
            "windowStart": stamp(lower), "windowEnd": stamp(upper),
            "orderCount": len(seen_orders), "lineItemCount": lines,
            "rawFiles": len(objects), "rawBytes": sum(obj["bytes"] for obj in objects),
            "orderPages": order_pages, "extraLineItemPages": extra_line_pages,
            "apiRequests": api.calls, "queryCost": api.cost,
            "completionUri": f's3://{config["bucket"]}/{manifest_key}',
            "checkpointAdvanced": True,
            "moreCatchUpNeeded": upper < now - timedelta(minutes=2)}


def run_ingestion(context):
    import boto3
    from botocore.config import Config

    config = settings()
    s3 = boto3.client("s3", region_name="us-west-1", config=Config(
        connect_timeout=3, read_timeout=10,
        retries={"mode": "standard", "total_max_attempts": 3}))
    return ingest(config, Storage(s3, config), Shopify(config, context), context)
