"""Explicit live API-to-S3 validation; writes marked, empty synthetic packets.

Never imports or prints credentials from AWS. Read the signing value from an
ignored local env file without executing it. Reports contain no auth headers.
This tests ingestion, not downstream analytics or production load capacity.
"""

import argparse
import concurrent.futures
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import gzip
import hashlib
import hmac
import json
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid

ACCOUNT = "377790490017"
BUCKET = "gcp-lake-dev"
ENDPOINTS = [
    ("mooyah_checks", "mooyah", "MOOYAH",
     "https://asj9xj079d.execute-api.us-east-1.amazonaws.com/anyconnector/mooyah/tld"),
    ("mooyah_operations", "mooyah", "MOOYAH",
     "https://asj9xj079d.execute-api.us-east-1.amazonaws.com/anyconnector/mooyah/operations"),
    ("dunn_operations", "dunn_brothers", "DBC",
     "https://ibfimmdkz3.execute-api.us-east-1.amazonaws.com/prod/anyconnector/dunn_brothers/operations"),
    ("rusty_operations", "rusty_taco", "RUSTYTACO",
     "https://08hr3yvkm0.execute-api.us-east-1.amazonaws.com/prod/anyconnector/rusty_taco/operations"),
]
FOLDERS = {"INVENTORY": "inventory", "INVOICE": "invoices",
           "CREDIT": "credit_memos", "TRANSFER": "transfers",
           "PAYROLL": "payroll", "SCHEDULE": "schedules"}
EXPECTED_CODE = {
    "anyconnector-checks-webhook": "lmFGymEJtUW7Y5HjZBiCBPy+m5jbmdZ1uvslrRb+1iE=",
    "anyconnector-operations-webhook": "dqWSCrxoS7iDBYkypEY7B1cDiHsT059y0k2+ibBb6Uo=",
}


