"""Land AnyConnector operational packets for Dunn Brothers, Rusty Taco, and Mooyah."""

import base64
import binascii
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
import os
import re
import time
import zlib


AUTH_WINDOW_SECONDS = 3600
SECRET_CACHE_SECONDS = 300
ROUTES = {
    "POST /anyconnector/dunn_brothers/operations": "dunn_brothers",
    "POST /anyconnector/rusty_taco/operations": "rusty_taco",
    "POST /anyconnector/mooyah/operations": "mooyah",
}
# Exact schemaInfo.clientName aliases accepted on each brand's route.
CLIENT_NAMES = {
    "dunn_brothers": {"DBC"},
    "rusty_taco": {"RUSTYTACO"},
    "mooyah": {"MOOYAH", "MOOYAH_BURGER"},
}
# packetType, lowercased with separators removed, to its operational folder.
FOLDERS = {
    "inventory": "inventory", "inventories": "inventory",
    "invoice": "invoices", "invoices": "invoices",
    "credit": "credit_memos", "creditmemo": "credit_memos", "creditmemos": "credit_memos",
    "transfer": "transfers", "transfers": "transfers",
    "payroll": "payroll",
    "schedule": "schedules", "schedules": "schedules",
}
LANDING_PREFIX = "raw/landing/{brand}/operational/{folder}/"
QUARANTINE_PREFIX = "raw/landing/quarantine/anyconnector/operational/{reason}/"
MAX_PACKET_BYTES = 25 * 1024 * 1024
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
    # Never log headers or bodies: packets can contain payroll data.
    print(json.dumps(fields, sort_keys=True))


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


def label(value):
    """Make a payload value safe for S3 metadata and logs."""
    if not isinstance(value, str) or not value:
        return "none"
    return re.sub(r"[^A-Za-z0-9._-]", "_", value)[:64]


def unpack(raw):
    """Return (content, gzipped, problem); content is None when it can't be read."""
    if raw[:2] != b"\x1f\x8b":
        return raw, False, None
    inflater = zlib.decompressobj(16 + zlib.MAX_WBITS)
    try:
        content = inflater.decompress(raw, MAX_PACKET_BYTES)
    except zlib.error:
        return None, True, "bad_gzip"
    if inflater.unconsumed_tail:
        return None, True, "too_large"
    if not inflater.eof:
        return None, True, "bad_gzip"
    return content, True, None


def parse(content):
    """Return (packet, problem) for decompressed request content."""
    try:
        packet = json.loads(content)
    except (ValueError, RecursionError):
        return None, "not_json"
    if not isinstance(packet, dict):
        return None, "not_object"
    return packet, None


def client_name(packet):
    info = packet.get("schemaInfo")
    return info.get("clientName") if isinstance(info, dict) else None


def has_fields(value, fields):
    return isinstance(value, dict) and all(field in value for field in fields)


def scalar_fields(value, fields):
    """Require populated scalar headers without coercing the retained payload."""
    if not has_fields(value, fields):
        return False
    return all((isinstance(value[field], str) and bool(value[field].strip()))
               or type(value[field]) is int
               or (type(value[field]) is float and math.isfinite(value[field]))
               for field in fields)


