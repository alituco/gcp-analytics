"""One resumable, isolated historical chunk per manual Lambda invocation."""

from datetime import date, datetime, time, timedelta, timezone
import json
import re
from uuid import uuid4
from zoneinfo import ZoneInfo

from ingestion import Storage, Shopify, collect_batch, settings, stamp, require_time
from shopify_api import SafeTestError

VERSION = 1
ZONE = ZoneInfo("America/Chicago")


def dates(event, now):
    try:
        if event.get("mode") != "backfill_orders" or event.get("confirm_backfill") is not True:
            raise ValueError()
        identifier = event["backfill_id"]
        if not isinstance(identifier, str) or not re.fullmatch(r"[0-9a-f]{32}", identifier):
            raise ValueError()
        values = [event[k] for k in ("start_date", "end_date", "chunk_start", "chunk_end")]
        if not all(isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v) for v in values):
            raise ValueError()
        start, end, lower, upper = map(date.fromisoformat, values)
        chunk_days = event.get("chunk_days", 7)
        if type(chunk_days) is not int or chunk_days not in (1, 7):
            raise ValueError()
        end += timedelta(days=1)  # User-facing end_date is inclusive.
        if not date(2000, 1, 1) <= start <= lower < upper <= end:
            raise ValueError()
        if end - start > timedelta(days=3660) or upper - lower > timedelta(days=chunk_days):
            raise ValueError()
        if (lower - start).days % chunk_days or upper != min(lower + timedelta(days=chunk_days), end):
            raise ValueError()
        def utc(d):
            return datetime.combine(d, time.min, ZONE).astimezone(timezone.utc)
        if utc(end) > now:
            raise ValueError()
        return identifier, utc(start), utc(end), utc(lower), utc(upper)
    except (ValueError, TypeError, KeyError, OverflowError):
        raise SafeTestError("configuration", "INVALID_BACKFILL_RANGE_OR_CONFIRMATION") from None


def read_state(storage, key):
    listing = storage.call("list_objects_v2", Prefix=key, MaxKeys=1)
    if not any(o["Key"] == key for o in listing.get("Contents", [])):
        return None, None
    response = storage.call("get_object", Key=key)
    with response["Body"] as stream:
        body = stream.read(65537)
    if len(body) > 65536:
        raise SafeTestError("backfill", "CONTROL_STATE_TOO_LARGE")
    return json.loads(body), response["ETag"]


def backfill(event, config, storage, api, context, now=None):
    now = (now or datetime.now(timezone.utc)).replace(microsecond=0)
    identifier, start, end, lower, upper = dates(event, now)
    fulfillment = event.get("fulfillment_history", config.get("fulfillmentHistoryEnabled", False))
    financial = event.get("financial_history", True)
    if type(fulfillment) is not bool or type(financial) is not bool:
        raise SafeTestError("configuration", "INVALID_BACKFILL_FEATURE_FLAG")
    require_time(context)
    control = config["prefix"] + "_control/backfills/" + identifier + "/"
    run_identity = dict(version=VERSION, backfillId=identifier, shop=config["shop"],
                        windowStart=stamp(start), windowEnd=stamp(end), timezone=str(ZONE))
    # Preserve old run identities when options are unchanged. New feature flags
    # are pinned to the immutable run, so replay cannot masquerade as enrichment.
    if event.get("chunk_days", 7) != 7:
        run_identity["chunkDays"] = event["chunk_days"]
    if fulfillment:
        run_identity["fulfillmentHistoryVersion"] = 1
    if not financial:
        run_identity["financialHistoryEnabled"] = False
    run, _ = read_state(storage, control + "run.json")
    if run is None:
        storage.put(control + "run.json", run_identity)
    elif run != run_identity:
        raise SafeTestError("backfill", "RUN_IDENTITY_CONFLICT")
    state_key = control + event["chunk_start"] + ".json"
    identity = dict(**run_identity, chunkStart=stamp(lower), chunkEnd=stamp(upper))
    state, etag = read_state(storage, state_key)
    if state:
        if any(state.get(k) != v for k, v in identity.items()):
            raise SafeTestError("backfill", "CHUNK_IDENTITY_CONFLICT")
        if state.get("status") == "complete":
            return {**state["result"], "replayed": True}
        # Never steal an in-flight/ambiguous claim. Operator must reconcile it.
        raise SafeTestError("backfill", "CHUNK_REQUIRES_REVIEW")
    scopes = api.query("query BackfillScopes { currentAppInstallation { accessScopes { handle } } }", {})
    handles = {s["handle"] for s in scopes["data"]["currentAppInstallation"]["accessScopes"]}
    if not {"read_orders", "read_all_orders"} <= handles:
        raise SafeTestError("shopify", "BACKFILL_ORDER_SCOPES_MISSING")
    claim = {**identity, "status": "running", "attemptId": uuid4().hex}
    storage.put(state_key, claim)  # IfNoneMatch prevents simultaneous runs of a chunk.
    saved, etag = read_state(storage, state_key)
    if saved != claim:
        raise SafeTestError("backfill", "CLAIM_MISMATCH")
    isolated = {**config, "prefix": config["prefix"] + "_backfills/" + identifier + "/",
                "completionPrefix": config["prefix"] + "_backfills/" + identifier + "/completed/",
                "initialStart": stamp(start)}
    # Exceptions leave a running claim and unpublished/or completed artifacts for
    # explicit reconciliation. No automatic retry can silently duplicate a batch.
    result, _, _ = collect_batch(isolated, storage, api, lower, upper, now,
                                  claim["attemptId"], context, created=True, financial=financial,
                                  fulfillment=fulfillment)
    result.update(backfillId=identifier, chunkStart=event["chunk_start"],
                  chunkEnd=event["chunk_end"], timezone=str(ZONE), replayed=False)
    storage.put(state_key, {**claim, "status": "complete", "result": result}, etag=etag)
    return result


def run_backfill(event, context):
    import boto3
    from botocore.config import Config
    arn = context.invoked_function_arn.split(":")
    if arn[3:5] != ["us-west-1", "377790490017"] or arn[6] != "gcp-shopify-fetch-orders":
        raise SafeTestError("configuration", "UNEXPECTED_FUNCTION_OR_ACCOUNT")
    config = settings()
    client = boto3.client("s3", region_name="us-west-1", config=Config(
        connect_timeout=3, read_timeout=10, retries={"mode": "standard", "total_max_attempts": 3}))
    return backfill(event, config, Storage(client, config), Shopify(config, context), context)
