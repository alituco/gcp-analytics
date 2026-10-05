"""Complete fulfillment snapshots with independent child pagination.

Fulfillments is an array, not a cursor connection. Compare its exact count to
avoid publishing truncated orders; child connections are paginated completely.
Only assembled, verified snapshots are handed to storage.
"""

from copy import deepcopy
from ingestion import connection, parse_time
from shopify_api import SafeTestError

SUMMARY_QUERY = """
query FulfillmentOrderSummary($id: ID!) {
  order(id: $id) {
    id createdAt updatedAt cancelledAt requiresShipping displayFulfillmentStatus
    fulfillmentsCount { count precision }
    fulfillments(first: 250) { id updatedAt }
  }
}
"""
FULFILLMENT_FIELDS = """
  id status displayStatus createdAt updatedAt inTransitAt deliveredAt
  estimatedDeliveryAt totalQuantity trackingInfo { company number url }
"""
LINE_FIELDS = "id quantity lineItem { id }"
EVENT_FIELDS = "id status happenedAt createdAt estimatedDeliveryAt"
DETAIL_QUERY = """
query FulfillmentDetails($id: ID!) {
  fulfillment(id: $id) {
    FULFILLMENT_FIELDS
    order { id updatedAt }
    fulfillmentLineItems(first: 50) { nodes { LINE_FIELDS } pageInfo { hasNextPage endCursor } }
    events(first: 50, sortKey: ID) { nodes { EVENT_FIELDS } pageInfo { hasNextPage endCursor } }
  }
}
""".replace("FULFILLMENT_FIELDS", FULFILLMENT_FIELDS).replace("LINE_FIELDS", LINE_FIELDS).replace("EVENT_FIELDS", EVENT_FIELDS)
LINE_QUERY = """
query MoreFulfillmentItems($id: ID!, $after: String!) {
  fulfillment(id: $id) { id updatedAt order { id updatedAt }
    fulfillmentLineItems(first: 100, after: $after) {
      nodes { LINE_FIELDS } pageInfo { hasNextPage endCursor }
    }
  }
}
""".replace("LINE_FIELDS", LINE_FIELDS)
EVENT_QUERY = """
query MoreFulfillmentEvents($id: ID!, $after: String!) {
  fulfillment(id: $id) { id updatedAt order { id updatedAt }
    events(first: 100, after: $after, sortKey: ID) {
      nodes { EVENT_FIELDS } pageInfo { hasNextPage endCursor }
    }
  }
}
""".replace("EVENT_FIELDS", EVENT_FIELDS)
COUNTS = ("fulfillmentOrderCount", "fulfillmentCount", "fulfillmentLineItemCount", "fulfillmentEventCount")


def fail(code):
    raise SafeTestError("shopify", code)


def identifier(value, kind):
    if not isinstance(value, str) or not value.startswith("gid://shopify/" + kind + "/") or not value.rsplit("/", 1)[-1].isdigit():
        fail("INVALID_FULFILLMENT_IDENTIFIER")
    return value


def summary(payload, order):
    parent = (payload.get("data") or {}).get("order")
    if not isinstance(parent, dict) or any(parent.get(k) != order.get(k) for k in ("id", "updatedAt")):
        fail("ORDER_CHANGED_DURING_FULFILLMENT_CAPTURE")
    identifier(parent["id"], "Order")
    parse_time(parent["updatedAt"])
    records, count = parent.get("fulfillments"), parent.get("fulfillmentsCount")
    if (not isinstance(records, list) or not isinstance(count, dict)
            or type(count.get("count")) is not int or count["count"] < 0
            or count.get("precision") != "EXACT" or count["count"] != len(records)):
        fail("INCOMPLETE_FULFILLMENTS_COUNT")
    if ("displayFulfillmentStatus" in order
            and parent.get("displayFulfillmentStatus") != order["displayFulfillmentStatus"]):
        fail("ORDER_CHANGED_DURING_FULFILLMENT_CAPTURE")
    if not isinstance(parent.get("displayFulfillmentStatus"), str):
        fail("INCOMPLETE_ORDER_FULFILLMENT_STATUS")
    seen = set()
    for record in records:
        if not isinstance(record, dict):
            fail("INVALID_FULFILLMENT")
        fid = identifier(record.get("id"), "Fulfillment")
        if fid in seen:
            fail("DUPLICATE_FULFILLMENT")
        seen.add(fid)
        parse_time(record.get("updatedAt"))
    return parent


def checked_child(payload, order, fulfillment):
    value = (payload.get("data") or {}).get("fulfillment")
    if (not isinstance(value, dict) or any(value.get(k) != fulfillment[k] for k in ("id", "updatedAt"))
            or not isinstance(value.get("order"), dict)
            or any(value["order"].get(k) != order[k] for k in ("id", "updatedAt"))):
        fail("FULFILLMENT_CHANGED_DURING_PAGINATION")
    return value


def complete_connection(value, key, query, api, order, fulfillment):
    seen, cursors, nodes = set(), set(), []
    while True:
        found, after = connection(value, seen)
        nodes.extend(found)
        if not after:
            break
        if after in cursors:
            fail("REPEATED_FULFILLMENT_CURSOR")
        cursors.add(after)
        response = api.query(query, {"id": fulfillment["id"], "after": after})
        value = checked_child(response, order, fulfillment).get(key)
    return {"nodes": nodes, "pageInfo": {"hasNextPage": False, "endCursor": None}}


