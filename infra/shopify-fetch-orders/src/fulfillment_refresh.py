"""Bounded child-history reconciliation using existing fetcher and S3 controls.

Recent-order and historical scans use independent cursors. A persisted watchlist
prioritizes unfinished shipments. No order updated_at change is required. Only
a completely retained batch advances these cursors; the regular order watermark
is never touched here.
"""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
from uuid import uuid4

from ingestion import collect_batch, connection, parse_time, stamp
from shopify_api import SafeTestError

FLOOR = "2000-01-01T00:00:00Z"
STATE_VERSION = 1
WATCH_CRITERIA_VERSION = 2
RECENT_LIMIT, HISTORY_LIMIT, WATCH_LIMIT = 15, 15, 20
MAX_WATCH = 10_000
MAX_STATE_BYTES = 3_000_000
DISCOVERY_QUERY = """
query FulfillmentRefreshCandidates($query: String!, $after: String, $first: Int!) {
  orders(first: $first, sortKey: CREATED_AT, query: $query, after: $after) {
    nodes { id createdAt }
    pageInfo { hasNextPage endCursor }
  }
}
"""


def fail(code):
    raise SafeTestError("fulfillment_refresh", code)


def needs_watch(order):
    if order.get("requiresShipping") is False:
        return False
    # Cancelling an order does not necessarily cancel a shipment already in
    # transit. Keep physical shipments until their own terminal state is known.
    if any(f.get("status") not in {"CANCELLED", "ERROR", "FAILURE"}
           and f.get("displayStatus") != "DELIVERED"
           and not f.get("deliveredAt") for f in order["fulfillments"]):
        return True
    return (not order.get("cancelledAt")
            and order.get("displayFulfillmentStatus") not in {"FULFILLED", "RESTOCKED"})


def merge_watch(watch, snapshots, now):
    for order in snapshots:
        oid = order["id"]
        if needs_watch(order):
            watch[oid] = stamp(now)
        else:
            watch.pop(oid, None)
    if len(watch) > MAX_WATCH:
        fail("WATCHLIST_LIMIT_REVIEW_REQUIRED")


def read_state(storage, key, shop):
    listing = storage.call("list_objects_v2", Prefix=key, MaxKeys=1)
    if not any(x["Key"] == key for x in listing.get("Contents", [])):
        return {"version": STATE_VERSION, "shop": shop, "watch": {},
                "recent": None, "history": None, "pending": None}, None
    response = storage.call("get_object", Key=key)
    with response["Body"] as stream:
        raw = stream.read(MAX_STATE_BYTES + 1)
    if len(raw) > MAX_STATE_BYTES:
        fail("STATE_TOO_LARGE")
    try:
        state = json.loads(raw)
        if state["version"] != STATE_VERSION or state["shop"] != shop:
            raise ValueError()
        if not isinstance(state["watch"], dict) or len(state["watch"]) > MAX_WATCH:
            raise ValueError()
        for oid, checked in state["watch"].items():
            numeric_id(oid)
            parse_time(checked)
        def validate_scan(scan):
            if scan is not None:
                if not isinstance(scan, dict) or not parse_time(FLOOR) <= parse_time(scan["lower"]) < parse_time(scan["upper"]):
                    raise ValueError()
                if scan.get("after") is not None and (not isinstance(scan["after"], str) or not scan["after"]):
                    raise ValueError()
        for lane in ("recent", "history"):
            validate_scan(state[lane])
        if state["pending"] is not None:
            plan = state["pending"]
            if (not isinstance(plan["ids"], list) or len(plan["ids"]) > 50
                    or len(set(plan["ids"])) != len(plan["ids"])):
                raise ValueError()
            for oid in plan["ids"]:
                numeric_id(oid)
            if not parse_time(FLOOR) < parse_time(plan["upper"]):
                raise ValueError()
            for field in ("nextRecent", "nextHistory"):
                if plan[field] is None:
                    raise ValueError()
                validate_scan(plan[field])
        return state, response["ETag"]
    except (KeyError, TypeError, ValueError):
        fail("INVALID_REFRESH_STATE")


def numeric_id(value):
    prefix = "gid://shopify/Order/"
    if not isinstance(value, str) or not value.startswith(prefix) or not value[len(prefix):].isdigit():
        fail("INVALID_ORDER_ID")
    return value[len(prefix):]


def discovery(api, previous, lane, now, limit):
    scan = deepcopy(previous)
    if scan is None or scan.get("after") is None:
        upper = now - timedelta(minutes=2)
        lower = now - timedelta(days=30) if lane == "recent" else parse_time(FLOOR)
        scan = {"lower": stamp(lower), "upper": stamp(upper), "after": None}
    query = f"created_at:>='{scan['lower']}' created_at:<'{scan['upper']}'"
    payload = api.query(DISCOVERY_QUERY, {"query": query, "after": scan["after"], "first": limit})
    nodes, after = connection((payload.get("data") or {}).get("orders"), set())
    if len(nodes) > limit or (after is not None and after == scan["after"]):
        fail("INVALID_DISCOVERY_PAGE")
    for order in nodes:
        numeric_id(order["id"])
        if not parse_time(scan["lower"]) <= parse_time(order["createdAt"]) < parse_time(scan["upper"]):
            fail("DISCOVERY_ORDER_OUTSIDE_RANGE")
    scan["after"] = after
    scan["checkedAt"] = stamp(now)
    if after is None:
        scan["cycleCompletedAt"] = stamp(now)
    return [o["id"] for o in nodes], scan


