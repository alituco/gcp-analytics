#!/usr/bin/env python3
"""Copy an audited preview catalogue into pristine production catalogue tables.

Defaults to read-only validation. --apply streams PostgreSQL CSV through private
temporary files, preserving IDs and exact text, then publishes all three tables
in one transaction. No AWS resources, credentials, stores or financial data are
modified. Credentials are retrieved privately and never written to disk/output.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
from urllib.parse import unquote, urlparse

ACCOUNT = "377790490017"
REGION = "us-west-1"
FUNCTION = "rusty_serving_sync_neondb"
PROJECT = "curly-fog-55767468"
PREVIEW_BRANCH = "br-late-sunset-adei9nbi"
PREVIEW_ENDPOINT = "ep-tiny-wave-adujco3r"
PRODUCTION_ENDPOINT = "ep-patient-haze-ad4bd8tz"
NEON_SUFFIX = ".c-2.us-east-1.aws.neon.tech"
BRANDS = {"dunn_brothers", "rusty_taco"}
TABLES = {
    "item_catalog": (
        "id,brand_key,store_id,pos_item_id,exact_name,first_seen,last_seen,observed_days,updated_at", "id"),
    "item_catalog_observations": ("catalog_id,business_date", "catalog_id,business_date"),
    "item_catalog_sync_state": (
        "brand_key,revision,pending_dates,window_start,window_end,last_success_at,last_attempt_at,last_error,updated_at",
        "brand_key"),
}


class GuardError(RuntimeError):
    """A controlled diagnostic that never contains credentials or row text."""


def _command(args, *, json_result=False):
    result = subprocess.run(args, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise GuardError("Credential/resource lookup failed; no credentials were printed")
    return json.loads(result.stdout) if json_result else result.stdout.strip()


def _validate_url(value, endpoint):
    parsed = urlparse(value)
    allowed = {endpoint + NEON_SUFFIX, endpoint + "-pooler" + NEON_SUFFIX}
    if (parsed.scheme not in ("postgres", "postgresql") or parsed.hostname not in allowed
            or parsed.path != "/neondb" or unquote(parsed.username or "") != "neondb_owner"
            or parsed.port not in (None, 5432) or not parsed.password):
        raise GuardError("Unexpected database endpoint, database or role")
    return parsed


def connection_urls(profile):
    aws = ["aws", "--profile", profile, "--region", REGION]
    identity = _command(aws + ["sts", "get-caller-identity", "--output", "json"], json_result=True)
    if identity.get("Account") != ACCOUNT:
        raise GuardError("Unexpected AWS account")
    config = _command(aws + ["lambda", "get-function-configuration", "--function-name", FUNCTION,
                             "--output", "json"], json_result=True)
    expected_arn = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}"
    if config.get("FunctionArn") != expected_arn:
        raise GuardError("Unexpected existing Lambda identity")
    target = config.get("Environment", {}).get("Variables", {}).get("DATABASE_URL", "")
    source = _command(["neon", "connection-string", PREVIEW_BRANCH, "--project-id", PROJECT,
                       "--database-name", "neondb", "--role-name", "neondb_owner"])
    _validate_url(source, PREVIEW_ENDPOINT)
    _validate_url(target, PRODUCTION_ENDPOINT)
    return source, target


def connect(url, endpoint):
    import pg8000
    parsed = _validate_url(url, endpoint)
    return pg8000.connect(
        user=unquote(parsed.username), password=unquote(parsed.password),
        host=parsed.hostname, port=parsed.port or 5432, database="neondb",
        ssl_context=ssl.create_default_context(), timeout=30,
    )


def _configure(cursor, *, read_only):
    cursor.execute("SET TRANSACTION ISOLATION LEVEL " + ("REPEATABLE READ READ ONLY" if read_only else "READ COMMITTED"))
    cursor.execute(
        "SELECT set_config('TimeZone','UTC',true),set_config('DateStyle','ISO, YMD',true),"
        "set_config('statement_timeout','15min',true),set_config('lock_timeout','5s',true)"
    )


def _state(cursor):
    cursor.execute(
        "SELECT brand_key,revision,pending_dates,window_start,window_end,last_success_at,last_attempt_at,last_error "
        "FROM serving.item_catalog_sync_state ORDER BY brand_key"
    )
    rows = [tuple(row) for row in cursor.fetchall()]
    if {row[0] for row in rows} != BRANDS or len(rows) != 2:
        raise GuardError("Both expected catalogue state rows must exist")
    return rows


def _json(value):
    return json.loads(value) if isinstance(value, str) else value


def assert_source_ready(cursor):
    for brand, revision, pending, start, end, success, attempt, error in _state(cursor):
        if (revision < 1 or _json(pending) != {} or start is None or end is None
                or start > end or success is None or attempt is None or error is not None):
            raise GuardError(f"Source catalogue is not fully published and ready: {brand}")


def assert_target_pristine(cursor, *, lock):
    if lock:
        # Workers lock the state first. A worker that has already registered
        # work is rejected by the revision/pristine check below, even while its
        # Athena extraction runs outside this table lock.
        cursor.execute(
            "LOCK TABLE serving.item_catalog_sync_state,serving.item_catalog,"
            "serving.item_catalog_observations IN ACCESS EXCLUSIVE MODE"
        )
    cursor.execute("SELECT EXISTS(SELECT 1 FROM serving.item_catalog),EXISTS(SELECT 1 FROM serving.item_catalog_observations)")
    if any(cursor.fetchone()):
        raise GuardError("Target catalogue/observations are not empty; refusing overwrite")
    for brand, revision, pending, start, end, success, attempt, error in _state(cursor):
        if (revision != 0 or _json(pending) != {}
                or any(value is not None for value in (start, end, success, attempt, error))):
            raise GuardError(f"Target catalogue state is not pristine: {brand}")


def assert_store_mapping(source, target, *, lock=False):
    source.execute(
        "SELECT DISTINCT c.store_id,c.brand_key,s.store_key FROM serving.item_catalog c "
        "LEFT JOIN public.stores s ON s.id=c.store_id AND s.brand_key=c.brand_key"
    )
    required = [tuple(row) for row in source.fetchall()]
    target.execute("SELECT id,brand_key,store_key FROM public.stores WHERE id=ANY(%s::bigint[])" + (" FOR SHARE" if lock else ""),
                   ([row[0] for row in required],))
    actual = {row[0]: (row[1], row[2]) for row in target.fetchall()}
    for store_id, brand, source_key in required:
        actual_brand, target_key = actual.get(store_id, (None, None))
        if (brand != actual_brand or source_key is None or target_key is None
                or not str(source_key).isascii() or not str(source_key).isdigit()
                or not str(target_key).isascii() or not str(target_key).isdigit()
                or int(source_key) != int(target_key)):
            raise GuardError("Referenced store ID/brand/external-number mapping differs between databases")
    return len(required)


def validate_catalog(cursor):
    cursor.execute(
        "WITH actual AS (SELECT catalog_id,min(business_date) AS first_seen,max(business_date) AS last_seen,"
        "count(*) AS observed_days FROM serving.item_catalog_observations GROUP BY catalog_id) "
        "SELECT c.id FROM serving.item_catalog c LEFT JOIN actual a ON a.catalog_id=c.id "
        "WHERE c.first_seen IS DISTINCT FROM a.first_seen OR c.last_seen IS DISTINCT FROM a.last_seen "
        "OR c.observed_days IS DISTINCT FROM COALESCE(a.observed_days,0) LIMIT 1"
    )
    if cursor.fetchone() is not None:
        raise GuardError("Catalogue summaries do not match daily observations")
    cursor.execute(
        "SELECT brand_key,count(*),count(*) FILTER(WHERE observed_days>0),COALESCE(sum(observed_days),0),"
        "min(first_seen),max(last_seen) FROM serving.item_catalog GROUP BY brand_key ORDER BY brand_key"
    )
    result = {}
    for brand, identities, active, observations, first, last in cursor.fetchall():
        if brand not in BRANDS or identities < 1 or active < 1:
            raise GuardError("Source/target catalogue must contain observed identities for both expected brands")
        result[brand] = {
            "identities": int(identities), "activeIdentities": int(active), "observations": int(observations),
            "firstSeen": first.isoformat(), "lastSeen": last.isoformat(),
        }
    if set(result) != BRANDS:
        raise GuardError("Source/target catalogue must contain both expected brands")
    return result


class HashingWriter:
    def __init__(self, stream=None):
        self.stream, self.hash, self.size = stream, hashlib.sha256(), 0
    def write(self, data):
        self.hash.update(data)
        self.size += len(data)
        if self.stream is not None:
            return self.stream.write(data)
        return len(data)
    def hexdigest(self):
        return self.hash.hexdigest()


def _copy_out(cursor, table, stream):
    columns, order = TABLES[table]
    cursor.execute(f"COPY (SELECT {columns} FROM serving.{table} ORDER BY {order}) TO STDOUT WITH (FORMAT CSV)", stream=stream)


def bootstrap_copy(source_connection, target_connection, *, apply=False):
    """Return non-secret counts; callers own connection setup and cleanup."""
    source, target = source_connection.cursor(), target_connection.cursor()
    _configure(source, read_only=True)
    _configure(target, read_only=not apply)
    assert_source_ready(source)
    expected = validate_catalog(source)
    assert_target_pristine(target, lock=False)
    stores = assert_store_mapping(source, target)
    if not apply:
        return {"applied": False, "validated": True, "referencedStores": stores, "counts": expected}
    with tempfile.TemporaryDirectory(prefix="item-catalog-bootstrap-") as directory:
        digests = {}
        for table in TABLES:
            path = Path(directory) / f"{table}.csv"
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as output:
                hashed = HashingWriter(output)
                _copy_out(source, table, hashed)
                digests[table] = hashed.hexdigest()
        # Begin a fresh target transaction after export and acquire locks
        # before checking pristine state. READ COMMITTED sees registrations
        # that may have committed while this copy waited for the locks.
        target_connection.rollback()
        target = target_connection.cursor()
        _configure(target, read_only=False)
        assert_target_pristine(target, lock=True)
        assert_store_mapping(source, target, lock=True)
        target.execute("DELETE FROM serving.item_catalog_sync_state")
        for table, (columns, _) in TABLES.items():
            with (Path(directory) / f"{table}.csv").open("rb") as content:
                target.execute(f"COPY serving.{table}({columns}) FROM STDIN WITH (FORMAT CSV)", stream=content)
        assert_source_ready(target)
        if validate_catalog(target) != expected:
            raise GuardError("Target catalogue counts differ after COPY")
        for table in TABLES:
            hashed = HashingWriter()
            _copy_out(target, table, hashed)
            if hashed.hexdigest() != digests[table]:
                raise GuardError(f"Target catalogue checksum differs after COPY: {table}")
        target.execute(
            "SELECT setval(pg_get_serial_sequence('serving.item_catalog','id'),(SELECT max(id) FROM serving.item_catalog),true)"
        )
        target_connection.commit()
    return {"applied": True, "validated": True, "referencedStores": stores, "counts": expected,
            "sha256": digests}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="dev")
    parser.add_argument("--apply", action="store_true", help="Publish the guarded copy; default is read-only validation")
    args = parser.parse_args()
    source = target = None
    try:
        source_url, target_url = connection_urls(args.profile)
        source = connect(source_url, PREVIEW_ENDPOINT)
        target = connect(target_url, PRODUCTION_ENDPOINT)
        print(json.dumps(bootstrap_copy(source, target, apply=args.apply), sort_keys=True))
        return 0
    except GuardError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1
    except Exception as exc:
        print(json.dumps({"ok": False, "errorType": type(exc).__name__,
                          "error": "Copy did not complete. Inspect target state before retrying; credentials were not printed."}))
        return 1
    finally:
        for connection in (source, target):
            if connection is not None:
                try:
                    connection.rollback()
                except Exception:
                    pass
                try:
                    connection.close()
                except Exception:
                    pass


if __name__ == "__main__":
    raise SystemExit(main())