def native_folder(packet):
    """Recognize observed native envelopes only; never guess from generic rows.

    Family markers are checked before shape validation so a malformed second
    envelope cannot silently be ignored in favor of another recognized family.
    Credit evidence is deliberately not inferred without a confirmed native
    contract, and must never be mistaken for an invoice.
    """
    markers = {
        "schedules": ("cbEmpData",),
        "inventory": ("invObjData",),
        "invoices": ("invoiceNum", "totalInvAmt", "dvlInvDetailArray"),
        "payroll": ("empDetailArray", "payRollStartDate", "payRollEndDate", "payPeriodID", "jobCodeDetails"),
        "waste": ("wstVitDetails",),
        "credit_memos": ("creditID", "totalCreditAmt", "creditMemoDetail"),
    }
    families = [folder for folder, keys in markers.items() if any(key in packet for key in keys)]
    if len(families) != 1:
        return None
    family = families[0]
    if family == "schedules":
        data = packet.get("cbEmpData")
        if not scalar_fields(data, ("busiDate", "partnerSiteID", "siteIdenNo")):
            return None
        employees = data.get("empDetailArray")
        if isinstance(employees, list) and all(
                isinstance(employee, dict) and isinstance(employee.get("shiftArray"), list)
                for employee in employees):
            return family
    elif family == "inventory":
        data = packet.get("invObjData")
        rows = data.get("packetDataArray") if isinstance(data, dict) else None
        if isinstance(rows, list) and rows and all(
                has_fields(row, ("countFreq", "isFinalized", "itemDetail", "busiDate", "siteIdenNo"))
                and scalar_fields(row, ("countFreq", "busiDate", "siteIdenNo"))
                and isinstance(row["itemDetail"], list) for row in rows):
            return family
    elif family == "invoices":
        if (scalar_fields(packet, ("invoiceNum", "supplierID", "totalInvAmt", "receiveDate", "siteIdenNo"))
                and ("dvlInvDetailArray" not in packet or isinstance(packet["dvlInvDetailArray"], list))):
            return family
    elif family == "payroll":
        if (has_fields(packet, ("empDetailArray", "jobCodeDetails", "payRollStartDate",
                               "payRollEndDate", "payPeriodID", "siteIdenNo"))
                and scalar_fields(packet, ("payRollStartDate", "payRollEndDate", "payPeriodID", "siteIdenNo"))
                and isinstance(packet["empDetailArray"], list)
                and isinstance(packet["jobCodeDetails"], list)):
            return family
    elif family == "waste":
        rows = packet.get("wstVitDetails")
        if (scalar_fields(packet, ("busiDate", "siteIdenNo")) and isinstance(rows, list)
                and rows and all(has_fields(row, ("cost", "itemID", "reason")) for row in rows)):
            return family
    return None


def classify(packet, brand):
    """Return (folder, reason); exactly one of them is None."""
    client = client_name(packet)
    if isinstance(client, str) and client.strip().upper() not in CLIENT_NAMES[brand]:
        return None, "brand_mismatch"
    if "packetType" in packet:
        # An explicit type, even blank/unknown/malformed, always takes priority.
        packet_type = packet["packetType"]
        name = re.sub(r"[^a-z0-9]", "", packet_type.lower()) if isinstance(packet_type, str) else ""
        folder = FOLDERS.get(name)
    else:
        folder = native_folder(packet)
    return (folder, None) if folder else (None, "unknown_packet_type")


def put_once(s3, bucket, key, body, gzipped, metadata):
    """Write the object unless it exists; False means this content was already stored."""
    extra = {"ContentEncoding": "gzip"} if gzipped else {}
    try:
        s3.put_object(Bucket=bucket, Key=key, Body=body, IfNoneMatch="*",
                      ContentType="application/json", Metadata=metadata, **extra)
    except Exception as error:
        if getattr(error, "response", {}).get("Error", {}).get("Code") == "PreconditionFailed":
            return False
        raise
    return True


