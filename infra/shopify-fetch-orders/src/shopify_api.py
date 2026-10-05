"""Shopify authentication and bounded JSON transport; errors never expose bodies."""

import json
import re
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener


class SafeTestError(Exception):
    def __init__(self, stage, code):
        self.stage = stage
        self.code = code
        super().__init__(f"{stage}: {code}")


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def post_json(url, data, headers, stage):
    request = Request(url, data=data, headers=headers, method="POST")
    try:
        with build_opener(NoRedirects()).open(request, timeout=10) as response:
            raw = response.read(8_000_001)
            if len(raw) > 8_000_000:
                raise SafeTestError(stage, "RESPONSE_TOO_LARGE")
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                raise SafeTestError(stage, "INVALID_RESPONSE")
            return payload, response.headers.get("X-Shopify-API-Version")
    except HTTPError as error:
        raise SafeTestError(stage, f"HTTP_{error.code}") from None
    except (URLError, TimeoutError):
        raise SafeTestError(stage, "NETWORK_ERROR") from None
    except (ValueError, UnicodeError):
        raise SafeTestError(stage, "INVALID_JSON") from None


def parse_credentials(raw):
    try:
        secret = json.loads(raw)
    except (ValueError, TypeError):
        raise SafeTestError("secret", "EXPECTED_JSON_SECRET_STRING") from None
    if not isinstance(secret, dict):
        raise SafeTestError("secret", "EXPECTED_JSON_OBJECT")
    if len(secret) == 1:
        client_id, client_secret = next(iter(secret.items()))
        if (re.fullmatch(r"[0-9a-fA-F]{32}", client_id)
                and isinstance(client_secret, str) and client_secret.strip()):
            return client_id, client_secret
    try:
        client_id, client_secret = secret["SHOPIFY_CLIENT_ID"], secret["SHOPIFY_CLIENT_SECRET"]
        if not all(isinstance(value, str) and value.strip() for value in (client_id, client_secret)):
            raise ValueError()
        return client_id, client_secret
    except (KeyError, ValueError, TypeError):
        raise SafeTestError("secret", "UNSUPPORTED_CREDENTIAL_FORMAT") from None


def read_credentials(secret_arn, region):
    import boto3
    from botocore.config import Config
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        response = boto3.client(
            "secretsmanager", region_name=region,
            config=Config(connect_timeout=3, read_timeout=3,
                          retries={"total_max_attempts": 1}),
        ).get_secret_value(SecretId=secret_arn)
    except ClientError as error:
        code = error.response.get("Error", {}).get("Code", "AWS_ERROR")
        raise SafeTestError("secret", re.sub(r"[^A-Za-z0-9_]", "", code)[:80]) from None
    except BotoCoreError:
        raise SafeTestError("secret", "AWS_CONNECTION_ERROR") from None
    return parse_credentials(response.get("SecretString"))