class ValidationError(Exception):
    """Only non-sensitive, explicitly constructed messages reach the report."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def require(condition, message):
    if not condition:
        raise ValidationError(message)


def aws(profile, service, *arguments, region="us-west-1", missing_ok=False):
    result = subprocess.run(
        ["aws", service, *arguments, "--profile", profile, "--region", region,
         "--output", "json", "--no-cli-pager"], capture_output=True, text=True,
        timeout=45,
    )
    if result.returncode:
        match = re.search(r"\(([^)]+)\)", result.stderr)
        code = match.group(1) if match else "AWS request failed"
        if "session has expired" in result.stderr.lower():
            code = "session_expired"
        if missing_ok and code in ("404", "NoSuchKey", "NotFound"):
            return None
        raise ValidationError(f"{service}/{arguments[0]}: {code}")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def load_secret(path):
    values = []
    for line in path.read_text().splitlines():
        match = re.match(r"^\s*(?:export\s+)?SHARED_SECRET\s*=\s*(.*)$", line)
        if match:
            tokens = shlex.split(match.group(1), comments=True)
            require(len(tokens) == 1 and bool(tokens[0]), "Invalid local secret entry")
            values.append(tokens[0])
    require(len(values) == 1, "Expected one SHARED_SECRET entry")
    return values[0]


def preflight(profile):
    identity = aws(profile, "sts", "get-caller-identity", region="us-east-1")
    require(identity.get("Account") == ACCOUNT, "Wrong AWS account; no tests sent")
    location = aws(profile, "s3api", "get-bucket-location", "--bucket", BUCKET,
                   "--expected-bucket-owner", ACCOUNT)
    require(location.get("LocationConstraint") == "us-west-1", "Unexpected bucket region")
    notifications = aws(profile, "s3api", "get-bucket-notification-configuration",
                        "--bucket", BUCKET, "--expected-bucket-owner", ACCOUNT)
    require(not notifications, "Bucket notifications changed; review test downstream effects")
    checked = []
    for name, expected in EXPECTED_CODE.items():
        cfg = aws(profile, "lambda", "get-function-configuration", "--function-name", name,
                  region="us-east-1")
        require(cfg.get("CodeSha256") == expected, "Deployed code changed; review test expectations")
        require(cfg.get("State") == "Active" and cfg.get("LastUpdateStatus") == "Successful",
                "Lambda is not ready")
        env = cfg.get("Environment", {}).get("Variables", {})
        require(all(env.get(key) == value for key, value in {
            "S3_BUCKET": BUCKET, "S3_REGION": "us-west-1",
            "ANYCONNECTOR_SECRET_ID": "anyconnector/webhook/secret",
            "ANYCONNECTOR_SECRET_REGION": "us-east-1",
        }.items()), "Unexpected Lambda destination or secret reference")
        if name == "anyconnector-checks-webhook":
            require(json.loads(env.get("ANYCONNECTOR_BRANDS", "{}")) == {
                "mooyah": {"client_names": ["MOOYAH", "MOOYAH_BURGER"], "packet_types": ["POSTRANS"]}
            }, "Brand configuration changed; review test expectations")
        checked.append({"function": name, "code_sha256": expected})
    return {"account": ACCOUNT, "bucket": BUCKET, "bucket_notifications": notifications,
            "functions": checked}


class EndpointTest:
    def __init__(self, item, secret, profile, run, output):
        self.name, self.brand, self.client, self.url = item
        self.checks = self.name == "mooyah_checks"
        self.secret, self.profile, self.run = secret, profile, run
        self.output = output / self.name
        self.output.mkdir()
        self.cases, self.objects = [], []
        self.sent = 0

    def packet(self, case, packet_type=None, client=None):
        return json.dumps({
            "packetType": packet_type or ("POSTRANS" if self.checks else "INVENTORY"),
            "schemaInfo": {"clientName": client or self.client, "envName": "TEST_ONLY"},
            "siteIdenNo": "TEST_ONLY", "testOnly": True, "testRunId": self.run,
            "testEndpoint": self.name, "testCase": case,
            "e2ePrivateMarker": f"private-{self.run}-{self.name}-{case}",
            "packetData": {"checks": []} if self.checks else {"packetDataArray": []},
        }, sort_keys=True, separators=(",", ":")).encode()

    def send(self, wire, case, auth="valid", compressed=False, no_id=False):
        # Low traffic only; no throughput or 429 stress test.
        time.sleep(0.3)
        now = int(time.time())
        timestamp = str(now - 7200 if auth == "stale" else now)
        if auth == "bad_timestamp":
            timestamp = "not-a-timestamp"
        signed = wire + b" " if auth == "tampered_body" else wire
        signature = "sha256=" + hmac.new(
            self.secret.encode(), timestamp.encode() + b"\n" + signed, hashlib.sha256).hexdigest()
        if auth == "bad_signature":
            signature = "sha256=" + "0" * 64
        message_id = f"{self.run}-{self.name}-{case}"
        headers = {"Content-Type": "application/octet-stream" if compressed else "application/json",
                   "X-AC-Key": "wrong-key-for-e2e" if auth == "bad_key" else "anyconnector-v1",
                   "X-AC-Timestamp": timestamp, "X-AC-Signature": signature}
        if not no_id:
            headers["X-AC-ID"] = message_id
        if compressed:
            headers["Content-Encoding"] = "gzip"
        if auth in ("partner", "bad_partner", "empty_partner"):
            headers = {key: value for key, value in headers.items()
                       if key not in ("X-AC-Key", "X-AC-Timestamp", "X-AC-Signature")}
            headers["X-Partner-Key"] = ("wrong-partner-key-for-e2e" if auth == "bad_partner"
                                        else "" if auth == "empty_partner" else self.secret)
        elif auth == "mixed_auth":
            headers["X-Partner-Key"] = self.secret
        if auth == "missing_headers":
            headers = {key: value for key, value in headers.items() if not key.startswith("X-AC-")}
        req = urllib.request.Request(self.url, data=wire, method="POST", headers=headers)
        try:
            res = urllib.request.build_opener(NoRedirect()).open(req, timeout=20)
        except urllib.error.HTTPError as error:
            res = error
        except Exception as error:
            raise ValidationError(f"HTTP transport failed: {type(error).__name__}") from None
        self.sent += 1
        with res:
            data = res.read(4096)
            status, received = res.code, res.headers.get("Date")
        require(self.secret.encode() not in data and signature.encode() not in data,
                "Response contains credential material; content suppressed")
        try:
            parsed = json.loads(data)
        except ValueError:
            raise ValidationError(f"Non-JSON HTTP response: {status}") from None
        safe = {key: parsed[key] for key in ("error", "message", "status", "reason", "s3Key", "receiptId", "messageId", "warning")
                if isinstance(parsed, dict) and isinstance(parsed.get(key), str)}
        signed_epoch = int(timestamp) if timestamp.isdigit() else now
        day = datetime.fromtimestamp(signed_epoch, timezone.utc).strftime("%Y-%m-%d")
        if (not self.checks or auth in ("partner", "bad_partner", "empty_partner")) and received:
            day = parsedate_to_datetime(received).astimezone(timezone.utc).strftime("%Y-%m-%d")
        return {"http_status": status, "body": safe}, day, message_id

    def key_for(self, wire, plain, day, message_id, folder, reason, compressed, no_id):
        if self.checks:
            ident = hashlib.sha256(wire).hexdigest() if no_id else message_id
            prefix = (f"raw/landing/quarantine/anyconnector/checks/{reason}/brand={self.brand}/"
                      if reason else f"raw/landing/{self.brand}/")
            key = f"{prefix}{day}/{ident}.json"
        else:
            ident = hashlib.sha256(plain).hexdigest()
            prefix = (f"raw/landing/quarantine/anyconnector/operational/{reason}/"
                      if reason else f"raw/landing/{self.brand}/operational/{folder}/")
            key = f"{prefix}received_date={day}/{ident}.json"
        return key + (".gz" if compressed else ""), ident

    def head(self, key, missing_ok=False):
        return aws(self.profile, "s3api", "head-object", "--bucket", BUCKET,
                   "--key", key, "--expected-bucket-owner", ACCOUNT, missing_ok=missing_ok)

    def assert_absent(self, key):
        require(self.head(key, missing_ok=True) is None, "Rejected request created an unexpected object")

    def auth_case(self, mode, status, error):
        wire = self.packet(mode)
        response, day, message = self.send(wire, mode, auth=mode)
        require(response["http_status"] == status and response["body"].get("error") == error,
                f"Authentication case {mode} returned {response}")
        # Valid business envelope: if wrongly authenticated, its only expected destination is landing.
        key, _ = self.key_for(wire, wire, day, message, "inventory", None, False, mode == "missing_headers")
        self.assert_absent(key)
        self.cases.append({"case": mode, "passed": True, "response": response, "expected_object_absent": True})
        print(f"PASS {self.name}: {mode} (no landing object)", flush=True)

    def storage_case(self, case, packet_type=None, folder="inventory", reason=None,
                     client=None, compressed=False, malformed=False, bad_gzip=False, no_id=False,
                     auth="valid", unwrapped=False, invalid_checks=False, explicit_type=False):
        plain = self.packet(case, packet_type=packet_type, client=client)
        if unwrapped:
            packet = json.loads(plain)
            packet.pop("packetData")
            packet.pop("schemaInfo")
            if not explicit_type:
                packet.pop("packetType")
            packet["checks"] = "not-an-array" if invalid_checks else []
            plain = json.dumps(packet, sort_keys=True, separators=(",", ":")).encode()
        if malformed:
            plain = plain[:-1]
        wire = gzip.compress(plain, mtime=0) if compressed else plain
        if bad_gzip:
            wire = b"\x1f\x8b" + f"invalid-gzip-{self.run}-{self.name}-{case}".encode()
            plain = wire  # Unreadable gzip receipts hash original wire bytes.
            compressed = True
        response, day, message = self.send(wire, case, auth=auth, compressed=compressed, no_id=no_id)
        status = "quarantined" if reason else ("ok" if self.checks else "stored")
        require(response["http_status"] == 200 and response["body"].get("status") == status,
                f"Storage case {case} returned {response}")
        require(response["body"].get("reason") == reason, "Wrong quarantine reason")
        key, ident = self.key_for(wire, plain, day, message, folder, reason, compressed, no_id)
        require((response["body"].get("s3Key") == key if self.checks else response["body"].get("receiptId") == ident),
                "Wrong receipt or destination")
        # Record acknowledged object even if a later read/check fails.
        self.objects.append({"key": key, "case": case, "brand": self.brand, "quarantine": bool(reason)})
        path = self.output / f"{case}.wire"
        stored = aws(self.profile, "s3api", "get-object", "--bucket", BUCKET, "--key", key,
                     "--expected-bucket-owner", ACCOUNT, str(path))
        require(path.read_bytes() == wire, "Stored bytes differ from signed request")
        require(stored.get("ContentType") == "application/json", "Unexpected stored content type")
        require(stored.get("ContentEncoding") == ("gzip" if compressed else None), "Wrong encoding metadata")
        metadata = stored.get("Metadata", {})
        require(metadata.get("brand") == self.brand and metadata.get("reason") == reason, "Wrong object brand/reason metadata")
        if self.checks:
            require(metadata.get("body-sha256") == hashlib.sha256(wire).hexdigest(), "Wrong checksum metadata")
            require(metadata.get("auth-method") == ("partner-key" if auth == "partner" else "hmac-sha256"),
                    "Wrong authentication method metadata")
            require(("auth-timestamp" in metadata) == (auth != "partner"), "Wrong authentication timestamp metadata")
        elif not malformed and not bad_gzip:
            require(metadata.get("packet-type") == (packet_type or "INVENTORY"), "Wrong packet-type metadata")
            require(metadata.get("client-name") == (client or self.client), "Wrong client metadata")
        if malformed or bad_gzip:
            require(metadata.get("detail") == ("bad_gzip" if bad_gzip else "not_json"), "Wrong invalid-payload detail")
        if compressed and not bad_gzip:
            require(gzip.decompress(path.read_bytes()) == plain, "Gzip content did not survive transport")
        require(bool(stored.get("VersionId")), "Expected versioned storage")
        duplicate, dup_day, _ = self.send(wire, case, auth=auth, compressed=compressed, no_id=no_id)
        require(dup_day == day, "Test crossed UTC midnight; deduplication is date-scoped")
        require(duplicate["http_status"] == 200 and duplicate["body"].get("status") == "duplicate", "Retry was not deduplicated")
        after = self.head(key)
        require(all(stored.get(field) == after.get(field) for field in ("VersionId", "ETag", "LastModified", "Metadata")),
                "Duplicate retry changed original object")
        self.objects[-1]["version_id"] = stored.get("VersionId")
        self.cases.append({"case": case, "passed": True, "authentication": "partner-key" if auth == "partner" else "hmac", "response": response,
                           "s3_key": key, "wire_sha256": hashlib.sha256(wire).hexdigest(),
                           "bytes": len(wire), "exact_bytes_match": True, "metadata_matches": True,
                           "duplicate_preserves_object_version": True})
        print(f"PASS {self.name}: {case} (S3 bytes, metadata, duplicate)", flush=True)

    def run_all(self):
        try:
            for mode, status, error in [
                ("bad_signature", 401, "bad signature"), ("missing_headers", 400, "missing auth headers"),
                ("bad_key", 401, "bad key id"), ("stale", 401, "stale timestamp"),
                ("bad_timestamp", 400, "bad timestamp"), ("tampered_body", 401, "bad signature"),
                ("bad_partner", 401, "bad partner key"), ("empty_partner", 401, "bad partner key"),
                ("mixed_auth", 400, "ambiguous auth headers"),
            ]:
                self.auth_case(mode, status, error)
            if self.checks:
                self.storage_case("checks_json")
                self.storage_case("checks_gzip", compressed=True, client="MOOYAH_BURGER")
                self.storage_case("checks_hash_id", no_id=True)
                self.storage_case("partner_wrapped", auth="partner")
                self.storage_case("partner_unwrapped", auth="partner", unwrapped=True, no_id=True)
                self.storage_case("partner_unwrapped_gzip", auth="partner", unwrapped=True,
                                  compressed=True, no_id=True)
                self.storage_case("hmac_unwrapped", unwrapped=True)
                self.storage_case("invalid_checks_shape", auth="partner", unwrapped=True,
                                  invalid_checks=True, reason="invalid_payload")
                self.storage_case("explicit_wrong_type", auth="partner", unwrapped=True,
                                  explicit_type=True, packet_type="INVENTORY", reason="unknown_packet_type")
            else:
                for packet, folder in FOLDERS.items():
                    self.storage_case(folder, packet_type=packet, folder=folder, auth="partner")
                self.storage_case("inventory_gzip", compressed=True, auth="partner",
                                  client="MOOYAH_BURGER" if self.brand == "mooyah" else self.client)
                self.storage_case("legacy_hmac_inventory")
                self.storage_case("legacy_hmac_credit_memo", packet_type="CREDIT_MEMO", folder="credit_memos")
                self.storage_case("legacy_hmac_gzip", compressed=True)
                self.storage_case("unconfigured_client", auth="partner", client="TEMP", reason="brand_mismatch")
            self.storage_case("unknown_packet", auth="partner", packet_type="SMOKE_TEST", reason="unknown_packet_type")
            self.storage_case("wrong_dataset", auth="partner", packet_type="INVENTORY" if self.checks else "POSTRANS",
                              reason="unknown_packet_type")
            self.storage_case("wrong_brand", auth="partner", client="RUSTYTACO" if self.brand == "mooyah" else "MOOYAH",
                              reason="brand_mismatch")
            self.storage_case("malformed_json", auth="partner", malformed=True, reason="invalid_payload")
            self.storage_case("malformed_gzip", auth="partner", bad_gzip=True, reason="invalid_payload")
        except Exception as error:
            message = str(error) if isinstance(error, ValidationError) else type(error).__name__
            self.cases.append({"passed": False, "error": message})
            print(f"FAIL {self.name}: {message}", flush=True)
        return {"endpoint": self.name, "url": self.url, "requests": self.sent,
                "passed": all(case["passed"] for case in self.cases), "cases": self.cases,
                "objects": self.objects}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-live", action="store_true", help="Required: sends requests and retains marked S3 test objects")
    parser.add_argument("--secret-env", type=Path, required=True)
    parser.add_argument("--profile", default="dev")
    parser.add_argument("--endpoint", action="append", choices=[item[0] for item in ENDPOINTS],
                        help="Limit a follow-up run to selected endpoints; default is all four")
    args = parser.parse_args()
    if not args.run_live:
        parser.error("--run-live is required; no requests sent")
    started = time.time()
    run = "e2e-" + uuid.uuid4().hex
    output = Path(tempfile.mkdtemp(prefix="anyconnector-e2e-"))
    print(f"RUN_ID={run}\nREPORT_DIR={output}", flush=True)
    verified = preflight(args.profile)
    secret = load_secret(args.secret_env)
    selected = [item for item in ENDPOINTS if not args.endpoint or item[0] in args.endpoint]
    runners = [EndpointTest(item, secret, args.profile, run, output) for item in selected]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda runner: runner.run_all(), runners))
    report = {"run_id": run, "started_at_utc": datetime.fromtimestamp(started, timezone.utc).isoformat(),
              "finished_at_utc": datetime.now(timezone.utc).isoformat(), "preflight": verified,
              "scope": "Synthetic HTTP-to-S3 intake using vendor-documented shapes, static partner keys and HMAC; empty records; no downstream analytics or throughput test",
              "passed": all(result["passed"] for result in results), "results": results}
    report["summary"] = {"cases_passed": sum(sum(c["passed"] for c in r["cases"]) for r in results),
                         "cases_failed": sum(sum(not c["passed"] for c in r["cases"]) for r in results),
                         "http_requests": sum(r["requests"] for r in results),
                         "test_objects_retained": sum(len(r["objects"]) for r in results)}
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    # Only the synthetic payloads, response metadata and manifest are persisted.
    # Neither signing values nor request headers are written to disk.
    print(json.dumps({"passed": report["passed"], **report["summary"], "report": str(output / "report.json")}))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