def authenticate(headers, raw, key_id, shared_secret):
    """Accept the documented partner key or the existing checks HMAC contract.

    API Gateway's base64 transport encoding has already been decoded; gzip must
    NOT be decompressed before HMAC verification. A request must choose one
    authentication method; mixed headers cannot fall back to the weaker method.
    Both methods use the same configured Secrets Manager shared secret.
    """
    if "x-partner-key" in headers:
        if any(name in headers for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature")):
            return respond(400, {"error": "ambiguous auth headers"})
        partner_key = headers["x-partner-key"]
        if (not isinstance(partner_key, str) or not partner_key
                or not hmac.compare_digest(partner_key.encode("utf-8"), shared_secret.encode("utf-8"))):
            return respond(401, {"error": "bad partner key"})
        return None

    supplied_id = headers.get("x-ac-key", "")
    timestamp = headers.get("x-ac-timestamp", "")
    signature = headers.get("x-ac-signature", "")
    if not supplied_id or not timestamp or not signature:
        return respond(400, {"error": "missing auth headers"})
    try:
        timestamp_int = int(timestamp)
    except (TypeError, ValueError):
        return respond(400, {"error": "bad timestamp"})
    if abs(int(time.time()) - timestamp_int) > AUTH_WINDOW_SECONDS:
        return respond(401, {"error": "stale timestamp"})
    if not hmac.compare_digest(supplied_id.encode("utf-8"), key_id.encode("utf-8")):
        return respond(401, {"error": "bad key id"})
    payload = timestamp.encode("utf-8") + b"\n" + raw
    mac = hmac.new(shared_secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature.encode("utf-8"), f"sha256={mac}".encode("ascii")):
        return respond(401, {"error": "bad signature"})
    return None


def handle(event, get_s3, environ, load_secret):
    request = event.get("requestContext") or {}
    request_id = label(request.get("requestId"))
    # Payload format 2.0 sends routeKey; 1.0 sends the method and resource separately.
    route_key = event.get("routeKey") or f"{event.get('httpMethod')} {event.get('resource')}"
    brand = ROUTES.get(route_key)
    if brand is None:
        log(outcome="unknown_route", requestId=request_id)
        return respond(404, {"error": "unknown_route"})
    secret_id = environ.get("ANYCONNECTOR_SECRET_ID", "")
    secret_region = environ.get("ANYCONNECTOR_SECRET_REGION", "")
    bucket = environ.get("S3_BUCKET", "")
    if any(not isinstance(value, str) or not value.strip()
           for value in (secret_id, secret_region, bucket, environ.get("S3_REGION", ""))):
        log(outcome="not_configured", brand=brand, requestId=request_id)
        return respond(500, {"error": "not_configured"})
    try:
        key_id, shared_secret = webhook_credentials(secret_id, secret_region, load_secret)
    except SecretConfigurationError:
        log(outcome="not_configured", brand=brand, requestId=request_id)
        return respond(500, {"error": "not_configured"})
    except SecretUnavailableError:
        log(outcome="secret_unavailable", brand=brand, requestId=request_id)
        return respond(500, {"error": "secret_unavailable"})
    headers = {name.lower(): value for name, value in (event.get("headers") or {}).items()}
    body = event.get("body") or ""
    try:
        raw = base64.b64decode(body, validate=True) if event.get("isBase64Encoded") else body.encode()
    except (binascii.Error, ValueError):
        log(outcome="unreadable_body", brand=brand, requestId=request_id)
        return respond(400, {"error": "unreadable_body"})
    auth_error = authenticate(headers, raw, key_id, shared_secret)
    if auth_error is not None:
        log(outcome="unauthorized", brand=brand, requestId=request_id)
        return auth_error
    if not raw:
        log(outcome="empty_body", brand=brand, requestId=request_id)
        return respond(400, {"error": "empty_body"})

    content, gzipped, problem = unpack(raw)
    packet = None
    if content is not None:
        packet, problem = parse(content)
    folder, reason = classify(packet, brand) if packet is not None else (None, "invalid_payload")

    epoch = request.get("timeEpoch") or request.get("requestTimeEpoch")
    received = (datetime.fromtimestamp(epoch / 1000, timezone.utc) if isinstance(epoch, int)
                else datetime.now(timezone.utc))
    # Content hash as the receipt ID: a retried packet maps to the same key.
    receipt_id = hashlib.sha256(content if content is not None else raw).hexdigest()
    prefix = (LANDING_PREFIX.format(brand=brand, folder=folder) if folder
              else QUARANTINE_PREFIX.format(reason=reason))
    key = f"{prefix}received_date={received:%Y-%m-%d}/{receipt_id}.json" + (".gz" if gzipped else "")
    metadata = {
        "brand": brand,
        "packet-type": label((packet or {}).get("packetType")),
        "client-name": label(client_name(packet or {})),
        "received-at": received.isoformat(timespec="seconds"),
        "api-request-id": request_id,
    }
    if reason:
        metadata["reason"] = reason
    if problem:
        metadata["detail"] = problem

    stored = put_once(get_s3(), bucket, key, raw, gzipped, metadata)
    status = ("stored" if folder else "quarantined") if stored else "duplicate"
    log(outcome=status, brand=brand, folder=folder, reason=reason, detail=problem,
        receiptId=receipt_id, bytes=len(raw), requestId=request_id)
    result = {"status": status, "receiptId": receipt_id}
    if reason:
        result["reason"] = reason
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
        # Only the error type and AWS code: exception messages can echo request content.
        log(outcome="internal_error", error=type(error).__name__, code=code)
        return respond(500, {"error": "internal_error"})
