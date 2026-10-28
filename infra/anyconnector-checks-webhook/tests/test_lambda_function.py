"""Offline checks-ingestion tests; all storage and credentials are synthetic."""

import base64
import contextlib
from datetime import datetime, timezone
import gzip
import hashlib
import hmac
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


# The operations package also has a lambda_function.py. Never reuse that module.
SOURCE = Path(__file__).resolve().parents[1] / "src" / "lambda_function.py"
SPEC = importlib.util.spec_from_file_location("anyconnector_checks_test_handler", SOURCE)
webhook = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(webhook)

NOW = int(datetime(2026, 9, 25, 12, tzinfo=timezone.utc).timestamp())
KEY_ID = "unit-test-anyconnector-key"
SECRET = "unit-test-shared-secret-not-a-real-credential"
SECRET_JSON = json.dumps({"keyId": KEY_ID, "sharedSecret": SECRET})
SENSITIVE = "private-customer-payload-do-not-log"
BRANDS = {"mooyah": {"client_names": ["MOOYAH", "mooyah_burger"],
                      "packet_types": ["POSTRANS"]}}
ENV = {"ANYCONNECTOR_BRANDS": json.dumps(BRANDS),
       "ANYCONNECTOR_SECRET_ID": "anyconnector/webhook/secret",
       "ANYCONNECTOR_SECRET_REGION": "us-east-1",
       "S3_BUCKET": "gcp-lake-dev", "S3_REGION": "us-west-1"}


class FakeAWSFailure(Exception):
    def __init__(self, code, message="synthetic storage error"):
        super().__init__(message)
        self.response = {"Error": {"Code": code, "Message": message}}


class FakeS3:
    def __init__(self, failure=None):
        self.objects = {}
        self.attempts = []
        self.failure = failure

    def put_object(self, **args):
        self.attempts.append(args)
        if self.failure:
            raise self.failure
        if args.get("IfNoneMatch") != "*":
            raise AssertionError("Every object must be written conditionally")
        if args["Key"] in self.objects:
            raise FakeAWSFailure("PreconditionFailed")
        self.objects[args["Key"]] = args
        return {"ETag": '"synthetic-etag"'}


def packet(client="MOOYAH", packet_type="POSTRANS"):
    return {"schemaInfo": {"clientName": client, "envName": "PROD"},
            "packetType": packet_type,
            "packetData": {"checks": [{"note": SENSITIVE}]}}


def signed_request(brand="mooyah", body=None, raw=None, compress=False, encoded=False,
                   timestamp=None, key_id=KEY_ID, secret=SECRET, message_id="test-checks-123"):
    raw = raw if raw is not None else json.dumps(packet() if body is None else body).encode()
    if compress:
        raw = gzip.compress(raw, mtime=0)
        encoded = True
    stamp = str(NOW if timestamp is None else timestamp)
    signature = hmac.new(secret.encode(), stamp.encode() + b"\n" + raw, hashlib.sha256).hexdigest()
    headers = {"content-type": "application/json", "x-ac-key": key_id,
               "x-ac-timestamp": stamp, "x-ac-signature": "sha256=" + signature}
    if message_id is not None:
        headers["x-ac-id"] = message_id
    return {"version": "2.0", "routeKey": f"POST /anyconnector/{brand}/tld",
            "headers": headers, "body": base64.b64encode(raw).decode() if encoded else raw.decode(),
            "isBase64Encoded": encoded}


def invoke(event, s3=None, env=None, secret_payload=SECRET_JSON, secret_error=None):
    client = FakeS3() if s3 is None else s3
    environment = ENV.copy() if env is None else env
    output = io.StringIO()
    with patch.dict(webhook.os.environ, environment, clear=True), \
            patch.object(webhook, "s3_client", return_value=client), \
            patch.object(webhook, "secret_string", return_value=secret_payload, side_effect=secret_error), \
            patch.object(webhook, "_secret_cache", None), \
            patch.object(webhook.time, "time", return_value=NOW), \
            contextlib.redirect_stdout(output):
        response = webhook.lambda_handler(event, None)
    return response, json.loads(response["body"]), client, output.getvalue()