def validate_snapshot(order):
    """Validate assembled artifacts again during persisted S3 readback."""
    summary({"data": {"order": order}}, order)
    counts = dict(zip(COUNTS, (1, len(order["fulfillments"]), 0, 0)))
    all_items, all_events = set(), set()
    for f in order["fulfillments"]:
        if not isinstance(f.get("status"), str) or not f["status"]:
            fail("INCOMPLETE_FULFILLMENT_STATUS")
        for key in ("createdAt", "updatedAt"):
            parse_time(f.get(key))
        for key in ("inTransitAt", "deliveredAt", "estimatedDeliveryAt"):
            if key not in f:
                fail("INCOMPLETE_FULFILLMENT_DATES")
            if f[key] is not None:
                parse_time(f[key])
        if "displayStatus" not in f or (f["displayStatus"] is not None and not isinstance(f["displayStatus"], str)):
            fail("INCOMPLETE_FULFILLMENT_STATUS")
        if type(f.get("totalQuantity")) is not int or f["totalQuantity"] < 0:
            fail("INVALID_FULFILLMENT_QUANTITY")
        if not isinstance(f.get("trackingInfo"), list) or any(
                not isinstance(t, dict) or any(k not in t or (t[k] is not None and not isinstance(t[k], str))
                                               for k in ("company", "number", "url")) for t in f["trackingInfo"]):
            fail("INCOMPLETE_FULFILLMENT_TRACKING")
        for key, kind, seen in (("fulfillmentLineItems", "FulfillmentLineItem", all_items),
                                ("events", "FulfillmentEvent", all_events)):
            value = f.get(key)
            nodes, after = connection(value, seen)
            if after:
                fail("INCOMPLETE_FULFILLMENT_CHILDREN")
            for node in nodes:
                identifier(node["id"], kind)
        items = f["fulfillmentLineItems"]["nodes"]
        for item in items:
            if type(item.get("quantity")) is not int or item["quantity"] < 0:
                fail("INVALID_FULFILLMENT_LINE_QUANTITY")
            identifier((item.get("lineItem") or {}).get("id"), "LineItem")
        if sum(i["quantity"] for i in items) != f["totalQuantity"]:
            fail("FULFILLMENT_QUANTITY_MISMATCH")
        events = f["events"]["nodes"]
        for event in events:
            if not isinstance(event.get("status"), str) or not event["status"]:
                fail("INVALID_FULFILLMENT_EVENT_STATUS")
            for key in ("happenedAt", "createdAt"):
                parse_time(event.get(key))
            if "estimatedDeliveryAt" not in event:
                fail("INCOMPLETE_FULFILLMENT_EVENT")
            if event["estimatedDeliveryAt"] is not None:
                parse_time(event["estimatedDeliveryAt"])
        counts["fulfillmentLineItemCount"] += len(items)
        counts["fulfillmentEventCount"] += len(events)
    return counts


def collect_history(order, api, save, observer=None):
    variables = {"id": order["id"]}
    initial = summary(api.query(SUMMARY_QUERY, variables), order)
    result = deepcopy(initial)
    result["fulfillments"] = []
    for f in initial["fulfillments"]:
        value = checked_child(api.query(DETAIL_QUERY, {"id": f["id"]}), order, f)
        detail = deepcopy(value)
        detail.pop("order", None)
        for key, query in (("fulfillmentLineItems", LINE_QUERY), ("events", EVENT_QUERY)):
            detail[key] = complete_connection(value.get(key), key, query, api, order, f)
        result["fulfillments"].append(detail)
    # Capture detects changes to the order, fulfillment set and fulfillment
    # versions while pagination was in flight. A fresh pass captures late events.
    final = summary(api.query(SUMMARY_QUERY, variables), order)
    def version_fingerprint(value):
        return {**value, "fulfillments": sorted(value["fulfillments"], key=lambda f: f["id"])}
    if version_fingerprint(initial) != version_fingerprint(final):
        fail("FULFILLMENT_SET_CHANGED_DURING_CAPTURE")
    counts = validate_snapshot(result)
    if observer is not None:
        observer(deepcopy(result))
    save("fulfillment_history", SUMMARY_QUERY, variables, {"data": {"order": result}})
    return counts


def verify_envelopes(manifest, envelopes, orders):
    if "fulfillmentHistoryVersion" not in manifest:
        if envelopes:
            fail("UNVERSIONED_FULFILLMENT_ARTIFACTS")
        return {}
    if manifest["fulfillmentHistoryVersion"] != 1:
        fail("UNSUPPORTED_FULFILLMENT_HISTORY_VERSION")
    counts, seen = {key: 0 for key in COUNTS}, set()
    for env in envelopes:
        if env.get("kind") != "fulfillment_history" or env.get("fulfillmentHistoryVersion") != 1 or env.get("fulfillmentCaptureComplete") is not True:
            fail("INCOMPLETE_FULFILLMENT_ENVELOPE")
        for key in ("runId", "shop", "windowStart", "windowEnd", "prefix"):
            if env.get(key) != manifest.get(key):
                fail("FULFILLMENT_ENVELOPE_IDENTITY_MISMATCH")
        order = env["response"]["data"]["order"]
        oid = order["id"]
        if oid in seen or orders.get(oid) != order["updatedAt"]:
            fail("FULFILLMENT_ORDER_PARENT_MISMATCH")
        seen.add(oid)
        for key, count in validate_snapshot(order).items():
            counts[key] += count
    if seen != set(orders) or any(counts[key] != manifest.get(key) for key in COUNTS):
        fail("FULFILLMENT_MANIFEST_COUNT_MISMATCH")
    return counts
