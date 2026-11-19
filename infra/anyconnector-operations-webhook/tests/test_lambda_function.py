import base64
import contextlib
import copy
from datetime import datetime, timezone
import gzip
import hashlib
import hmac
import importlib.util
import io
import itertools
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

# The checks package also has a lambda_function.py. Never reuse that module.
SOURCE = Path(__file__).resolve().parents[1] / "src" / "lambda_function.py"
SPEC = importlib.util.spec_from_file_location("anyconnector_operations_test_handler", SOURCE)
webhook = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(webhook)


KEY = "test-operations-key-id"
SECRET = "test-only-operations-shared-secret"
SECRET_JSON = json.dumps({"keyId": KEY, "sharedSecret": SECRET})
ENV = {"ANYCONNECTOR_SECRET_ID": "anyconnector/webhook/secret",
       "ANYCONNECTOR_SECRET_REGION": "us-east-1",
       "S3_BUCKET": "gcp-lake-dev", "S3_REGION": "us-west-1"}
EPOCH_MS = int(datetime(2026, 9, 25, 12, tzinfo=timezone.utc).timestamp() * 1000)
CLIENTS = {"dunn_brothers": "DBC", "rusty_taco": "RUSTYTACO", "mooyah": "MOOYAH"}
SENSITIVE = "employee-ssn-do-not-log"


class FakeAWSFailure(Exception):
    def __init__(self, code, message="synthetic storage error"):
        super().__init__(message)
        self.response = {"Error": {"Code": code, "Message": message}}


class FakeS3:
    def __init__(self, fail=None):
        self.objects, self.fail = {}, fail
        self.attempts = []

    def put_object(self, **args):
        self.attempts.append(args)
        if self.fail:
            raise FakeAWSFailure(self.fail)
        if args.get("IfNoneMatch") == "*" and args["Key"] in self.objects:
            raise FakeAWSFailure("PreconditionFailed")
        self.objects[args["Key"]] = args
        return {"ETag": '"etag"'}


def packet(packet_type="INVENTORY", client="DBC"):
    return {"packetType": packet_type,
            "schemaInfo": {"schemaName": client, "clientName": client, "envName": "PROD"},
            "packetData": {"rows": [{"note": SENSITIVE}]}, "siteIdenNo": "1001"}