class LandingTests(unittest.TestCase):
    def test_mooyah_check_saved_under_canonical_brand(self):
        event = signed_request()
        response, result, s3, _ = invoke(event)
        expected = "raw/landing/mooyah/2026-09-25/test-checks-123.json"
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual(result, {"status": "ok", "s3Key": expected, "messageId": "test-checks-123"})
        stored = s3.objects[expected]
        self.assertEqual(stored["Body"], event["body"].encode())
        self.assertEqual((stored["Bucket"], stored["IfNoneMatch"]), ("gcp-lake-dev", "*"))
        self.assertEqual(stored["Metadata"]["brand"], "mooyah")
        self.assertEqual(stored["Metadata"]["body-sha256"], hashlib.sha256(stored["Body"]).hexdigest())
        self.assertNotIn("ContentEncoding", stored)

    def test_recognized_brand_aliases_do_not_change_destination(self):
        for name in ("MOOYAH", "mooyah_burger", "Mooyah Burger", "mooyah-burger"):
            with self.subTest(name=name):
                response, result, s3, _ = invoke(signed_request(body=packet(name)))
                self.assertEqual(response["statusCode"], 200)
                self.assertEqual(result["status"], "ok")
                self.assertNotIn("warning", result)
                self.assertTrue(next(iter(s3.objects)).startswith("raw/landing/mooyah/"))

    def test_unrecognized_brand_name_is_kept_with_warning(self):
        body = packet("mooyah_burger_and_fries_v99")
        _, result, s3, logs = invoke(signed_request(body=body))
        self.assertEqual((result["status"], result["warning"]), ("ok", "unrecognized_client_name"))
        stored = next(iter(s3.objects.values()))
        self.assertEqual(stored["Metadata"]["warning"], "unrecognized_client_name")
        self.assertEqual(json.loads(stored["Body"]), body)
        self.assertNotIn("mooyah_burger_and_fries_v99", logs)

    def test_missing_brand_information_is_kept_with_warning(self):
        for info in (None, {}, {"clientName": ""}, {"clientName": None}):
            body = packet()
            if info is None:
                del body["schemaInfo"]
            else:
                body["schemaInfo"] = info
            with self.subTest(info=info):
                _, result, s3, _ = invoke(signed_request(body=body))
                self.assertEqual((result["status"], result["warning"]), ("ok", "missing_client_name"))
                self.assertEqual(len(s3.objects), 1)

    def test_gzip_wire_bytes_are_preserved_exactly(self):
        event = signed_request(compress=True)
        _, result, s3, _ = invoke(event)
        stored = s3.objects[result["s3Key"]]
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["s3Key"].endswith(".json.gz"))
        self.assertEqual(stored["Body"], base64.b64decode(event["body"]))
        self.assertEqual(stored["ContentEncoding"], "gzip")

    def test_base64_uncompressed_json_is_supported(self):
        event = signed_request(encoded=True)
        _, result, s3, _ = invoke(event)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(next(iter(s3.objects.values()))["Body"], base64.b64decode(event["body"]))

    def test_generic_route_resolves_from_trusted_path_parameter(self):
        event = signed_request()
        event["routeKey"] = "POST /anyconnector/{brand}/tld"
        event["pathParameters"] = {"brand": "mooyah"}
        event["rawPath"] = "/anyconnector/untrusted-payload-value/tld"
        _, result, _, _ = invoke(event)
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["s3Key"].startswith("raw/landing/mooyah/"))

    def test_rest_api_v1_proxy_event_is_supported(self):
        event = signed_request()
        del event["routeKey"]
        event.update(httpMethod="POST", resource="/anyconnector/mooyah/tld")
        self.assertEqual(invoke(event)[1]["status"], "ok")

    def test_generic_rest_api_route_is_supported(self):
        event = signed_request()
        del event["routeKey"]
        event.update(httpMethod="POST", resource="/anyconnector/{brand}/tld",
                     pathParameters={"brand": "mooyah"})
        self.assertEqual(invoke(event)[1]["status"], "ok")

    def test_duplicate_does_not_overwrite(self):
        s3 = FakeS3()
        first = invoke(signed_request(), s3=s3)
        second = invoke(signed_request(), s3=s3)
        self.assertEqual(first[1]["status"], "ok")
        self.assertEqual((second[0]["statusCode"], second[1]["status"]), (200, "duplicate"))
        self.assertEqual(len(s3.objects), 1)
        self.assertEqual(len(s3.attempts), 2)

    def test_same_message_id_different_body_cannot_overwrite_original(self):
        s3 = FakeS3()
        first = invoke(signed_request(), s3=s3)
        original = s3.objects[first[1]["s3Key"]]["Body"]
        replacement = packet()
        replacement["packetData"] = {"checks": []}
        second = invoke(signed_request(body=replacement), s3=s3)
        self.assertEqual(second[1]["status"], "duplicate")
        self.assertEqual(s3.objects[first[1]["s3Key"]]["Body"], original)

    def test_optional_or_unsafe_message_id_falls_back_to_content_hash(self):
        for message_id in (None, "", "../../another-brand/file", "id.with.dot", "/", "x" * 129):
            with self.subTest(message_id=message_id):
                event = signed_request(message_id=message_id)
                _, result, s3, _ = invoke(event)
                digest = hashlib.sha256(event["body"].encode()).hexdigest()
                self.assertEqual(result["messageId"], digest)
                self.assertEqual(result["s3Key"], f"raw/landing/mooyah/2026-09-25/{digest}.json")
                self.assertEqual(len(s3.objects), 1)

    def test_distinct_ids_store_distinct_deliveries(self):
        s3 = FakeS3()
        invoke(signed_request(message_id="one"), s3=s3)
        invoke(signed_request(message_id="two"), s3=s3)
        self.assertEqual(len(s3.objects), 2)