def refresh(config, storage, api, context=None, now=None, seeds=()):
    if config.get("fulfillmentHistoryEnabled") is not True:
        fail("FULFILLMENT_CAPTURE_DISABLED")
    now = (now or datetime.now(timezone.utc)).replace(microsecond=0)
    key = config["prefix"] + "_control/fulfillment-refresh-state.json"
    seeds = tuple(seeds)
    state, etag = None, None

    def persist():
        nonlocal etag
        raw = json.dumps(state, separators=(",", ":"), allow_nan=False).encode()
        if len(raw) > MAX_STATE_BYTES:
            fail("STATE_TOO_LARGE")
        condition = {"IfMatch": etag} if etag is not None else {"IfNoneMatch": "*"}
        etag = storage.call("put_object", Key=key, Body=raw, ContentType="application/json",
                            ServerSideEncryption="AES256", **condition)["ETag"]

    # Retain newly observed outstanding shipments even if this invocation has
    # insufficient time for another complete batch. Fresh reads preserve an
    # operator seed written concurrently; cursors and pending selections stay
    # exactly as found. Only this initial seed merge has bounded CAS retries.
    for attempt in range(3):
        state, etag = read_state(storage, key, config["shop"])
        merge_watch(state["watch"], seeds, now)
        try:
            persist()
            break
        except SafeTestError as error:
            if error.code not in ("PreconditionFailed", "412") or attempt == 2:
                raise
    if context is not None and context.get_remaining_time_in_millis() < 120_000:
        return {"status": "deferred", "reason": "time_budget", "watchOrders": len(state["watch"])}
    if state["pending"] is None:
        recent, next_recent = discovery(api, state["recent"], "recent", now, RECENT_LIMIT)
        history, next_history = discovery(api, state["history"], "history", now, HISTORY_LIMIT)
        # Freshly captured seeds already have up-to-date children. Older watched
        # orders take precedence; no age cutoff silently drops an open shipment.
        seed_ids = {o["id"] for o in seeds}
        watch = [oid for oid in sorted(state["watch"], key=lambda oid: (state["watch"][oid], oid))
                 if oid not in seed_ids][:WATCH_LIMIT]
        ids = sorted(set(recent + history + watch))
        state["pending"] = {"ids": ids, "upper": stamp(now - timedelta(minutes=2)),
                            "nextRecent": next_recent, "nextHistory": next_history}
        persist()  # Fix the selection/cursors before any raw writes.
    plan = state["pending"]
    captured, result = [], None
    expected_ids, captured_ids = set(plan["ids"]), set()
    def observe(order):
        oid = order["id"]
        if oid not in expected_ids or oid in captured_ids:
            fail("REFRESH_RETURNED_UNREQUESTED_OR_DUPLICATE_ORDER")
        captured_ids.add(oid)
        captured.append(order)
    if plan["ids"]:
        selection = "(" + " OR ".join("id:" + numeric_id(oid) for oid in plan["ids"]) + ")"
        isolated = {**config, "initialStart": FLOOR}
        result, _, _ = collect_batch(isolated, storage, api, parse_time(FLOOR), parse_time(plan["upper"]),
                                     now, uuid4().hex, context, created=True, fulfillment=True,
                                     extra_filter=selection, fulfillment_observer=observe)
    seen = {order["id"] for order in captured}
    if seen - set(plan["ids"]):
        fail("REFRESH_RETURNED_UNREQUESTED_ORDER")
    missing = set(plan["ids"]) - seen
    # Orders deleted or no longer accessible after discovery are not fabricated.
    # Keep the most recent unavailable IDs in control metadata for investigation.
    for oid in missing:
        # Search results can temporarily omit an accessible order. Retain it
        # for retry and rotate its attempt time so it cannot starve the queue.
        state["watch"][oid] = stamp(now)
    merge_watch(state["watch"], captured, now)
    state["recent"], state["history"] = plan["nextRecent"], plan["nextHistory"]
    state["pending"] = None
    state["lastCompletedAt"] = stamp(now)
    state["lastUnavailableOrderIds"] = sorted(missing)
    state["lastCompletionUri"] = result["completionUri"] if result else None
    persist()  # The normal fetch watermark has never been read or modified.
    return {"status": "complete_with_unavailable_orders" if missing else "complete",
            "selectedCoverageComplete": not missing,
            "refreshedOrders": len(seen), "unavailableOrders": len(missing),
            "watchOrders": len(state["watch"]), "completionUri": state["lastCompletionUri"],
            "recentCycleComplete": state["recent"]["after"] is None,
            "historicalCycleComplete": state["history"]["after"] is None}