def request(brand="dunn_brothers", body=None, key=KEY, compress=False, raw=None, encoded=None,
            timestamp=None, secret=SECRET):
    content = raw if raw is not None else json.dumps(
        body if body is not None else packet(client=CLIENTS[brand])).encode()
    if compress:
        content = gzip.compress(content)
    headers = {"content-type": "application/json"}
    timestamp = str(EPOCH_MS // 1000) if timestamp is None else str(timestamp)
    headers["x-ac-timestamp"] = timestamp
    headers["x-ac-id"] = "test-message-id"
    headers["x-ac-signature"] = "sha256=" + hmac.new(
        secret.encode(), timestamp.encode() + b"\n" + content, hashlib.sha256).hexdigest()
    if key is not None:
        headers["x-ac-key"] = key
    encoded = compress if encoded is None else encoded
    return {
        "version": "2.0", "routeKey": f"POST /anyconnector/{brand}/operations",
        "headers": headers, "requestContext": {"requestId": "ER2fUhSpIAMEPzg=", "timeEpoch": EPOCH_MS},
        "body": base64.b64encode(content).decode() if encoded else content.decode("latin-1"),
        "isBase64Encoded": encoded,
    }


def call(event, s3=None, env=ENV, secret_payload=SECRET_JSON, secret_error=None):
    s3 = s3 or FakeS3()
    output = io.StringIO()
    with contextlib.redirect_stdout(output), \
            patch.object(webhook.time, "time", return_value=EPOCH_MS // 1000), \
            patch.object(webhook, "_secret_cache", None):
        response = webhook.handle(event, lambda: s3, env,
                                  Mock(return_value=secret_payload, side_effect=secret_error))
    return response, json.loads(response["body"]), s3, output.getvalue()


def partner_request(*args, partner_key=SECRET, **kwargs):
    event = request(*args, **kwargs)
    for header in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
        event["headers"].pop(header, None)
    event["headers"]["X-Partner-Key"] = partner_key
    return event


class PartnerKeyTests(unittest.TestCase):
    def test_documented_credit_shape_lands_for_every_brand_and_preserves_wire_bytes(self):
        for brand, client in CLIENTS.items():
            for compressed in (False, True):
                with self.subTest(brand=brand, compressed=compressed):
                    body = packet("CREDIT", client)
                    body["packetData"] = {"packetDataArray": [{"note": SENSITIVE}]}
                    raw = json.dumps(body, indent=2).encode() + b"\n"
                    event = partner_request(brand, raw=raw, compress=compressed)
                    response, result, s3, _ = call(event)
                    digest = hashlib.sha256(raw).hexdigest()
                    key = (f"raw/landing/{brand}/operational/credit_memos/"
                           f"received_date=2026-09-25/{digest}.json" + (".gz" if compressed else ""))
                    self.assertEqual((response["statusCode"], result),
                                     (200, {"status": "stored", "receiptId": digest}))
                    self.assertEqual(list(s3.objects), [key])
                    stored = s3.objects[key]
                    expected = base64.b64decode(event["body"]) if compressed else raw
                    self.assertEqual(stored["Body"], expected)
                    self.assertEqual(stored.get("ContentEncoding"), "gzip" if compressed else None)
                    self.assertEqual(stored["Metadata"]["packet-type"], "CREDIT")

    def test_partner_key_header_is_case_insensitive_and_message_id_is_optional(self):
        for name in ("X-Partner-Key", "x-partner-key", "X-PARTNER-KEY"):
            event = partner_request()
            event["headers"][name] = event["headers"].pop("X-Partner-Key")
            del event["headers"]["x-ac-id"]
            self.assertEqual(call(event)[1]["status"], "stored")

    def test_wrong_empty_and_nonstring_partner_keys_are_rejected_before_payload_parsing(self):
        for value in (None, "", "wrong", SECRET + " ", [], {}, 123):
            with self.subTest(value=value), \
                    patch.object(webhook, "unpack", side_effect=AssertionError("must authenticate first")):
                response, result, s3, logs = call(partner_request(partner_key=value))
                self.assertEqual((response["statusCode"], result), (401, {"error": "bad partner key"}))
                self.assertEqual(s3.attempts, [])
                self.assertNotIn(SECRET, logs + response["body"])

    def test_partner_key_uses_exact_utf8_bytes_without_trimming(self):
        secret = " test-only-caf\u00e9-secret "
        secret_payload = json.dumps({"keyId": KEY, "sharedSecret": secret})
        for supplied, expected in ((secret, 200), (secret.strip(), 401),
                                   (" test-only-cafe\u0301-secret ", 401)):
            response, _, s3, _ = call(partner_request(partner_key=supplied), secret_payload=secret_payload)
            self.assertEqual(response["statusCode"], expected)
            self.assertEqual(len(s3.attempts), 1 if expected == 200 else 0)

    def test_any_hmac_header_with_partner_key_is_ambiguous_even_when_empty(self):
        for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
            for value in ("", "invalid"):
                for partner_key in (SECRET, ""):
                    with self.subTest(header=name, value=value, partner_key_present=bool(partner_key)):
                        event = partner_request(partner_key=partner_key)
                        event["headers"][name] = value
                        response, result, s3, _ = call(event)
                        self.assertEqual((response["statusCode"], result),
                                         (400, {"error": "ambiguous auth headers"}))
                        self.assertEqual(s3.attempts, [])
        event = request()
        event["headers"]["x-partner-key"] = SECRET
        self.assertEqual(call(event)[1], {"error": "ambiguous auth headers"})

    def test_static_and_hmac_retries_share_content_deduplication(self):
        s3 = FakeS3()
        body = packet("CREDIT")
        first = call(partner_request(body=body), s3)
        original = dict(s3.objects)
        duplicate_static = call(partner_request(body=body), s3)
        duplicate_hmac = call(request(body=body), s3)
        self.assertEqual(first[1]["status"], "stored")
        self.assertEqual(duplicate_static[1]["status"], "duplicate")
        self.assertEqual(duplicate_hmac[1]["status"], "duplicate")
        self.assertEqual(s3.objects, original)

    def test_partner_key_secret_failures_refuse_storage_and_do_not_log_credentials(self):
        cases = (({"secret_payload": "{}"}, "not_configured"),
                 ({"secret_error": RuntimeError(SECRET + SENSITIVE)}, "secret_unavailable"))
        for arguments, error in cases:
            response, result, s3, logs = call(partner_request(), **arguments)
            self.assertEqual((response["statusCode"], result), (500, {"error": error}))
            self.assertEqual(s3.attempts, [])
            for sensitive in (SECRET, KEY, SENSITIVE):
                self.assertNotIn(sensitive, logs + response["body"])

    def test_partner_key_quarantine_and_success_logs_do_not_include_credentials_or_body(self):
        events = (partner_request(), partner_request(partner_key="invalid-partner-secret"),
                  partner_request(body=packet("POSTRANS")),
                  partner_request("rusty_taco", packet("CREDIT", "DBC")))
        for event in events:
            response, _, _, logs = call(event)
            for sensitive in (SECRET, KEY, SENSITIVE, "invalid-partner-secret", "X-Partner-Key"):
                self.assertNotIn(sensitive, logs + response["body"])


class RoutingTests(unittest.TestCase):
    def test_each_packet_type_lands_in_its_brand_folder(self):
        cases = (("INVENTORY", "inventory"), ("Invoices", "invoices"), ("CREDIT", "credit_memos"),
                 ("CREDIT_MEMO", "credit_memos"),
                 ("transfer", "transfers"), ("PAYROLL", "payroll"), ("Schedules", "schedules"))
        for brand, client in CLIENTS.items():
            for packet_type, folder in cases:
                with self.subTest(brand=brand, packet_type=packet_type):
                    body = packet(packet_type, client)
                    response, result, s3, _ = call(request(brand, body))
                    digest = hashlib.sha256(json.dumps(body).encode()).hexdigest()
                    key = f"raw/landing/{brand}/operational/{folder}/received_date=2026-09-25/{digest}.json"
                    self.assertEqual(response["statusCode"], 200)
                    self.assertEqual(result, {"status": "stored", "receiptId": digest})
                    self.assertEqual(list(s3.objects), [key])
                    stored = s3.objects[key]
                    self.assertEqual((stored["Bucket"], stored["IfNoneMatch"]), ("gcp-lake-dev", "*"))
                    self.assertEqual(stored["Metadata"]["brand"], brand)
                    self.assertNotIn("reason", stored["Metadata"])

    def test_gzip_body_is_stored_exactly_as_received(self):
        for brand, client in CLIENTS.items():
            with self.subTest(brand=brand):
                content = json.dumps(packet("PAYROLL", client)).encode()
                event = request(brand, raw=content, compress=True)
                response, result, s3, _ = call(event)
                digest = hashlib.sha256(content).hexdigest()
                key = f"raw/landing/{brand}/operational/payroll/received_date=2026-09-25/{digest}.json.gz"
                self.assertEqual((response["statusCode"], result["status"]), (200, "stored"))
                self.assertEqual(s3.objects[key]["Body"], base64.b64decode(event["body"]))
                self.assertEqual(s3.objects[key]["ContentEncoding"], "gzip")

    def test_client_aliases_accept_case_and_surrounding_whitespace(self):
        aliases = {"dunn_brothers": ("DBC",), "rusty_taco": ("RUSTYTACO",),
                   "mooyah": ("MOOYAH", "MOOYAH_BURGER")}
        for brand, names in aliases.items():
            for alias in names:
                for value in (alias, alias.lower(), " \t" + alias.lower() + "\n"):
                    with self.subTest(brand=brand, client=value):
                        response, result, s3, _ = call(request(brand, packet(client=value)))
                        self.assertEqual((response["statusCode"], result["status"]), (200, "stored"))
                        self.assertTrue(next(iter(s3.objects)).startswith(f"raw/landing/{brand}/operational/"))

    def test_plain_text_body_is_accepted(self):
        response, result, s3, _ = call(request("rusty_taco", encoded=False))
        self.assertEqual((response["statusCode"], result["status"]), (200, "stored"))
        self.assertTrue(next(iter(s3.objects)).startswith("raw/landing/rusty_taco/operational/inventory/"))

    def test_payload_format_1_events_are_accepted(self):
        signed = request("rusty_taco", packet("SCHEDULE", "RUSTYTACO"))
        event = {"httpMethod": "POST", "resource": "/anyconnector/rusty_taco/operations",
                 "headers": {k.title(): v for k, v in signed["headers"].items()},
                 "requestContext": {"requestId": "abc", "requestTimeEpoch": EPOCH_MS},
                 "body": json.dumps(packet("SCHEDULE", "RUSTYTACO")), "isBase64Encoded": False}
        response, result, s3, _ = call(event)
        self.assertEqual((response["statusCode"], result["status"]), (200, "stored"))
        self.assertIn("raw/landing/rusty_taco/operational/schedules/received_date=2026-09-25/",
                      next(iter(s3.objects)))

    def test_retried_packet_is_stored_once(self):
        for brand in CLIENTS:
            with self.subTest(brand=brand):
                s3 = FakeS3()
                first = call(request(brand), s3)
                second = call(request(brand), s3)
                self.assertEqual(first[1]["status"], "stored")
                self.assertEqual((second[0]["statusCode"], second[1]["status"]), (200, "duplicate"))
                self.assertEqual(len(s3.objects), 1)


def native_packets():
    """Synthetic versions of observed native envelopes, without vendor data."""
    invoice = {"invoiceNum": "INV-1", "supplierID": 1, "totalInvAmt": "12.50",
               "receiveDate": "2026-09-25", "siteIdenNo": "1001"}
    schedule = {"cbEmpData": {"busiDate": "2026-09-25", "partnerSiteID": "fixture",
                              "siteIdenNo": "1001", "empDetailArray": [
                                  {"note": SENSITIVE, "shiftArray": []}]}}
    return {
        "schedules": schedule,
        "inventory": {"invObjData": {"packetDataArray": [
            {"countFreq": "DAILY", "isFinalized": True, "itemDetail": [],
             "busiDate": "2026-09-25", "siteIdenNo": "1001"}]}},
        "invoices": invoice,
        "payroll": {"empDetailArray": [{"note": SENSITIVE}], "jobCodeDetails": [],
                    "payRollStartDate": "2026-09-01", "payRollEndDate": "2026-09-14",
                    "payPeriodID": "1", "siteIdenNo": "1001"},
        "waste": {"busiDate": "2026-09-25", "siteIdenNo": "1001", "wstVitDetails": [
            {"cost": "1.25", "itemID": "1", "reason": "fixture"}]},
    }


class NativeRoutingTests(unittest.TestCase):
    def assert_unknown(self, body):
        response, result, s3, logs = call(request(body=body))
        self.assertEqual((response["statusCode"], result["status"], result["reason"]),
                         (200, "quarantined", "unknown_packet_type"))
        self.assertIn("/operational/unknown_packet_type/", next(iter(s3.objects)))
        self.assertNotIn(SENSITIVE, logs + response["body"])

    def test_observed_native_shapes_land_for_all_brands_and_preserve_wire_bytes(self):
        cases = list(native_packets().items())
        empty_schedule = native_packets()["schedules"]
        empty_schedule["cbEmpData"]["empDetailArray"] = []
        detailed_invoice = native_packets()["invoices"]
        detailed_invoice["dvlInvDetailArray"] = [{"note": SENSITIVE}]
        cases.extend((("schedules", empty_schedule), ("invoices", detailed_invoice)))
        for brand, client in CLIENTS.items():
            for folder, native in cases:
                for compressed in (False, True):
                    with self.subTest(brand=brand, folder=folder, compressed=compressed, native=native.keys()):
                        body = {**native, "schemaInfo": {"clientName": client}}
                        raw = json.dumps(body, indent=2).encode() + b"\n"
                        event = partner_request(brand, raw=raw, compress=compressed)
                        response, result, s3, logs = call(event)
                        digest = hashlib.sha256(raw).hexdigest()
                        key = (f"raw/landing/{brand}/operational/{folder}/"
                               f"received_date=2026-09-25/{digest}.json" + (".gz" if compressed else ""))
                        self.assertEqual((response["statusCode"], result),
                                         (200, {"status": "stored", "receiptId": digest}))
                        self.assertEqual(list(s3.objects), [key])
                        self.assertEqual(s3.objects[key]["Body"],
                                         base64.b64decode(event["body"]) if compressed else raw)
                        self.assertNotIn(SENSITIVE, logs + response["body"])

    def test_explicit_packet_type_is_authoritative_and_never_falls_back(self):
        for body in native_packets().values():
            for unknown in ("POSTRANS", "", None, {}, 123):
                with self.subTest(packet_type=unknown, native=body.keys()):
                    self.assert_unknown({**body, "packetType": unknown})
            response, result, s3, _ = call(request(body={**body, "packetType": "CREDIT"}))
            self.assertEqual((response["statusCode"], result["status"]), (200, "stored"))
            self.assertIn("/operational/credit_memos/", next(iter(s3.objects)))

    def test_mixed_or_partial_second_family_and_native_credit_are_not_guessed(self):
        for left, right in itertools.combinations(native_packets().values(), 2):
            with self.subTest(left=left.keys(), right=right.keys()):
                self.assert_unknown({**left, **right})
        invoice = native_packets()["invoices"]
        for partial in ({"cbEmpData": None}, {"empDetailArray": []}, {"wstVitDetails": None},
                        {"creditID": "C-1"}, {"totalCreditAmt": "12.50"}, {"creditMemoDetail": []}):
            self.assert_unknown({**invoice, **partial})
        self.assert_unknown({"creditID": "C-1", "totalCreditAmt": "12.50",
                             "creditMemoDetail": [], "invoiceNumber": "INV-1"})

    def test_malformed_native_envelopes_stay_quarantined(self):
        cases = []
        for field in ("busiDate", "partnerSiteID", "siteIdenNo", "empDetailArray"):
            body = native_packets()["schedules"]
            del body["cbEmpData"][field]
            cases.append(body)
        for employees in (None, {}, [{}], [{"shiftArray": {}}]):
            body = native_packets()["schedules"]
            body["cbEmpData"]["empDetailArray"] = employees
            cases.append(body)
        for rows in ([], {}, [{}], [{"countFreq": "D", "isFinalized": True,
                                     "itemDetail": {}, "busiDate": "2026-09-25", "siteIdenNo": "1"}]):
            body = native_packets()["inventory"]
            body["invObjData"]["packetDataArray"] = rows
            cases.append(body)
        for field in ("invoiceNum", "supplierID", "totalInvAmt", "receiveDate", "siteIdenNo"):
            body = native_packets()["invoices"]
            del body[field]
            cases.append(body)
        for field, value in (("totalInvAmt", None), ("receiveDate", {}), ("dvlInvDetailArray", {})):
            body = native_packets()["invoices"]
            body[field] = value
            cases.append(body)
        for field in ("jobCodeDetails", "empDetailArray"):
            body = native_packets()["payroll"]
            body[field] = {}
            cases.append(body)
        for rows in ([], None, {}, [{"cost": "1.25"}]):
            body = native_packets()["waste"]
            body["wstVitDetails"] = rows
            cases.append(body)
        for body in cases:
            with self.subTest(body=body):
                self.assert_unknown(body)

    def test_native_shapes_still_obey_brand_mismatch_before_routing(self):
        for native in native_packets().values():
            body = {**native, "schemaInfo": {"clientName": "RUSTYTACO"}}
            response, result, s3, _ = call(request("dunn_brothers", body))
            self.assertEqual((response["statusCode"], result["status"], result["reason"]),
                             (200, "quarantined", "brand_mismatch"))
            self.assertIn("/operational/brand_mismatch/", next(iter(s3.objects)))

    def test_native_retry_uses_existing_content_deduplication(self):
        body = native_packets()["schedules"]
        original = copy.deepcopy(body)
        s3 = FakeS3()
        self.assertEqual(call(request(body=body), s3)[1]["status"], "stored")
        self.assertEqual(call(partner_request(body=body), s3)[1]["status"], "duplicate")
        self.assertEqual(len(s3.objects), 1)
        self.assertEqual(body, original)


class QuarantineTests(unittest.TestCase):
    def assert_quarantined(self, event, reason, detail=None):
        response, result, s3, _ = call(event)
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual((result["status"], result["reason"]), ("quarantined", reason))
        [(key, stored)] = s3.objects.items()
        self.assertTrue(key.startswith(
            f"raw/landing/quarantine/anyconnector/operational/{reason}/received_date=2026-09-25/"), key)
        self.assertEqual(stored["Metadata"]["reason"], reason)
        self.assertEqual(stored["Metadata"].get("detail"), detail)
        return key, stored

    def test_unknown_or_missing_packet_type(self):
        _, stored = self.assert_quarantined(request(body=packet("POSTRANS")), "unknown_packet_type")
        self.assertEqual(stored["Metadata"]["packet-type"], "POSTRANS")
        body = packet()
        del body["packetType"]
        self.assert_quarantined(request(body=body), "unknown_packet_type")

    def test_brand_mismatch(self):
        for brand in CLIENTS:
            for packet_brand, client in CLIENTS.items():
                if brand == packet_brand:
                    continue
                with self.subTest(route_brand=brand, packet_brand=packet_brand):
                    _, stored = self.assert_quarantined(request(brand, packet("PAYROLL", client)),
                                                       "brand_mismatch")
                    self.assertEqual((stored["Metadata"]["brand"], stored["Metadata"]["client-name"]),
                                     (brand, client))
        for brand in ("dunn_brothers", "rusty_taco"):
            with self.subTest(route_brand=brand, client="MOOYAH_BURGER"):
                self.assert_quarantined(request(brand, packet(client="MOOYAH_BURGER")),
                                        "brand_mismatch")

    def test_partial_and_unapproved_client_aliases_are_quarantined(self):
        cases = {"dunn_brothers": ("DB", "Dunn Brothers", "DBC_EXTRA"),
                 "rusty_taco": ("RUSTY", "Rusty Taco", "RUSTYTACO_EXTRA"),
                 "mooyah": ("MOO", "MOOYAH_BURG", "MOOYAH_BURGERS", "Mooyah Burger", "MOOYAH_EXTRA")}
        for brand, clients in cases.items():
            for client in (*clients, "", " \t"):
                with self.subTest(brand=brand, client=client):
                    self.assert_quarantined(request(brand, packet(client=client)), "brand_mismatch")

    def test_missing_client_name_trusts_the_route(self):
        body = packet()
        del body["schemaInfo"]
        response, result, s3, _ = call(request(body=body))
        self.assertEqual(result["status"], "stored")

    def test_unusable_payloads_are_kept_as_received(self):
        valid = gzip.compress(json.dumps(packet()).encode())
        cases = (
            (b"not json", False, "not_json"),
            (b"[1, 2]", False, "not_object"),
            (b"\x1f\x8bnot really gzip", True, "bad_gzip"),
            (valid[:-12], True, "bad_gzip"),
        )
        for raw, gzipped, detail in cases:
            with self.subTest(detail=detail):
                key, stored = self.assert_quarantined(
                    request(raw=raw, encoded=True), "invalid_payload", detail)
                self.assertEqual(stored["Body"], raw)
                self.assertEqual(key.endswith(".json.gz"), gzipped)

    def test_oversized_gzip_is_kept_not_parsed(self):
        with patch.object(webhook, "MAX_PACKET_BYTES", 64):
            self.assert_quarantined(request(compress=True), "invalid_payload", "too_large")


class RejectionTests(unittest.TestCase):
    def test_missing_or_wrong_key_stores_nothing(self):
        for brand in CLIENTS:
            for key in (None, "", "wrong", KEY + "x"):
                with self.subTest(brand=brand, key=key):
                    response, result, s3, output = call(request(brand, key=key))
                    expected = (400, "missing auth headers") if not key else (401, "bad key id")
                    self.assertEqual((response["statusCode"], result["error"]), expected)
                    self.assertEqual(s3.attempts, [])
                    self.assertNotIn(SENSITIVE, output)

    def test_missing_hmac_auth_headers_are_rejected(self):
        for header in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
            event = request()
            del event["headers"][header]
            response, result, s3, _ = call(event)
            self.assertEqual((response["statusCode"], result["error"]), (400, "missing auth headers"))
            self.assertEqual(s3.objects, {})

    def test_timestamp_window_matches_checks_including_future_timestamps(self):
        now = EPOCH_MS // 1000
        for offset in (-3601, -3600, 3600, 3601):
            response, result, s3, _ = call(request(timestamp=now + offset))
            self.assertEqual(response["statusCode"], 401 if abs(offset) > 3600 else 200)
            if abs(offset) > 3600:
                self.assertEqual(result["error"], "stale timestamp")
                self.assertEqual(s3.objects, {})
        response, result, s3, _ = call(request(timestamp="not-an-integer"))
        self.assertEqual((response["statusCode"], result["error"]), (400, "bad timestamp"))
        self.assertEqual(s3.objects, {})

    def test_wrong_secret_tampered_body_timestamp_and_signature_are_rejected(self):
        for brand in CLIENTS:
            wrong_secret = request(brand, secret="wrong-secret")
            tampered_body = request(brand)
            tampered_body["body"] += " "
            tampered_timestamp = request(brand)
            tampered_timestamp["headers"]["x-ac-timestamp"] = str(EPOCH_MS // 1000 + 1)
            bad_signature = request(brand)
            bad_signature["headers"]["x-ac-signature"] = "sha256=not-a-digest"
            for event in (wrong_secret, tampered_body, tampered_timestamp, bad_signature):
                with self.subTest(brand=brand):
                    response, result, s3, _ = call(event)
                    self.assertEqual((response["statusCode"], result["error"]), (401, "bad signature"))
                    self.assertEqual(s3.attempts, [])

    def test_gzip_signature_must_cover_compressed_bytes_before_parsing(self):
        for brand in CLIENTS:
            event = request(brand, compress=True)
            event["headers"]["x-ac-signature"] = request(brand)["headers"]["x-ac-signature"]
            with self.subTest(brand=brand), \
                    patch.object(webhook, "unpack", side_effect=AssertionError("must authenticate first")):
                response, result, s3, _ = call(event)
                self.assertEqual((response["statusCode"], result["error"]), (401, "bad signature"))
                self.assertEqual(s3.attempts, [])

    def test_message_id_is_optional_as_in_checks_authentication(self):
        event = request()
        del event["headers"]["x-ac-id"]
        self.assertEqual(call(event)[0]["statusCode"], 200)

    def test_fails_closed_without_configuration(self):
        for variable in ENV:
            for value in (None, "", " \t"):
                env = ENV.copy()
                if value is None:
                    del env[variable]
                else:
                    env[variable] = value
                with self.subTest(variable=variable, value=value):
                    response, result, s3, _ = call(request(), env=env)
                    self.assertEqual((response["statusCode"], result), (500, {"error": "not_configured"}))
                    self.assertEqual(s3.attempts, [])

    def test_other_routes_are_refused(self):
        event = request()
        event["routeKey"] = "POST /anyconnector/dunn_brothers/tld"
        response, result, s3, _ = call(event)
        self.assertEqual((response["statusCode"], result), (404, {"error": "unknown_route"}))
        self.assertEqual(s3.objects, {})

    def test_empty_body_is_refused(self):
        response, result, s3, _ = call(request(raw=b""))
        self.assertEqual((response["statusCode"], result), (400, {"error": "empty_body"}))
        self.assertEqual(s3.objects, {})


class SharedSecretTests(unittest.TestCase):
    def test_sdk_reads_secret_string_from_configured_region_and_id(self):
        sdk = Mock()
        sdk.client.return_value.get_secret_value.return_value = {"SecretString": SECRET_JSON}
        with patch.dict("sys.modules", {"boto3": sdk}):
            value = webhook.secret_string(ENV["ANYCONNECTOR_SECRET_ID"], ENV["ANYCONNECTOR_SECRET_REGION"])
        self.assertEqual(value, SECRET_JSON)
        sdk.client.assert_called_once_with("secretsmanager", region_name="us-east-1")
        sdk.client.return_value.get_secret_value.assert_called_once_with(SecretId="anyconnector/webhook/secret")

    def test_invalid_secret_schema_fails_closed_without_legacy_env_fallback(self):
        invalid = [None, b"binary", "not-json", "null", "[]", "{}",
                   json.dumps({"keyId": KEY}), json.dumps({"sharedSecret": SECRET})]
        for field in ("keyId", "sharedSecret"):
            for value in (None, "", " \t", 123, {}, []):
                invalid.append(json.dumps({"keyId": KEY, "sharedSecret": SECRET, field: value}))
        env = {**ENV, "ANYCONNECTOR_OPERATIONS_KEY_ID": KEY,
               "ANYCONNECTOR_OPERATIONS_SHARED_SECRET": SECRET}
        for value in invalid:
            with self.subTest(value=value):
                response, result, s3, logs = call(request(), env=env, secret_payload=value)
                self.assertEqual((response["statusCode"], result), (500, {"error": "not_configured"}))
                self.assertEqual(s3.attempts, [])
                for sensitive in (SECRET, KEY, SENSITIVE):
                    self.assertNotIn(sensitive, logs + response["body"])

    def test_retrieval_failures_are_retryable_and_never_log_details_or_write_s3(self):
        failures = [FakeAWSFailure(code, SECRET + KEY + SENSITIVE)
                    for code in ("AccessDeniedException", "ResourceNotFoundException", "DecryptionFailure")]
        failures.append(RuntimeError(SECRET + KEY + SENSITIVE))
        env = {**ENV, "ANYCONNECTOR_OPERATIONS_KEY_ID": KEY,
               "ANYCONNECTOR_OPERATIONS_SHARED_SECRET": SECRET}
        for failure in failures:
            with self.subTest(failure=type(failure).__name__):
                response, result, s3, logs = call(request(), env=env, secret_error=failure)
                self.assertEqual((response["statusCode"], result), (500, {"error": "secret_unavailable"}))
                self.assertEqual(s3.attempts, [])
                for sensitive in (SECRET, KEY, SENSITIVE):
                    self.assertNotIn(sensitive, logs + response["body"])

    def test_cache_refreshes_at_five_minutes_and_preserves_exact_credential_bytes(self):
        rotated = (" rotated-key ", " rotated-secret ")
        loader = Mock(side_effect=[SECRET_JSON, json.dumps(dict(zip(("keyId", "sharedSecret"), rotated)))])
        with patch.object(webhook, "_secret_cache", None), \
                patch.object(webhook.time, "monotonic", side_effect=[100, 399.999, 400, 401]):
            self.assertEqual(webhook.webhook_credentials("id", "region", loader), (KEY, SECRET))
            self.assertEqual(webhook.webhook_credentials("id", "region", loader), (KEY, SECRET))
            loader.assert_called_once_with("id", "region")
            self.assertEqual(webhook.webhook_credentials("id", "region", loader), rotated)
            self.assertEqual(webhook.webhook_credentials("id", "region", loader), rotated)
            self.assertEqual(loader.call_count, 2)

    def test_expired_cache_is_not_used_after_retrieval_or_validation_failure(self):
        for failure, expected_error in ((RuntimeError(SECRET), webhook.SecretUnavailableError),
                                        ("{}", webhook.SecretConfigurationError)):
            loader = Mock(side_effect=[SECRET_JSON, failure, SECRET_JSON])
            with self.subTest(error=expected_error.__name__), \
                    patch.object(webhook, "_secret_cache", None), \
                    patch.object(webhook.time, "monotonic", side_effect=[100, 400, 401]):
                webhook.webhook_credentials("id", "region", loader)
                with self.assertRaises(expected_error):
                    webhook.webhook_credentials("id", "region", loader)
                self.assertIsNone(webhook._secret_cache)
                self.assertEqual(webhook.webhook_credentials("id", "region", loader), (KEY, SECRET))
                self.assertEqual(loader.call_count, 3)

    def test_cache_does_not_cross_secret_ids_or_regions(self):
        loader = Mock(return_value=SECRET_JSON)
        with patch.object(webhook, "_secret_cache", None), \
                patch.object(webhook.time, "monotonic", return_value=100):
            for secret_id, region in (("id", "one"), ("other-id", "one"), ("other-id", "two")):
                webhook.webhook_credentials(secret_id, region, loader)
                loader.assert_called_with(secret_id, region)
            self.assertEqual(loader.call_count, 3)

    def test_cached_credentials_cannot_authorize_requests_after_expiry_failure(self):
        s3 = FakeS3()
        with patch.dict(webhook.os.environ, ENV, clear=True), \
                patch.object(webhook, "s3_client", return_value=s3) as factory, \
                patch.object(webhook, "secret_string", side_effect=[SECRET_JSON, RuntimeError(SECRET)]), \
                patch.object(webhook, "_secret_cache", None), \
                patch.object(webhook.time, "monotonic", side_effect=[100, 400]), \
                patch.object(webhook.time, "time", return_value=EPOCH_MS // 1000), \
                contextlib.redirect_stdout(io.StringIO()):
            first = webhook.lambda_handler(request(body=packet("INVENTORY")), None)
            second = webhook.lambda_handler(request(body=packet("PAYROLL")), None)
        self.assertEqual(first["statusCode"], 200)
        self.assertEqual((second["statusCode"], json.loads(second["body"])),
                         (500, {"error": "secret_unavailable"}))
        factory.assert_called_once_with()
        self.assertEqual(len(s3.attempts), 1)

    def test_refresh_uses_rotated_credentials_for_authentication(self):
        rotated = json.dumps({"keyId": "rotated-id", "sharedSecret": "rotated-secret"})
        s3 = FakeS3()
        with patch.dict(webhook.os.environ, ENV, clear=True), \
                patch.object(webhook, "s3_client", return_value=s3), \
                patch.object(webhook, "secret_string", side_effect=[SECRET_JSON, rotated]) as loader, \
                patch.object(webhook, "_secret_cache", None), \
                patch.object(webhook.time, "monotonic", side_effect=[100, 400, 401]), \
                patch.object(webhook.time, "time", return_value=EPOCH_MS // 1000), \
                contextlib.redirect_stdout(io.StringIO()):
            first = webhook.lambda_handler(request(), None)
            old_pair = webhook.lambda_handler(request(), None)
            new_pair = webhook.lambda_handler(request("rusty_taco", key="rotated-id",
                                                       secret="rotated-secret"), None)
        self.assertEqual(first["statusCode"], 200)
        self.assertEqual((old_pair["statusCode"], json.loads(old_pair["body"])),
                         (401, {"error": "bad key id"}))
        self.assertEqual(new_pair["statusCode"], 200)
        self.assertEqual(loader.call_count, 2)
        self.assertEqual(len(s3.attempts), 2)

    def test_unknown_route_does_not_read_shared_secret(self):
        with patch.dict(webhook.os.environ, ENV, clear=True), \
                patch.object(webhook, "secret_string") as loader, \
                contextlib.redirect_stdout(io.StringIO()):
            event = request()
            event["routeKey"] = "POST /anyconnector/unknown_brand/operations"
            response = webhook.lambda_handler(event, None)
        self.assertEqual(response["statusCode"], 404)
        loader.assert_not_called()


class SafetyTests(unittest.TestCase):
    def test_storage_failure_returns_500_so_anyconnector_retries(self):
        output = io.StringIO()
        with patch.dict(webhook.os.environ, ENV, clear=True), \
                patch.object(webhook.time, "time", return_value=EPOCH_MS // 1000), \
                patch.object(webhook, "s3_client", lambda: FakeS3(fail="AccessDenied")), \
                patch.object(webhook, "secret_string", return_value=SECRET_JSON), \
                patch.object(webhook, "_secret_cache", None), \
                contextlib.redirect_stdout(output):
            response = webhook.lambda_handler(request(body=packet("PAYROLL")), None)
        self.assertEqual((response["statusCode"], json.loads(response["body"])),
                         (500, {"error": "internal_error"}))
        self.assertIn('"code": "AccessDenied"', output.getvalue())
        self.assertNotIn(SENSITIVE, output.getvalue())

    def test_logs_and_responses_never_contain_key_or_body(self):
        events = (request(), request(key="wrong"), request(body=packet("POSTRANS")),
                  request("rusty_taco", packet("PAYROLL", "DBC")))
        for event in events:
            response, _, _, output = call(event)
            for text in (output, response["body"]):
                self.assertNotIn(KEY, text)
                self.assertNotIn(SECRET, text)
                self.assertNotIn(event["headers"]["x-ac-signature"], text)
                self.assertNotIn(SENSITIVE, text)


if __name__ == "__main__":
    unittest.main()
