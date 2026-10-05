"""Pure source normalization shared by the worker and manual validation."""

from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import re

from schema import ORDER_MONEY, ITEM_MONEY

SHOP = "dunn-brothers-coffee.myshopify.com"


def channel_fields(node):
    # Absent fields in legacy raw and explicit nulls are valid. Never infer a
    # display channel from an app ID, draft-order source or subscription source.
    info = node.get('channelInformation')
    if info is not None and not isinstance(info, dict):
        raise ValueError('Invalid channel information')
    definition = (info or {}).get('channelDefinition')
    if definition is not None and not isinstance(definition, dict):
        raise ValueError('Invalid channel definition')
    fields = dict(source_name=node.get('sourceName'),
                  sales_channel=(definition or {}).get('channelName'))
    if any(value is not None and not isinstance(value, str) for value in fields.values()):
        raise ValueError('Invalid channel text')
    return fields


def timestamp(value):
    if value is None:
        return None
    date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if date.tzinfo is None:
        raise ValueError("Timezone is required")
    if date.microsecond % 1000:
        raise ValueError("Refuse timestamp precision loss")
    return date.astimezone(timezone.utc).replace(tzinfo=None).isoformat(sep=" ", timespec="milliseconds")


def identifier(value, kind):
    if value is None:
        return None
    match = re.fullmatch(r"gid://shopify/" + kind + r"/(\d+)", value)
    if not match:
        raise ValueError("Unexpected Shopify identifier")
    return match[1]


def money(node, fields, currency):
    result = {}
    for column, key in fields.items():
        value = node.get(key)
        if value is None:
            result[column] = None
            continue
        amount = value["shopMoney"]
        if amount["currencyCode"] != currency:
            raise ValueError("Currency mismatch")
        number = Decimal(amount["amount"])
        if not number.is_finite() or number != number.quantize(Decimal(".0001")):
            raise ValueError("Invalid money precision")
        result[column] = format(number.quantize(Decimal(".0001")), "f")
    return result


def convert(manifest, key, envelopes, now):
    orders, items, seen = {}, [], set()
    for obj_key, env in envelopes:
        if env.get('kind') in {'fulfillment_history', 'financial_agreements', 'financial_sales'}:
            continue
        for field in ("runId", "shop", "apiVersion", "windowStart", "windowEnd", "contractVersion"):
            if env[field] != manifest[field]:
                raise ValueError("Source identity mismatch")
        data = env["response"]["data"]
        nodes = data["orders"]["nodes"] if env["kind"] == "orders" else [data["order"]]
        for node in nodes:
            oid = identifier(node["id"], "Order")
            if env["kind"] == "orders":
                if oid in orders:
                    raise ValueError("Duplicate source order")
                common = dict(brand_id="dunn_brothers", shop_domain=SHOP, source_system="shopify_api",
                    source_batch_id=manifest["runId"], source_manifest_key=key, source_object_key=obj_key,
                    schema_version=1, captured_at=timestamp(env["capturedAt"]), ingested_at=now,
                    order_id=oid, order_snapshot_id=hashlib.sha256(
                        f'{SHOP}|{manifest["runId"]}|{oid}'.encode()).hexdigest())
                row = dict(common, order_name=node["name"], created_at=timestamp(node["createdAt"]),
                    updated_at=timestamp(node["updatedAt"]), processed_at=timestamp(node.get("processedAt")),
                    cancelled_at=timestamp(node.get("cancelledAt")), cancel_reason=node.get("cancelReason"),
                    financial_status=node["displayFinancialStatus"], fulfillment_status=node["displayFulfillmentStatus"],
                    is_test=node["test"], taxes_included=node["taxesIncluded"], currency=node["currencyCode"],
                    presentment_currency=node["presentmentCurrencyCode"],
                    **channel_fields(node), **money(node, ORDER_MONEY, node["currencyCode"]))
                orders[oid] = (row, common)
            if oid not in orders or timestamp(node["updatedAt"]) != orders[oid][0]["updated_at"]:
                raise ValueError("Continuation parent mismatch")
            parent, common = orders[oid]
            for line in node["lineItems"]["nodes"]:
                lid = identifier(line["id"], "LineItem")
                if (oid, lid) in seen:
                    raise ValueError("Duplicate source line")
                seen.add((oid, lid))
                product, variant = line.get("product") or {}, line.get("variant") or {}
                items.append(dict(common, source_object_key=obj_key,
                    captured_at=timestamp(env["capturedAt"]), line_item_id=lid,
                    product_id=identifier(product.get("id"), "Product"), variant_id=identifier(variant.get("id"), "ProductVariant"),
                    name=line["name"], title=line["title"], sku=line.get("sku"),
                    product_title=product.get("title"), variant_title=variant.get("title"), variant_sku=variant.get("sku"),
                    quantity=line["quantity"], current_quantity=line["currentQuantity"], currency=parent["currency"],
                    **money(line, ITEM_MONEY, parent["currency"])))
    if len(orders) != manifest["orderCount"] or len(items) != manifest["lineItemCount"]:
        raise ValueError("Source counts mismatch")
    return [entry[0] for entry in orders.values()], items


def normalized(value, kind):
    if value is None:
        return None
    if kind.startswith("decimal"):
        return str(Decimal(str(value)).quantize(Decimal(".0001")))
    if kind in ("bigint", "int"):
        return str(int(value))
    if kind == "boolean":
        return str(value).lower()
    if kind == "timestamp":
        return datetime.fromisoformat(str(value)).isoformat(sep=" ", timespec="microseconds")
    return str(value)