class QuarantineTests(unittest.TestCase):
    def assert_quarantined(self, event, reason, detail=None):
        response, result, s3, _ = invoke(event)
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual((result["status"], result["reason"]), ("quarantined", reason))
        [(key, stored)] = s3.objects.items()
        self.assertTrue(key.startswith(f"raw/landing/quarantine/anyconnector/checks/{reason}/brand=mooyah/2026-09-25/"))
        self.assertEqual(stored["Metadata"]["reason"], reason)
        self.assertEqual(stored["Metadata"].get("detail"), detail)
        return stored

    def test_other_known_brand_is_quarantined_not_rejected(self):
        for name in ("DBC", "Dunn Brothers", "RUSTYTACO", "rusty_taco"):
            with self.subTest(name=name):
                self.assert_quarantined(signed_request(body=packet(name)), "brand_mismatch")

    def test_unknown_packet_type_is_quarantined(self):
        for packet_type in ("INVENTORY", "unrecognized", None, 123):
            with self.subTest(packet_type=packet_type):
                self.assert_quarantined(signed_request(body=packet(packet_type=packet_type)), "unknown_packet_type")

    def test_missing_packet_type_is_quarantined(self):
        body = packet()
        del body["packetType"]
        self.assert_quarantined(signed_request(body=body), "unknown_packet_type")

    def test_non_json_is_saved_verbatim(self):
        for raw in (b"not json", b"", b"{broken", b"\xff"):
            with self.subTest(raw=raw):
                stored = self.assert_quarantined(signed_request(raw=raw, encoded=True), "invalid_payload", "not_json")
                self.assertEqual(stored["Body"], raw)

    def test_non_json_numeric_constants_are_quarantined(self):
        for constant in (b"NaN", b"Infinity", b"-Infinity"):
            raw = (b'{"schemaInfo":{"clientName":"MOOYAH"},"packetType":"POSTRANS",'
                   b'"packetData":{"amount":' + constant + b'}}')
            with self.subTest(constant=constant):
                stored = self.assert_quarantined(signed_request(raw=raw), "invalid_payload", "not_json")
                self.assertEqual(stored["Body"], raw)

    def test_json_not_an_object_is_quarantined(self):
        for raw in (b"[]", b"null", b"true", b"42", b'"value"'):
            with self.subTest(raw=raw):
                self.assert_quarantined(signed_request(raw=raw), "invalid_payload", "not_object")

    def test_invalid_or_truncated_gzip_is_preserved(self):
        valid = gzip.compress(json.dumps(packet()).encode(), mtime=0)
        for raw in (b"\x1f\x8bnot-gzip", valid[:-8], valid + b"trailing", valid + valid):
            with self.subTest(size=len(raw)):
                stored = self.assert_quarantined(signed_request(raw=raw, encoded=True), "invalid_payload", "bad_gzip")
                self.assertEqual(stored["Body"], raw)
                self.assertEqual(stored["ContentEncoding"], "gzip")

    def test_gzip_expansion_limit_quarantines_without_large_allocation(self):
        with patch.object(webhook, "MAX_PACKET_BYTES", 64):
            self.assert_quarantined(signed_request(compress=True), "invalid_payload", "too_large")

    def test_uncompressed_size_limit_quarantines_without_discarding_body(self):
        with patch.object(webhook, "MAX_PACKET_BYTES", 64):
            event = signed_request()
            stored = self.assert_quarantined(event, "invalid_payload", "too_large")
            self.assertEqual(stored["Body"], event["body"].encode())

    def test_quarantine_retries_also_use_conditional_writes(self):
        s3 = FakeS3()
        event = signed_request(body=packet("DBC"))
        self.assertEqual(invoke(event, s3=s3)[1]["status"], "quarantined")
        self.assertEqual(invoke(event, s3=s3)[1]["status"], "duplicate")
        self.assertEqual(len(s3.objects), 1)


