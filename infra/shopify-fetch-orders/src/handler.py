"""Explicit manual Shopify API test or orders ingestion; scheduling stays gated."""

import json
import os
import re
from urllib.parse import urlencode
from shopify_api import SafeTestError, parse_credentials, post_json, read_credentials


QUERY = """
query ManualOrderSample {
  shop { name myshopifyDomain }
  orders(first: 5, sortKey: UPDATED_AT, reverse: true) {
    nodes {
      id name createdAt updatedAt
      displayFinancialStatus displayFulfillmentStatus
      totalPriceSet { shopMoney { amount currencyCode } }
      currentTotalPriceSet { shopMoney { amount currencyCode } }
    }
    pageInfo { hasNextPage }
  }
}
"""


def manual_test():
    shop = os.environ.get("SHOPIFY_SHOP_DOMAIN", "")
    version = os.environ.get("SHOPIFY_API_VERSION", "")
    region = os.environ.get("SHOPIFY_SECRET_REGION", "")
    secret_arn = os.environ.get("SHOPIFY_SECRET_ARN", "")
    if (not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", shop)
            or not re.fullmatch(r"\d{4}-(01|04|07|10)", version)
            or not region or not secret_arn.startswith(f"arn:aws:secretsmanager:{region}:")):
        raise SafeTestError("configuration", "INVALID_SHOP_OR_SECRET_CONFIGURATION")
    client_id, client_secret = read_credentials(secret_arn, region)
    token_response, _ = post_json(
        f"https://{shop}/admin/oauth/access_token",
        urlencode({"grant_type": "client_credentials", "client_id": client_id,
                   "client_secret": client_secret}).encode(),
        {"Content-Type": "application/x-www-form-urlencoded"}, "authentication",
    )
    token = token_response.get("access_token")
    if not isinstance(token, str) or not token:
        raise SafeTestError("authentication", "ACCESS_TOKEN_MISSING")
    response, served_version = post_json(
        f"https://{shop}/admin/api/{version}/graphql.json",
        json.dumps({"query": QUERY}).encode(),
        {"Content-Type": "application/json", "X-Shopify-Access-Token": token}, "orders",
    )
    if response.get("errors"):
        codes = [error.get("extensions", {}).get("code") for error in response["errors"]]
        code = next((code for code in codes if code in {
            "ACCESS_DENIED", "THROTTLED", "SHOP_INACTIVE", "INTERNAL_SERVER_ERROR",
        }), "GRAPHQL_ERROR")
        raise SafeTestError("orders", code)
    data = response.get("data") or {}
    orders = data.get("orders")
    if (not isinstance(orders, dict) or not isinstance(orders.get("nodes"), list)
            or not isinstance(orders.get("pageInfo", {}).get("hasNextPage"), bool)
            or not isinstance(data.get("shop"), dict)):
        raise SafeTestError("orders", "INCOMPLETE_RESPONSE")
    # Return only selected fields; never forward an arbitrary upstream payload.
    fields = ("id", "name", "createdAt", "updatedAt", "displayFinancialStatus",
              "displayFulfillmentStatus", "totalPriceSet", "currentTotalPriceSet")
    sample = []
    for order in orders["nodes"]:
        if not isinstance(order, dict) or any(field not in order for field in fields):
            raise SafeTestError("orders", "INCOMPLETE_ORDER")
        sample.append({field: order[field] for field in fields})
    cost = (response.get("extensions") or {}).get("cost") or {}
    return {
        "ok": True, "mode": "manual_api_test", "shop": shop,
        "requestedApiVersion": version, "servedApiVersion": served_version,
        "sampleLimit": 5, "orderCount": len(sample),
        "hasMoreOrders": orders["pageInfo"]["hasNextPage"],
        "orders": sample,
        "queryCost": {key: cost.get(key) for key in (
            "requestedQueryCost", "actualQueryCost", "throttleStatus")},
        "s3Writes": 0, "checkpointAdvanced": False,
    }


def lambda_handler(event, context):
    if (isinstance(event, dict) and event.get("mode") == "sync_customer_data"
            and os.environ.get("DEPLOYMENT_STAGE") == "manual_ingestion"):
        from customer_capture import run
        try:
            result = run(event, context)
            print(json.dumps(result))
            return result
        except SafeTestError as error:
            raise RuntimeError(f"SHOPIFY_CUSTOMER_CAPTURE_FAILED: {error.stage}: {error.code}") from None
        except Exception:
            # Customer PII and database credentials must never enter logs.
            raise RuntimeError("SHOPIFY_CUSTOMER_CAPTURE_FAILED: UNEXPECTED_ERROR") from None
    if (isinstance(event, dict) and event.get("mode") == "backfill_orders"
            and os.environ.get("DEPLOYMENT_STAGE") == "manual_ingestion"):
        from historical_backfill import run_backfill
        try:
            result = run_backfill(event, context)
            print(json.dumps(result))
            return result
        except SafeTestError as error:
            raise RuntimeError(f"SHOPIFY_BACKFILL_FAILED: {error.stage}: {error.code}") from None
        except Exception:
            raise RuntimeError("SHOPIFY_BACKFILL_FAILED: UNEXPECTED_ERROR") from None
    if (isinstance(event, dict) and event.get("mode") == "ingest_orders"
            and os.environ.get("DEPLOYMENT_STAGE") == "manual_ingestion"):
        from ingestion import run_ingestion
        try:
            result = run_ingestion(context)
            print(json.dumps(result))
            return result
        except SafeTestError as error:
            print(json.dumps({"ok": False, "stage": error.stage, "code": error.code}))
            raise RuntimeError(f"SHOPIFY_INGESTION_FAILED: {error.stage}: {error.code}") from None
        except Exception:
            # Never allow SDK/HTTP exception bodies into Lambda error output.
            raise RuntimeError("SHOPIFY_INGESTION_FAILED: UNEXPECTED_ERROR") from None
    if (not isinstance(event, dict) or event.get("mode") != "manual_api_test"
            or os.environ.get("DEPLOYMENT_STAGE") not in {"manual_test", "manual_ingestion"}):
        raise RuntimeError("SHOPIFY_INGESTION_NOT_CONFIGURED: explicit manual API test only")
    try:
        result = manual_test()
        print(json.dumps({"mode": "manual_api_test", "ok": True,
                          "orderCount": result["orderCount"]}))
        return result
    except SafeTestError as error:
        result = {"ok": False, "stage": error.stage, "code": error.code}
    except Exception:
        result = {"ok": False, "stage": "manual_api_test", "code": "UNEXPECTED_ERROR"}
    print(json.dumps(result))
    return result
