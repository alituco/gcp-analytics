"""Explicit manual Shopify API test. Scheduled ingestion is not implemented."""

import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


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


class SafeTestError(Exception):
    def __init__(self, stage, code):
        self.stage = stage
        self.code = code
        super().__init__(f"{stage}: {code}")


class NoRedirects(HTTPRedirectHandler):
    # Never forward a credential-bearing request to another host.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def post_json(url, data, headers, stage):
    request = Request(url, data=data, headers=headers, method="POST")
    try:
        with build_opener(NoRedirects()).open(request, timeout=7) as response:
            payload = json.loads(response.read(1_000_000))
            if not isinstance(payload, dict):
                raise SafeTestError(stage, "INVALID_RESPONSE")
            return payload, response.headers.get("X-Shopify-API-Version")
    except HTTPError as error:
        raise SafeTestError(stage, f"HTTP_{error.code}") from None
    except (URLError, TimeoutError):
        raise SafeTestError(stage, "NETWORK_ERROR") from None
    except (ValueError, UnicodeError):
        raise SafeTestError(stage, "INVALID_JSON") from None


def read_credentials(secret_arn, region):
    import boto3
    from botocore.config import Config
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        client = boto3.client(
            "secretsmanager", region_name=region,
            config=Config(connect_timeout=3, read_timeout=3,
                          retries={"total_max_attempts": 1}),
        )
        response = client.get_secret_value(SecretId=secret_arn)
    except ClientError as error:
        code = error.response.get("Error", {}).get("Code", "AWS_ERROR")
        # Only a service error code, never the secret or full AWS message.
        raise SafeTestError("secret", re.sub(r"[^A-Za-z0-9_]", "", code)[:80]) from None
    except BotoCoreError:
        raise SafeTestError("secret", "AWS_CONNECTION_ERROR") from None
    return parse_credentials(response.get("SecretString"))


def parse_credentials(raw):
    try:
        secret = json.loads(raw)
    except (KeyError, ValueError, TypeError):
        raise SafeTestError("secret", "EXPECTED_JSON_SECRET_STRING") from None
    if not isinstance(secret, dict):
        raise SafeTestError("secret", "EXPECTED_JSON_OBJECT")
    # Existing administrator-created secret uses {"<client ID>": "<secret>"}.
    # Support that exact shape without exposing either keys or values.
    if len(secret) == 1:
        client_id, client_secret = next(iter(secret.items()))
        if (re.fullmatch(r"[0-9a-fA-F]{32}", client_id)
                and isinstance(client_secret, str) and client_secret.strip()):
            return client_id, client_secret
    try:
        client_id = secret["SHOPIFY_CLIENT_ID"]
        client_secret = secret["SHOPIFY_CLIENT_SECRET"]
        if not all(isinstance(value, str) and value.strip()
                   for value in (client_id, client_secret)):
            raise ValueError()
        return client_id, client_secret
    except (KeyError, ValueError, TypeError):
        raise SafeTestError("secret", "UNSUPPORTED_CREDENTIAL_FORMAT") from None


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
    if (not isinstance(event, dict) or event.get("mode") != "manual_api_test"
            or os.environ.get("DEPLOYMENT_STAGE") != "manual_test"):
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