class AuthenticationTests(unittest.TestCase):
    def assert_refused(self, event, status, error):
        response, result, s3, logs = invoke(event)
        self.assertEqual((response["statusCode"], result), (status, {"error": error}))
        self.assertEqual(s3.objects, {})
        self.assertEqual(s3.attempts, [])
        for forbidden in (SECRET, KEY_ID, SENSITIVE):
            self.assertNotIn(forbidden, logs)

    def test_authentication_headers_are_case_insensitive(self):
        event = signed_request()
        event["headers"] = {name.upper(): value for name, value in event["headers"].items()}
        self.assertEqual(invoke(event)[1]["status"], "ok")

    def test_all_hmac_headers_required_without_partner_key(self):
        for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
            event = signed_request()
            del event["headers"][name]
            with self.subTest(name=name):
                self.assert_refused(event, 400, "missing auth headers")

    def test_empty_auth_headers_are_refused(self):
        for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
            event = signed_request()
            event["headers"][name] = ""
            with self.subTest(name=name):
                self.assert_refused(event, 400, "missing auth headers")

    def test_wrong_key_id_is_refused(self):
        self.assert_refused(signed_request(key_id="wrong-id"), 401, "bad key id")

    def test_wrong_secret_is_refused(self):
        self.assert_refused(signed_request(secret="wrong-secret"), 401, "bad signature")

    def test_timestamp_accepts_both_edges_of_one_hour_window(self):
        for offset in (-3600, 0, 3600):
            with self.subTest(offset=offset):
                self.assertEqual(invoke(signed_request(timestamp=NOW + offset))[0]["statusCode"], 200)

    def test_old_and_future_timestamps_outside_window_are_refused(self):
        for offset in (-3601, 3601, -86400, 86400):
            with self.subTest(offset=offset):
                self.assert_refused(signed_request(timestamp=NOW + offset), 401, "stale timestamp")

    def test_malformed_timestamp_is_refused(self):
        for stamp in ("yesterday", "123.5", "2026-09-25T12:00:00Z"):
            with self.subTest(stamp=stamp):
                self.assert_refused(signed_request(timestamp=stamp), 400, "bad timestamp")

    def test_tampered_body_is_refused_even_when_still_valid_json(self):
        event = signed_request()
        event["body"] += " "
        self.assert_refused(event, 401, "bad signature")

    def test_tampered_timestamp_invalidates_signature(self):
        event = signed_request()
        event["headers"]["x-ac-timestamp"] = str(NOW + 1)
        self.assert_refused(event, 401, "bad signature")

    def test_malformed_signature_or_missing_prefix_is_refused(self):
        for value in ("sha256=garbage", "0" * 64, "SHA256=" + "0" * 64):
            event = signed_request()
            event["headers"]["x-ac-signature"] = value
            with self.subTest(signature=value):
                self.assert_refused(event, 401, "bad signature")

    def test_authentication_uses_exact_gzip_wire_bytes_before_parsing(self):
        event = signed_request(compress=True)
        event["headers"]["x-ac-signature"] = signed_request()["headers"]["x-ac-signature"]
        with patch.object(webhook, "decode_packet", side_effect=AssertionError("must authenticate first")):
            self.assert_refused(event, 401, "bad signature")

    def test_invalid_base64_is_refused_without_saving(self):
        event = signed_request(encoded=True)
        event["body"] = "@notbase64@@"
        self.assert_refused(event, 400, "unreadable_body")


