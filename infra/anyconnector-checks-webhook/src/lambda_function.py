"""Checks landing with one shared credential for all enabled brand routes; no ETL."""

import base64
import binascii
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import re
import time
import zlib

AUTH_WINDOW_SECONDS = 3600
MAX_PACKET_BYTES = 25 * 1024 * 1024
SECRET_CACHE_SECONDS = 300
BRAND_PATTERN = re.compile(r"[a-z][a-z0-9_]{0,47}")
MESSAGE_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
LANDING_PREFIX = "raw/landing/{brand}/"
QUARANTINE_PREFIX = "raw/landing/quarantine/anyconnector/checks/{reason}/brand={brand}/"
# Recognize existing brands without enabling their routes.
KNOWN_CLIENTS = {
    "dbc": "dunn_brothers", "dunnbrothers": "dunn_brothers",
    "rustytaco": "rusty_taco", "mooyah": "mooyah", "mooyahburger": "mooyah",
}
_s3 = None
_secret_cache = None


class SecretConfigurationError(ValueError):
    pass


class SecretUnavailableError(Exception):
    pass


def respond(status, body):
    return {"statusCode": status, "headers": {"Content-Type": "application/json"},
            "body": json.dumps(body)}


def log(**fields):
    # Never include auth headers, credentials, payload values, or exception text.
    print(json.dumps(fields, sort_keys=True))


def normalized(value):
    return re.sub(r"[^a-z0-9]", "", value.lower()) if isinstance(value, str) else ""


def secret_string(secret_id, region):
    import boto3
    response = boto3.client("secretsmanager", region_name=region).get_secret_value(SecretId=secret_id)
    return response.get("SecretString")


def webhook_credentials(secret_id, region, load_secret):
    """Cache only validated credentials; never keep using an expired pair on failure."""
    global _secret_cache
    now = time.monotonic()
    location = (secret_id, region)
    if _secret_cache and _secret_cache["location"] == location and now < _secret_cache["expires_at"]:
        return _secret_cache["credentials"]
    _secret_cache = None
    try:
        content = load_secret(secret_id, region)
    except Exception:
        raise SecretUnavailableError("secret unavailable") from None
    try:
        if not isinstance(content, str):
            raise ValueError
        parsed = json.loads(content)
        if not isinstance(parsed, dict):
            raise ValueError
        values = (parsed.get("keyId"), parsed.get("sharedSecret"))
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ValueError
    except (ValueError, TypeError, RecursionError):
        raise SecretConfigurationError("invalid webhook secret") from None
    _secret_cache = {"location": location, "credentials": values,
                     "expires_at": now + SECRET_CACHE_SECONDS}
    return values


def configuration(environ):
    brands = json.loads(environ.get("ANYCONNECTOR_BRANDS", "{}"))
    if not isinstance(brands, dict) or not brands:
        raise ValueError("invalid brand configuration")
    aliases = dict(KNOWN_CLIENTS)
    for brand, config in brands.items():
        if not BRAND_PATTERN.fullmatch(brand) or not isinstance(config, dict):
            raise ValueError("invalid brand configuration")
        for field in ("client_names", "packet_types"):
            values = config.get(field)
            if not isinstance(values, list) or not values or any(
                    not isinstance(value, str) or not normalized(value) for value in values):
                raise ValueError("invalid brand configuration")
        for name in config["client_names"]:
            alias = normalized(name)
            if alias in aliases and aliases[alias] != brand:
                raise ValueError("ambiguous brand alias")
            aliases[alias] = brand
    return brands, aliases


def route_brand(event):
    route = event.get("routeKey") or f"{event.get('httpMethod')} {event.get('resource')}"
    if route == "POST /anyconnector/{brand}/tld":
        brand = (event.get("pathParameters") or {}).get("brand", "")
        return brand if isinstance(brand, str) and BRAND_PATTERN.fullmatch(brand) else None
    match = re.fullmatch(r"POST /anyconnector/([a-z][a-z0-9_]{0,47})/tld", route)
    return match.group(1) if match else None