class BrandConfigurationTests(unittest.TestCase):
    def test_second_enabled_brand_uses_shared_credentials_and_own_destination(self):
        brands = {**BRANDS, "future_brand": {"client_names": ["Future Burger"], "packet_types": ["POSTRANS"]}}
        env = {**ENV, "ANYCONNECTOR_BRANDS": json.dumps(brands)}
        event = signed_request(brand="future_brand", body=packet("Future Burger"))
        response, result, s3, _ = invoke(event, env=env)
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual(result["status"], "ok")
        self.assertTrue(next(iter(s3.objects)).startswith("raw/landing/future_brand/"))
        wrong = signed_request(brand="future_brand", body=packet("Future Burger"), key_id="future-key")
        response, result, s3, _ = invoke(wrong, env=env)
        self.assertEqual((response["statusCode"], result["error"]), (401, "bad key id"))
        self.assertEqual(s3.objects, {})

    def test_known_but_disabled_brand_cannot_use_shared_credentials(self):
        for brand in ("dunn_brothers", "rusty_taco", "brand_not_configured"):
            with self.subTest(brand=brand):
                response, result, s3, _ = invoke(signed_request(brand=brand))
                self.assertEqual((response["statusCode"], result), (404, {"error": "unknown_route"}))
                self.assertEqual(s3.objects, {})

    def test_bad_route_slugs_never_become_s3_prefixes(self):
        for brand in ("../mooyah", "mooyah/../rusty_taco", "mooyah%2f..", "MOOYAH", "", "x" * 49):
            for generic in (False, True):
                event = signed_request(brand=brand)
                if generic:
                    event["routeKey"] = "POST /anyconnector/{brand}/tld"
                    event["pathParameters"] = {"brand": brand}
                with self.subTest(brand=brand, generic=generic):
                    response, result, s3, _ = invoke(event)
                    self.assertEqual((response["statusCode"], result["error"]), (404, "unknown_route"))
                    self.assertEqual(s3.objects, {})

    def test_other_methods_and_routes_are_not_accepted(self):
        for route in ("GET /anyconnector/mooyah/tld", "POST /anyconnector/mooyah/operations", "$default"):
            event = signed_request()
            event["routeKey"] = route
            with self.subTest(route=route):
                self.assertEqual(invoke(event)[0]["statusCode"], 404)

    def test_missing_empty_and_whitespace_configuration_fails_closed(self):
        for variable in ("ANYCONNECTOR_SECRET_ID", "ANYCONNECTOR_SECRET_REGION", "S3_BUCKET", "S3_REGION"):
            for value in (None, "", "  \t"):
                env = ENV.copy()
                if value is None:
                    del env[variable]
                else:
                    env[variable] = value
                with self.subTest(variable=variable, value=value):
                    response, result, s3, _ = invoke(signed_request(), env=env)
                    self.assertEqual((response["statusCode"], result), (500, {"error": "not_configured"}))
                    self.assertEqual(s3.objects, {})

    def test_invalid_brand_configuration_fails_closed(self):
        invalid = ("not-json", "[]", "{}", "null", json.dumps({"../mooyah": BRANDS["mooyah"]}),
                   json.dumps({"mooyah": {"client_names": [], "packet_types": ["POSTRANS"]}}),
                   json.dumps({"mooyah": {"client_names": ["MOOYAH"], "packet_types": []}}))
        for value in invalid:
            with self.subTest(value=value):
                response, result, s3, _ = invoke(signed_request(), env={**ENV, "ANYCONNECTOR_BRANDS": value})
                self.assertEqual((response["statusCode"], result), (500, {"error": "not_configured"}))
                self.assertEqual(s3.objects, {})

    def test_alias_collisions_fail_closed(self):
        for other_alias in ("MOOYAH", "Dunn Brothers", "rusty_taco"):
            brands = {**BRANDS, "future_brand": {"client_names": [other_alias], "packet_types": ["POSTRANS"]}}
            with self.subTest(alias=other_alias):
                response, result, s3, _ = invoke(signed_request(), env={**ENV, "ANYCONNECTOR_BRANDS": json.dumps(brands)})
                self.assertEqual((response["statusCode"], result), (500, {"error": "not_configured"}))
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
                   json.dumps({"keyId": KEY_ID}), json.dumps({"sharedSecret": SECRET})]
        for field in ("keyId", "sharedSecret"):
            for value in (None, "", " \t", 123, {}, []):
                invalid.append(json.dumps({"keyId": KEY_ID, "sharedSecret": SECRET, field: value}))
        env = {**ENV, "ANYCONNECTOR_MOOYAH_KEY_ID": KEY_ID,
               "ANYCONNECTOR_MOOYAH_SHARED_SECRET": SECRET}
        for value in invalid:
            with self.subTest(value=value):
                response, result, s3, logs = invoke(signed_request(), env=env, secret_payload=value)
                self.assertEqual((response["statusCode"], result), (500, {"error": "not_configured"}))
                self.assertEqual(s3.attempts, [])
                for sensitive in (SECRET, KEY_ID, SENSITIVE):
                    self.assertNotIn(sensitive, logs + response["body"])

    def test_retrieval_failures_are_retryable_and_never_log_details_or_write_s3(self):
        failures = [FakeAWSFailure(code, SECRET + KEY_ID + SENSITIVE)
                    for code in ("AccessDeniedException", "ResourceNotFoundException", "DecryptionFailure")]
        failures.append(RuntimeError(SECRET + KEY_ID + SENSITIVE))
        env = {**ENV, "ANYCONNECTOR_MOOYAH_KEY_ID": KEY_ID,
               "ANYCONNECTOR_MOOYAH_SHARED_SECRET": SECRET}
        for failure in failures:
            with self.subTest(failure=type(failure).__name__):
                response, result, s3, logs = invoke(signed_request(), env=env, secret_error=failure)
                self.assertEqual((response["statusCode"], result), (500, {"error": "secret_unavailable"}))
                self.assertEqual(s3.attempts, [])
                for sensitive in (SECRET, KEY_ID, SENSITIVE):
                    self.assertNotIn(sensitive, logs + response["body"])

    def test_cache_refreshes_at_five_minutes_and_preserves_exact_credential_bytes(self):
        rotated = (" rotated-key ", " rotated-secret ")
        loader = Mock(side_effect=[SECRET_JSON, json.dumps(dict(zip(("keyId", "sharedSecret"), rotated)))])
        with patch.object(webhook, "_secret_cache", None), \
                patch.object(webhook.time, "monotonic", side_effect=[100, 399.999, 400, 401]):
            self.assertEqual(webhook.webhook_credentials("id", "region", loader), (KEY_ID, SECRET))
            self.assertEqual(webhook.webhook_credentials("id", "region", loader), (KEY_ID, SECRET))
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
                self.assertEqual(webhook.webhook_credentials("id", "region", loader), (KEY_ID, SECRET))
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
                patch.object(webhook.time, "time", return_value=NOW), \
                contextlib.redirect_stdout(io.StringIO()):
            first = webhook.lambda_handler(signed_request(message_id="first"), None)
            second = webhook.lambda_handler(signed_request(message_id="second"), None)
        self.assertEqual(first["statusCode"], 200)
        self.assertEqual((second["statusCode"], json.loads(second["body"])),
                         (500, {"error": "secret_unavailable"}))
        factory.assert_called_once_with()
        self.assertEqual(len(s3.attempts), 1)

    def test_disabled_brand_does_not_read_shared_secret(self):
        with patch.dict(webhook.os.environ, ENV, clear=True), \
                patch.object(webhook, "secret_string") as loader:
            response = webhook.lambda_handler(signed_request(brand="rusty_taco"), None)
        self.assertEqual(response["statusCode"], 404)
        loader.assert_not_called()


class FailureAndLoggingTests(unittest.TestCase):
    def test_storage_failure_returns_retryable_500_not_success(self):
        for code in ("AccessDenied", "ServiceUnavailable", "ConditionalRequestConflict"):
            s3 = FakeS3(failure=FakeAWSFailure(code, SECRET + SENSITIVE))
            with self.subTest(code=code):
                response, result, s3, logs = invoke(signed_request(), s3=s3)
                self.assertEqual((response["statusCode"], result), (500, {"error": "internal_error"}))
                self.assertEqual(s3.objects, {})
                self.assertNotIn(SECRET, logs)
                self.assertNotIn(SENSITIVE, logs)

    def test_unexpected_exception_details_are_not_exposed(self):
        s3 = FakeS3(failure=RuntimeError(SECRET + KEY_ID + SENSITIVE))
        response, result, _, logs = invoke(signed_request(), s3=s3)
        self.assertEqual((response["statusCode"], result), (500, {"error": "internal_error"}))
        for value in (SECRET, KEY_ID, SENSITIVE):
            self.assertNotIn(value, logs + response["body"])

    def test_success_and_quarantine_logs_exclude_payload_headers_and_credentials(self):
        for event in (signed_request(), signed_request(body=packet("DBC"))):
            _, _, _, logs = invoke(event)
            for value in (SECRET, KEY_ID, SENSITIVE, event["headers"]["x-ac-signature"], event["body"]):
                self.assertNotIn(value, logs)
            self.assertIn('"brand": "mooyah"', logs)

    def test_no_storage_client_created_before_authentication_succeeds(self):
        event = signed_request(secret="wrong")
        with patch.dict(webhook.os.environ, ENV, clear=True), \
                patch.object(webhook.time, "time", return_value=NOW), \
                patch.object(webhook, "secret_string", return_value=SECRET_JSON), \
                patch.object(webhook, "_secret_cache", None), \
                patch.object(webhook, "s3_client", side_effect=AssertionError("must not call S3")) as factory, \
                contextlib.redirect_stdout(io.StringIO()):
            response = webhook.lambda_handler(event, None)
        self.assertEqual(response["statusCode"], 401)
        factory.assert_not_called()

    def test_non_mapping_event_fails_closed(self):
        for event in (None, "bad-event", []):
            with self.subTest(event=event):
                response, _, s3, _ = invoke(event)
                self.assertEqual(response["statusCode"], 404)
                self.assertEqual(s3.objects, {})