def authenticate(headers, raw, key_id, secret):
    # The vendor's documented static partner key and the existing HMAC scheme
    # are alternative credentials. Reject mixtures rather than guessing intent.
    if "x-partner-key" in headers:
        if any(name in headers for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature")):
            return None, respond(400, {"error": "ambiguous auth headers"})
        supplied = headers["x-partner-key"]
        if not isinstance(supplied, str) or not hmac.compare_digest(supplied.encode(), secret.encode()):
            return None, respond(401, {"error": "bad partner key"})
        # Static keys carry no signed timestamp; partition by receipt time.
        return int(time.time()), None
    supplied = headers.get("x-ac-key", "")
    timestamp = headers.get("x-ac-timestamp", "")
    signature = headers.get("x-ac-signature", "")
    if not supplied or not timestamp or not signature:
        return None, respond(400, {"error": "missing auth headers"})
    try:
        epoch = int(timestamp)
    except (ValueError, TypeError):
        return None, respond(400, {"error": "bad timestamp"})
    if abs(int(time.time()) - epoch) > AUTH_WINDOW_SECONDS:
        return None, respond(401, {"error": "stale timestamp"})
    if not hmac.compare_digest(supplied.encode(), key_id.encode()):
        return None, respond(401, {"error": "bad key id"})
    digest = hmac.new(secret.encode(), timestamp.encode() + b"\n" + raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature.encode(), ("sha256=" + digest).encode()):
        return None, respond(401, {"error": "bad signature"})
    return epoch, None


def reject_non_json_number(value):
    raise ValueError("non-JSON numeric constant")


def decode_packet(raw):
    """Bound gzip expansion; leave the original wire bytes unchanged for storage."""
    compressed = raw.startswith(b"\x1f\x8b")
    content = raw
    if compressed:
        inflater = zlib.decompressobj(16 + zlib.MAX_WBITS)
        try:
            content = inflater.decompress(raw, MAX_PACKET_BYTES + 1)
        except zlib.error:
            return None, True, "bad_gzip"
        if len(content) > MAX_PACKET_BYTES or inflater.unconsumed_tail:
            return None, True, "too_large"
        if not inflater.eof or inflater.unused_data:
            return None, True, "bad_gzip"
    if len(content) > MAX_PACKET_BYTES:
        return None, compressed, "too_large"
    try:
        packet = json.loads(content, parse_constant=reject_non_json_number)
    except (ValueError, RecursionError):
        return None, compressed, "not_json"
    if not isinstance(packet, dict):
        return None, compressed, "not_object"
    return packet, compressed, None


def classify(packet, brand, config, aliases):
    info = packet.get("schemaInfo")
    name = info.get("clientName") if isinstance(info, dict) else None
    identified_brand = aliases.get(normalized(name))
    warning = None
    if identified_brand is not None and identified_brand != brand:
        return "brand_mismatch", None
    if identified_brand is None:
        warning = "missing_client_name" if not name else "unrecognized_client_name"
    # The TLD export document also shows the checks object without an envelope.
    # Only infer its type when no explicit packetType is present; an unsupported
    # type must not bypass quarantine merely by including a checks property.
    if "packetType" not in packet and "checks" in packet:
        checks = packet["checks"]
        if not isinstance(checks, list) or any(not isinstance(check, dict) for check in checks):
            return "invalid_payload", warning
        if "postrans" in {normalized(value) for value in config["packet_types"]}:
            return None, warning
    allowed = {normalized(value) for value in config["packet_types"]}
    if normalized(packet.get("packetType")) not in allowed:
        return "unknown_packet_type", warning
    return None, warning


def put_once(client, **args):
    try:
        client.put_object(IfNoneMatch="*", **args)
    except Exception as error:
        if getattr(error, "response", {}).get("Error", {}).get("Code") == "PreconditionFailed":
            return False
        raise
    return True


def handle(event, get_s3, environ, load_secret):
    try:
        brands, aliases = configuration(environ)
    except (ValueError, TypeError):
        log(outcome="not_configured")
        return respond(500, {"error": "not_configured"})
    brand = route_brand(event)
    if brand not in brands:
        return respond(404, {"error": "unknown_route"})
    secret_id = environ.get("ANYCONNECTOR_SECRET_ID", "")
    secret_region = environ.get("ANYCONNECTOR_SECRET_REGION", "")
    bucket = environ.get("S3_BUCKET", "")
    if any(not isinstance(value, str) or not value.strip()
           for value in (secret_id, secret_region, bucket, environ.get("S3_REGION", ""))):
        return respond(500, {"error": "not_configured"})
    try:
        key_id, secret = webhook_credentials(secret_id, secret_region, load_secret)
    except SecretConfigurationError:
        log(outcome="not_configured", brand=brand)
        return respond(500, {"error": "not_configured"})
    except SecretUnavailableError:
        log(outcome="secret_unavailable", brand=brand)
        return respond(500, {"error": "secret_unavailable"})
    headers = {(name or "").lower(): value for name, value in (event.get("headers") or {}).items()}
    try:
        body = event.get("body") or ""
        raw = base64.b64decode(body, validate=True) if event.get("isBase64Encoded") else body.encode()
    except (binascii.Error, ValueError, AttributeError):
        return respond(400, {"error": "unreadable_body"})
    epoch, error = authenticate(headers, raw, key_id, secret)
    if error is not None:
        log(outcome="unauthorized", brand=brand)
        return error
    packet, compressed, problem = decode_packet(raw)
    reason, warning = (classify(packet, brand, brands[brand], aliases) if packet is not None
                       else ("invalid_payload", None))
    digest = hashlib.sha256(raw).hexdigest()
    supplied_id = headers.get("x-ac-id", "")
    message_id = supplied_id if isinstance(supplied_id, str) and MESSAGE_PATTERN.fullmatch(supplied_id) else digest
    day = datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%d")
    destination = (QUARANTINE_PREFIX.format(reason=reason, brand=brand) if reason
                   else LANDING_PREFIX.format(brand=brand))
    key = f"{destination}{day}/{message_id}.json" + (".gz" if compressed else "")
    metadata = {"brand": brand, "body-sha256": digest,
                "received-at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "auth-method": "partner-key" if "x-partner-key" in headers else "hmac-sha256"}
    if "x-partner-key" not in headers:
        metadata["auth-timestamp"] = str(epoch)
    if reason:
        metadata["reason"] = reason
    if warning:
        metadata["warning"] = warning
    if problem:
        metadata["detail"] = problem
    extra = {"ContentEncoding": "gzip"} if compressed else {}
    stored = put_once(get_s3(), Bucket=bucket, Key=key, Body=raw,
                      ContentType="application/json", Metadata=metadata, **extra)
    status = ("quarantined" if reason else "ok") if stored else "duplicate"
    log(outcome=status, brand=brand, reason=reason, warning=warning, detail=problem)
    result = {"status": status, "s3Key": key, "messageId": message_id}
    if reason:
        result["reason"] = reason
    if warning:
        result["warning"] = warning
    return respond(200, result)


def s3_client():
    global _s3
    if _s3 is None:
        import boto3
        _s3 = boto3.client("s3", region_name=os.environ["S3_REGION"])
    return _s3


def lambda_handler(event, context):
    try:
        return handle(event if isinstance(event, dict) else {}, s3_client, os.environ, secret_string)
    except Exception as error:
        code = getattr(error, "response", {}).get("Error", {}).get("Code")
        log(outcome="internal_error", error=type(error).__name__, code=code)
        return respond(500, {"error": "internal_error"})