def partner_request(**kwargs):
    event = signed_request(**kwargs)
    for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
        del event["headers"][name]
    event["headers"]["X-Partner-Key"] = SECRET
    return event


class PartnerKeyAndTLDTests(unittest.TestCase):
    def test_partner_key_accepts_existing_envelope_without_timestamp(self):
        event = partner_request(timestamp=NOW - 86400)
        response, result, s3, logs = invoke(event)
        self.assertEqual((response["statusCode"], result["status"]), (200, "ok"))
        self.assertIn("/2026-09-25/", result["s3Key"])
        stored = s3.objects[result["s3Key"]]
        self.assertEqual(stored["Body"], event["body"].encode())
        self.assertEqual(stored["Metadata"]["auth-method"], "partner-key")
        self.assertNotIn("auth-timestamp", stored["Metadata"])
        for private in (SECRET, "X-Partner-Key", SENSITIVE, event["body"]):
            self.assertNotIn(private, logs)

    def test_documented_tld_body_preserves_checks_deposits_and_paid_in_out(self):
        body = {"checks": [{"checkNum": "TEST-10001", "netAmount": 4368,
                           "items": [{"itemID": "5001", "quantity": 2, "price": 1159}]}],
                "deposits": [{"id": "TEST-73309", "amount": 11600}],
                "paidInOut": [{"id": "TEST-1", "amount": 10000, "typeID": "PaidOut"}]}
        for request_factory in (partner_request, signed_request):
            for compress in (False, True):
                with self.subTest(auth=request_factory.__name__, compress=compress):
                    event = request_factory(body=body, compress=compress, message_id=None)
                    response, result, s3, _ = invoke(event)
                    wire = base64.b64decode(event["body"]) if compress else event["body"].encode()
                    self.assertEqual((response["statusCode"], result["status"]), (200, "ok"))
                    self.assertEqual(result["messageId"], hashlib.sha256(wire).hexdigest())
                    self.assertEqual(s3.objects[result["s3Key"]]["Body"], wire)
                    self.assertEqual(result["warning"], "missing_client_name")
                    self.assertEqual(invoke(event, s3=s3)[1]["status"], "duplicate")
                    self.assertEqual(len(s3.objects), 1)

    def test_empty_checks_array_is_valid(self):
        self.assertEqual(invoke(partner_request(body={"checks": []}))[1]["status"], "ok")

    def test_partner_header_name_is_case_insensitive(self):
        event = partner_request()
        event["headers"]["x-PARTNER-kEY"] = event["headers"].pop("X-Partner-Key")
        self.assertEqual(invoke(event)[1]["status"], "ok")

    def test_invalid_partner_credentials_do_not_parse_or_store_payload(self):
        for value in ("", "wrong", SECRET + " ", None, 123):
            event = partner_request()
            event["headers"]["X-Partner-Key"] = value
            with self.subTest(value=value), patch.object(webhook, "decode_packet", side_effect=AssertionError("auth first")):
                response, result, s3, logs = invoke(event)
                self.assertEqual((response["statusCode"], result["error"]), (401, "bad partner key"))
                self.assertEqual(s3.attempts, [])
                self.assertNotIn(SECRET, logs)

    def test_mixed_authentication_is_rejected_even_if_a_credential_is_valid(self):
        for name in ("x-ac-key", "x-ac-timestamp", "x-ac-signature"):
            for value in ("", "untrusted"):
                event = partner_request()
                event["headers"][name] = value
                with self.subTest(header=name, value=value):
                    response, result, s3, _ = invoke(event)
                    self.assertEqual((response["statusCode"], result["error"]), (400, "ambiguous auth headers"))
                    self.assertEqual(s3.attempts, [])
        event = signed_request()
        event["headers"]["X-Partner-Key"] = "wrong"
        self.assertEqual(invoke(event)[0]["statusCode"], 400)

    def test_static_key_secret_failures_do_not_store(self):
        for kwargs in ({"secret_payload": "invalid"}, {"secret_error": RuntimeError("secret unreachable")}):
            with self.subTest(kind=list(kwargs)):
                response, _, s3, _ = invoke(partner_request(), **kwargs)
                self.assertEqual(response["statusCode"], 500)
                self.assertEqual(s3.attempts, [])

    def test_unwrapped_payload_still_enforces_known_brand(self):
        body = {"checks": [], "schemaInfo": {"clientName": "RUSTYTACO"}}
        _, result, s3, _ = invoke(partner_request(body=body))
        self.assertEqual((result["status"], result["reason"]), ("quarantined", "brand_mismatch"))
        self.assertEqual(json.loads(next(iter(s3.objects.values()))["Body"]), body)

    def test_unwrapped_checks_requires_an_array_of_objects(self):
        for checks in (None, {}, "not-an-array", [1], [None], ["check"], [[]]):
            with self.subTest(checks=checks):
                _, result, _, _ = invoke(partner_request(body={"checks": checks}))
                self.assertEqual((result["status"], result["reason"]), ("quarantined", "invalid_payload"))

    def test_explicit_unsupported_type_cannot_use_unwrapped_fallback(self):
        for packet_type in ("INVENTORY", "UNKNOWN", "", None):
            with self.subTest(packet_type=packet_type):
                _, result, _, _ = invoke(partner_request(body={"packetType": packet_type, "checks": []}))
                self.assertEqual((result["status"], result["reason"]), ("quarantined", "unknown_packet_type"))

    def test_unwrapped_checks_does_not_override_packet_allowlist(self):
        env = {**ENV, "ANYCONNECTOR_BRANDS": json.dumps({"mooyah": {
            "client_names": ["MOOYAH"], "packet_types": ["OTHER"]}})}
        _, result, _, _ = invoke(partner_request(body={"checks": []}), env=env)
        self.assertEqual(result["reason"], "unknown_packet_type")

    def test_existing_hmac_keeps_signed_date_and_timestamp_metadata(self):
        event = signed_request(timestamp=NOW-60)
        _, result, s3, _ = invoke(event)
        metadata = s3.objects[result["s3Key"]]["Metadata"]
        self.assertEqual(metadata["auth-method"], "hmac-sha256")
        self.assertEqual(metadata["auth-timestamp"], str(NOW-60))


if __name__ == "__main__":
    unittest.main()
