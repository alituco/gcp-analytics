#!/usr/bin/env python3
"""
Host-side service for Rusty Taco, Dunn Brothers, and Mooyah Plum ingestion.

Endpoints:
  GET  /healthz
  POST /rusty_plum_daily_sales_report
  POST /rusty_plum_hourly_sales_report
  POST /rusty_plum_daily_flash_report
  POST /rusty_plum_daily_labor_report
  POST /toast_daily_metrics
  POST /mooyah_plum_daily_sales_report
  POST /dunn_plum_daily_sales_report
  POST /dunn_plum_hourly_sales_report
  POST /dunn_plum_item_mix_report
  POST /dunn_plum_store_item_mix_reports
  POST /dunn_plum_daily_labor_report
"""

from __future__ import annotations

import importlib.util
import ipaddress
import json
import os
import re
import signal
import shlex
import subprocess
import sys
import threading
import csv
import tempfile
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict
from uuid import UUID

SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from fetch_toast_daily_metrics import (
    LEGACY_TOAST_STORE,
    TOAST_STORES,
    ToastBrowserError,
    ToastBrowserWorker,
    toast_store_key,
)
from ezcater_browser_host import browser_host, handle_browser_request

HELPER_SCRIPT = SCRIPT_DIR / "plumpos_get_session_chrome.py"
SALES_SCRIPT = SCRIPT_DIR / "fetch_daily_sales.py"
HOURLY_ENDPOINT = "/rusty_plum_hourly_sales_report"
DUNN_HOURLY_ENDPOINT = "/dunn_plum_hourly_sales_report"
HOURLY_ENDPOINTS = {HOURLY_ENDPOINT, DUNN_HOURLY_ENDPOINT}
LABOR_SCRIPT = SCRIPT_DIR / "fetch_daily_labor.py"
DUNN_ITEM_MIX_SCRIPT = SCRIPT_DIR / "fetch_dunn_item_mix.py"
DUNN_SALES_SCRIPT = SCRIPT_DIR / "backfill_dunn_daily_sales.py"
DUNN_LABOR_SCRIPT = SCRIPT_DIR / "fetch_dunn_daily_labor.py"
TOAST_METRICS_SCRIPT = SCRIPT_DIR / "fetch_toast_daily_metrics.py"
COOKIES_FILE = SCRAPER_ROOT / "data" / "cookies.json"
HEADERS_FILE = SCRAPER_ROOT / "data" / "headers.json"
STORE_MAPPING_FILE = SCRAPER_ROOT / "data" / "plum_store_mapping.json"
MOOYAH_SALES_SCRIPT = SCRIPT_DIR / "fetch_mooyah_daily_sales.py"
MOOYAH_MAPPING_FILE = SCRAPER_ROOT / "data" / "mooyah_sales_store_mapping.json"
MOOYAH_SESSION_DIR = SCRAPER_ROOT / "data" / "mooyah_session"
DUNN_SESSION_DIR = SCRAPER_ROOT / "data" / "dunn_session"
DUNN_COOKIES_FILE = DUNN_SESSION_DIR / "cookies.json"
DUNN_HEADERS_FILE = DUNN_SESSION_DIR / "headers.json"
DUNN_INVENTORY_FILE = SCRAPER_ROOT / "data" / "dunn_sspk_inventory.csv"
DUNN_RUN_ROOT = Path(
    os.getenv(
        "DUNN_PLUM_RUN_DIR",
        str(SCRAPER_ROOT / "data" / "dunn_daily_runs"),
    )
)

HOST = os.getenv("PLUM_HOST_SERVICE_BIND", "127.0.0.1")
PORT = int(os.getenv("PLUM_HOST_SERVICE_PORT", "8787"))
TIMEOUT_SEC = int(os.getenv("PLUM_HOST_SERVICE_TIMEOUT_SEC", "600"))
SALES_TIMEOUT_SEC = int(os.getenv("PLUM_HOST_SERVICE_SALES_TIMEOUT_SEC", "600"))
TOAST_TIMEOUT_SEC = int(os.getenv("TOAST_HOST_SERVICE_TIMEOUT_SEC", "600"))
QUEUE_WAIT_TIMEOUT_SEC = int(
    os.getenv("PLUM_HOST_SERVICE_QUEUE_WAIT_TIMEOUT_SEC", "600")
)
ORG = os.getenv("PLUM_SESSION_ORG", "rusty")
WINDOW_WIDTH = int(os.getenv("PLUM_SESSION_WINDOW_WIDTH", "1400"))
WINDOW_HEIGHT = int(os.getenv("PLUM_SESSION_WINDOW_HEIGHT", "900"))
SESSION_HEADFUL = os.getenv("PLUM_SESSION_HEADFUL", "1").strip().lower() not in {
    "0",
    "false",
    "no",
}
TOAST_SESSION_HEADFUL = os.getenv(
    "TOAST_SESSION_HEADFUL", "1" if SESSION_HEADFUL else "0"
).strip().lower() not in {"0", "false", "no"}
TOAST_PROFILE_DIR = Path(
    os.getenv(
        "TOAST_CHROME_PROFILE_DIR",
        str(Path.home() / "chrome-profiles" / "toast"),
    )
).expanduser()
SELENIUMBASE_DOWNLOADS_DIR = Path.cwd() / "downloaded_files"
_seleniumbase_drivers_spec = importlib.util.find_spec("seleniumbase.drivers")
SELENIUMBASE_DRIVERS_DIR = (
    Path(next(iter(_seleniumbase_drivers_spec.submodule_search_locations)))
    if _seleniumbase_drivers_spec
    and _seleniumbase_drivers_spec.submodule_search_locations
    else None
)
# A worker starts its browser lazily. The host queue still serializes requests,
# but no login state can flow from one store's browser to another.
_toast_workers = {
    key: ToastBrowserWorker(TOAST_PROFILE_DIR, headful=TOAST_SESSION_HEADFUL, store_key=key)
    for key in TOAST_STORES
}
RUN_SESSION_HELPER = os.getenv("PLUM_RUN_SESSION_HELPER", "0").strip().lower() not in {
    "0",
    "false",
    "no",
}
# Default to full cookie jar for reliability. Plum auth can depend on
# companion cookies beyond JSESSIONID for some org/store combinations.
SALES_FULL_COOKIE_JAR = os.getenv("PLUM_SALES_FULL_COOKIE_JAR", "1").strip().lower() not in {
    "0",
    "false",
    "no",
}
SALES_SEND_CSRF_HEADERS = os.getenv("PLUM_SALES_SEND_CSRF_HEADERS", "0").strip().lower() not in {
    "0",
    "false",
    "no",
}
SALES_DEBUG = os.getenv("PLUM_SALES_DEBUG", "0").strip().lower() not in {
    "0",
    "false",
    "no",
}
STREAM_CHILD_LOGS = os.getenv("PLUM_HOST_SERVICE_STREAM_CHILD_LOGS", "1").strip().lower() not in {
    "0",
    "false",
    "no",
}
SALES_REPORT_SOURCE = os.getenv("PLUM_SALES_REPORT_SOURCE", "auto").strip().lower()
SALES_HOST = os.getenv("PLUM_SALES_HOST", "").strip()
# Auto-launch browser session by default when needed for report calls.
SALES_AUTO_LAUNCH_SESSION = os.getenv("PLUM_SALES_AUTO_LAUNCH_SESSION", "1").strip().lower() not in {
    "0",
    "false",
    "no",
}
SALES_REFRESH_ON_401 = os.getenv("PLUM_SALES_REFRESH_ON_401", "1").strip().lower() not in {
    "0",
    "false",
    "no",
}
SALES_FAIL_ON_ALL_401 = os.getenv("PLUM_SALES_FAIL_ON_ALL_401", "0").strip().lower() not in {
    "0",
    "false",
    "no",
}

DEPENDENCY_FILES: Dict[str, Path] = {
    "sessionHelper": HELPER_SCRIPT,
    "rustySalesScript": SALES_SCRIPT,
    "hourlySalesScript": SCRIPT_DIR / "fetch_plum_hourly_sales.py",
    "rustyLaborScript": LABOR_SCRIPT,
    "mooyahSalesScript": MOOYAH_SALES_SCRIPT,
    "dunnSalesScript": DUNN_SALES_SCRIPT,
    "dunnItemMixScript": DUNN_ITEM_MIX_SCRIPT,
    "dunnLaborScript": DUNN_LABOR_SCRIPT,
    "toastMetricsScript": TOAST_METRICS_SCRIPT,
    "rustyStoreMapping": STORE_MAPPING_FILE,
    "dunnStoreInventory": DUNN_INVENTORY_FILE,
}

ENDPOINT_DEPENDENCIES: Dict[str, tuple[str, ...]] = {
    HOURLY_ENDPOINT: (
        "sessionHelper", "hourlySalesScript", "rustySalesScript", "mooyahSalesScript", "rustyStoreMapping",
    ),
    DUNN_HOURLY_ENDPOINT: (
        "sessionHelper", "hourlySalesScript", "rustySalesScript", "mooyahSalesScript",
        "dunnSalesScript", "dunnStoreInventory",
    ),
    "/rusty_plum_daily_sales_report": (
        "sessionHelper",
        "rustySalesScript",
        "rustyStoreMapping",
    ),
    "/rusty_plum_daily_flash_report": (
        "sessionHelper",
        "rustySalesScript",
        "rustyStoreMapping",
    ),
    "/rusty_plum_daily_labor_report": (
        "sessionHelper",
        "rustyLaborScript",
        "rustyStoreMapping",
    ),
    "/toast_daily_metrics": (
        "toastMetricsScript",
        "toastDownloadsWritable",
        "toastDriverCacheWritable",
    ),
    "/mooyah_plum_daily_sales_report": ("sessionHelper", "mooyahSalesScript"),
    "/dunn_plum_item_mix_report": ("sessionHelper", "dunnItemMixScript"),
    "/dunn_plum_store_item_mix_reports": ("sessionHelper", "dunnItemMixScript"),
    "/dunn_plum_daily_sales_report": (
        "sessionHelper",
        "dunnSalesScript",
        "dunnStoreInventory",
    ),
    "/dunn_plum_daily_labor_report": (
        "sessionHelper",
        "dunnLaborScript",
        "dunnStoreInventory",
    ),
}


def _dependency_status() -> Dict[str, bool]:
    status = {name: path.is_file() for name, path in DEPENDENCY_FILES.items()}
    status["toastDownloadsWritable"] = _toast_downloads_writable()
    status["toastDriverCacheWritable"] = _toast_driver_cache_writable()
    return status


def _toast_downloads_writable() -> bool:
    return SELENIUMBASE_DOWNLOADS_DIR.is_dir() and os.access(
        SELENIUMBASE_DOWNLOADS_DIR,
        os.W_OK | os.X_OK,
    )


def _toast_driver_cache_writable() -> bool:
    if not SELENIUMBASE_DRIVERS_DIR or not SELENIUMBASE_DRIVERS_DIR.is_dir():
        return False
    if not os.access(SELENIUMBASE_DRIVERS_DIR, os.W_OK | os.X_OK):
        return False
    uc_driver_paths = (
        SELENIUMBASE_DRIVERS_DIR / "uc_driver",
        SELENIUMBASE_DRIVERS_DIR / "uc_driver.exe",
    )
    return all(
        not path.exists() or os.access(path, os.W_OK | os.X_OK)
        for path in uc_driver_paths
    )


def _missing_endpoint_dependencies(endpoint_path: str) -> list[str]:
    status = _dependency_status()
    return [
        name
        for name in ENDPOINT_DEPENDENCIES.get(endpoint_path, ())
        if not status[name]
    ]


class HostQueueTimeoutError(TimeoutError):
    pass


class HostRequestQueue:
    """Serialize all browser-backed requests, with Rusty ahead of queued Dunn work."""

    def __init__(self) -> None:
        self._condition = threading.Condition()
        self._waiting: list[dict[str, Any]] = []
        self._active_label: str | None = None
        self._next_ticket = 1

    def acquire(self, *, label: str, priority: int, timeout_sec: float) -> Dict[str, Any]:
        enqueued_at = time.monotonic()
        deadline = enqueued_at + max(0.1, timeout_sec)
        with self._condition:
            ticket = self._next_ticket
            self._next_ticket += 1
            waiter: dict[str, Any] = {
                "ticket": ticket,
                "label": label,
                "priority": priority,
            }
            queued_ahead = len(self._waiting) + (1 if self._active_label else 0)
            self._waiting.append(waiter)

            while True:
                next_waiter = min(
                    self._waiting,
                    key=lambda item: (int(item["priority"]), int(item["ticket"])),
                )
                if self._active_label is None and next_waiter is waiter:
                    self._waiting.remove(waiter)
                    self._active_label = label
                    return {
                        "ticket": ticket,
                        "queuedAhead": queued_ahead,
                        "waitedSec": round(time.monotonic() - enqueued_at, 3),
                    }

                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    self._waiting.remove(waiter)
                    active_label = self._active_label or "none"
                    raise HostQueueTimeoutError(
                        f"queue wait timed out after {timeout_sec:.1f}s; "
                        f"active={active_label} label={label}"
                    )
                self._condition.wait(timeout=remaining)

    def release(self, *, label: str) -> None:
        with self._condition:
            if self._active_label != label:
                raise RuntimeError(
                    f"queue release mismatch: active={self._active_label} label={label}"
                )
            self._active_label = None
            self._condition.notify_all()


_request_queue = HostRequestQueue()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _load_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _stringify_cookie_header(cookies: Dict[str, Any]) -> str:
    parts: list[str] = []
    for key, value in cookies.items():
        if value is None:
            continue
        parts.append(f"{key}={value}")
    return "; ".join(parts)


def _load_auth_debug_payload(
    cookies_file: Path = COOKIES_FILE,
    headers_file: Path = HEADERS_FILE,
) -> Dict[str, Any]:
    cookies: Dict[str, Any] = {}
    headers: Dict[str, Any] = {}
    if cookies_file.exists():
        try:
            cookies = _load_json(cookies_file)
        except Exception:
            cookies = {}
    if headers_file.exists():
        try:
            headers = _load_json(headers_file)
        except Exception:
            headers = {}
    return {
        "cookies": cookies,
        "headers": headers,
        "rawCookiesText": _stringify_cookie_header(cookies),
    }


def _run_cmd(cmd: list[str], *, timeout_sec: int, label: str) -> None:
    print(f"[host-service] {label}: {shlex.join(cmd)}")
    child_env = os.environ.copy()
    # Python buffers stdout when it is piped. Force child logs through so a
    # stalled browser/session flow is visible in journald while it is running.
    child_env["PYTHONUNBUFFERED"] = "1"
    if STREAM_CHILD_LOGS:
        output_tail: deque[str] = deque(maxlen=80)
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            start_new_session=True,
            env=child_env,
        )

        def stream_output() -> None:
            if proc.stdout is None:
                return
            for line in proc.stdout:
                print(line, end="", flush=True)
                output_tail.append(line.rstrip())

        output_thread = threading.Thread(
            target=stream_output,
            name=f"{label}-output",
            daemon=True,
        )
        output_thread.start()
        try:
            return_code = proc.wait(timeout=timeout_sec)
        except subprocess.TimeoutExpired as exc:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait(timeout=5)
            output_thread.join(timeout=5)
            if proc.stdout is not None:
                proc.stdout.close()
            detail = "\n".join(output_tail)[-6000:]
            raise RuntimeError(
                f"{label} timed out after {timeout_sec}s"
                + (f"; output_tail={detail}" if detail else "")
            ) from exc

        output_thread.join(timeout=5)
        if proc.stdout is not None:
            proc.stdout.close()
        if return_code != 0:
            detail = "\n".join(output_tail)[-6000:]
            raise RuntimeError(
                f"{label} failed with exit code {return_code}"
                + (f"; output_tail={detail}" if detail else "")
            )
        return

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout_sec,
        env=child_env,
    )
    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        stdout = (proc.stdout or "").strip()
        detail = stderr or stdout or f"{label} failed with non-zero status"
        raise RuntimeError(detail[-1200:])


def _run_session_helper(
    org: str = ORG,
    cookies_file: Path = COOKIES_FILE,
    headers_file: Path = HEADERS_FILE,
) -> Dict[str, Any]:
    cmd = [
        sys.executable,
        str(HELPER_SCRIPT),
        "--org",
        org,
        "--window-width",
        str(WINDOW_WIDTH),
        "--window-height",
        str(WINDOW_HEIGHT),
        "--cookies-file",
        str(cookies_file),
        "--headers-file",
        str(headers_file),
    ]
    if SESSION_HEADFUL:
        cmd.insert(2, "--headful")
    _run_cmd(cmd, timeout_sec=TIMEOUT_SEC, label="session helper")

    if not cookies_file.exists() or not headers_file.exists():
        raise RuntimeError("cookies.json or headers.json not found after helper run")

    return {"generatedAt": _utc_now_iso()}


def _parse_busi_date(value: str) -> str:
    text = (value or "").strip()
    # Accept MM/DD/YYYY as-is.
    if len(text) == 10 and text[2] == "/" and text[5] == "/":
        return text
    # Accept YYYY-MM-DD and convert.
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        yyyy, mm, dd = text.split("-")
        return f"{mm}/{dd}/{yyyy}"
    raise ValueError("busi_date must be MM/DD/YYYY or YYYY-MM-DD")


def _parse_ymd_date(value: str) -> str:
    text = (value or "").strip()
    try:
        parsed = datetime.strptime(text, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("business_dates must contain YYYY-MM-DD values") from exc
    return parsed.strftime("%Y-%m-%d")


def _required_text(body: Dict[str, Any], key: str) -> str:
    value = body.get(key)
    text = str(value or "").strip()
    if not text:
        raise ValueError(f"missing {key}")
    return text


def _required_uuid(body: Dict[str, Any], key: str) -> str:
    text = _required_text(body, key)
    try:
        return str(UUID(text))
    except ValueError as exc:
        raise ValueError(f"{key} must be a UUID") from exc


def _run_toast_daily_metrics_fetch(
    *,
    business_dates: list[str],
    store_key: str,
    restaurant_guid: str,
    management_set_guid: str,
    restaurant_set_guid: str,
    report_group_id: str,
    report_location_token: str,
) -> Dict[str, Any]:
    return _toast_workers[toast_store_key(store_key)].fetch_metrics(
        business_dates=business_dates,
        store_key=store_key,
        restaurant_guid=restaurant_guid,
        management_set_guid=management_set_guid,
        restaurant_set_guid=restaurant_set_guid,
        report_group_id=report_group_id,
        report_location_token=report_location_token,
    )


def _normalize_store_id(value: Any) -> int | None:
    digits = "".join(ch for ch in str(value or "").strip() if ch.isdigit())
    if not digits:
        return None
    try:
        parsed = int(digits, 10)
    except ValueError:
        return None
    return parsed if parsed > 0 else None


def _parse_store_ids(value: Any) -> list[int] | None:
    if value is None:
        return None
    if isinstance(value, list):
        parts = value
    elif isinstance(value, str):
        parts = [s.strip() for s in value.split(",")]
    else:
        raise ValueError("store_ids must be an array of positive integers")

    out: set[int] = set()
    for part in parts:
        normalized = _normalize_store_id(part)
        if normalized is None:
            raise ValueError("store_ids must be an array of positive integers")
        out.add(normalized)
    return sorted(out)


def _store_id_to_sspk_map(*, require_unique: bool = False) -> Dict[int, int]:
    try:
        payload = _load_json(STORE_MAPPING_FILE)
    except Exception as exc:
        raise RuntimeError(f"failed to load store mapping: {exc}") from exc
    if not isinstance(payload, dict):
        raise RuntimeError("invalid store mapping format")

    out: Dict[int, int] = {}
    for rows in payload.values():
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            store_id_num = _normalize_store_id(row.get("store_id"))
            ss_pk_raw = row.get("ssPK")
            try:
                ss_pk = int(ss_pk_raw)
            except Exception:
                continue
            if store_id_num is None or ss_pk <= 0:
                continue
            if require_unique and (store_id_num in out or ss_pk in out.values()):
                raise RuntimeError("Ambiguous Rusty store mapping")
            out[store_id_num] = ss_pk
    return out


def _resolve_sspk_from_store_ids(store_ids: list[int]) -> list[int]:
    mapping = _store_id_to_sspk_map()
    resolved: list[int] = []
    missing: list[int] = []
    for store_id in store_ids:
        ss_pk = mapping.get(store_id)
        if ss_pk is None:
            missing.append(store_id)
            continue
        resolved.append(ss_pk)
    if missing:
        print(
            f"[host-service] warning: {len(missing)} requested store_ids were not mapped: {missing}"
        )
    return resolved


def _run_daily_sales_fetch(
    busi_date: str, report_source: str | None = None, store_ids: list[int] | None = None
) -> Dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="rusty-plum-") as tmp_dir:
        out_dir = Path(tmp_dir)
        auth_files_missing = (not COOKIES_FILE.exists()) or (not HEADERS_FILE.exists())
        auto_launch_session = SALES_AUTO_LAUNCH_SESSION or auth_files_missing
        cmd = [
            sys.executable,
            str(SALES_SCRIPT),
            "--busi-date",
            busi_date,
            "--org",
            ORG,
            "--cookies-file",
            str(COOKIES_FILE),
            "--headers-file",
            str(HEADERS_FILE),
            "--out-dir",
            str(out_dir),
        ]
        resolved_sspks: list[int] | None = None
        if store_ids is None:
            cmd.append("--all-from-store-mapping")
        else:
            resolved_sspks = _resolve_sspk_from_store_ids(store_ids)
            if not resolved_sspks:
                raise ValueError("store_ids resolved to empty mapped store set")
            cmd.extend(["--stores", ",".join(str(v) for v in resolved_sspks)])
        selected_source = report_source or SALES_REPORT_SOURCE
        if selected_source in {"auto", "weekly", "dashboard"}:
            cmd.extend(["--report-source", selected_source])
        if SALES_HOST:
            cmd.extend(["--host", SALES_HOST])
        if SALES_FULL_COOKIE_JAR:
            cmd.append("--full-cookie-jar")
        if SALES_SEND_CSRF_HEADERS:
            cmd.append("--send-csrf-headers")
        if auto_launch_session:
            cmd.append("--auto-launch-session")
        else:
            cmd.append("--no-auto-launch-session")
        if SESSION_HEADFUL:
            cmd.append("--session-headful")
        else:
            cmd.append("--no-session-headful")
        if SALES_REFRESH_ON_401:
            cmd.append("--refresh-on-401")
        else:
            cmd.append("--no-refresh-on-401")
        if SALES_DEBUG:
            cmd.append("--debug")
        if store_ids is not None:
            print(
                f"[host-service] filtering requested_store_ids={store_ids} resolved_sspk={resolved_sspks}"
            )
        _run_cmd(cmd, timeout_sec=SALES_TIMEOUT_SEC, label="daily sales fetch")

        csv_path = out_dir / busi_date.replace("/", "-") / "onefile.csv"
        if not csv_path.exists():
            raise RuntimeError(f"summary CSV not found: {csv_path}")

        rows: list[Dict[str, Any]] = []
        with csv_path.open("r", encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                rows.append(
                    {
                        "ssPK": row.get("ssPK", ""),
                        "store_id": row.get("store_id", ""),
                        "org": row.get("org", ""),
                        "busiDate": row.get("busiDate", busi_date),
                        "status_code": row.get("status_code", ""),
                        "host_used": row.get("host_used", ""),
                        "action_used": row.get("action_used", ""),
                        "url_used": row.get("url_used", ""),
                        "net_sales": row.get("net_sales", ""),
                        "gross_sales": row.get("gross_sales", ""),
                        "tax": row.get("tax", ""),
                        "trans_count": row.get("trans_count", ""),
                        "net_sales_source_field": row.get(
                            "net_sales_source_field", ""
                        ),
                    }
                )

        if SALES_FAIL_ON_ALL_401 and rows and all(str(r.get("status_code", "")) == "401" for r in rows):
            raise RuntimeError(
                "all store requests returned 401; session/cookies are not accepted for the dashboard endpoint"
            )

        payload = {
            "busiDate": busi_date,
            "stores": rows,
            "generatedAt": _utc_now_iso(),
        }
        payload.update(_load_auth_debug_payload())
        return payload


def _run_hourly_sales_fetch(pairs: list[dict]) -> dict:
    from fetch_plum_hourly_sales import RustyHourlyClient, SessionExpired, fetch_batch

    mapping = _store_id_to_sspk_map(require_unique=True)
    refresh = RUN_SESSION_HELPER or not (COOKIES_FILE.is_file() and HEADERS_FILE.is_file())
    while True:
        if refresh:
            _run_session_helper(org="rusty", cookies_file=COOKIES_FILE, headers_file=HEADERS_FILE)
        try:
            metadata = _load_json(HEADERS_FILE)
            cookies = _load_json(COOKIES_FILE)

            def make_client(http):
                return RustyHourlyClient(
                    http, metadata, cookies, full_cookie_jar=SALES_FULL_COOKIE_JAR,
                    send_csrf_headers=SALES_SEND_CSRF_HEADERS,
                )

            return fetch_batch(
                pairs, mapping, make_client, timeout_sec=min(90, SALES_TIMEOUT_SEC),
                fresh_session=refresh,
            )
        except (SessionExpired, json.JSONDecodeError):
            if refresh or not SALES_REFRESH_ON_401:
                raise RuntimeError("Rusty hourly session unavailable") from None
            refresh = True


def _run_dunn_hourly_sales_fetch(pairs: list[dict]) -> dict:
    from fetch_plum_hourly_sales import SessionExpired, fetch_dunn_batch

    refresh = RUN_SESSION_HELPER or not (
        DUNN_COOKIES_FILE.is_file() and DUNN_HEADERS_FILE.is_file()
    )
    while True:
        if refresh:
            _run_session_helper(
                org="dunn", cookies_file=DUNN_COOKIES_FILE, headers_file=DUNN_HEADERS_FILE,
            )
        try:
            return fetch_dunn_batch(
                pairs, DUNN_INVENTORY_FILE, DUNN_COOKIES_FILE, DUNN_HEADERS_FILE,
                timeout_sec=min(90, SALES_TIMEOUT_SEC), fresh_session=refresh,
            )
        except SessionExpired:
            if refresh:
                raise RuntimeError("Dunn hourly session unavailable") from None
            refresh = True


def _run_daily_flash_fetch(
    busi_date: str, store_ids: list[int] | None = None
) -> Dict[str, Any]:
    # Daily Flash scraper path should prefer weekly endpoint semantics.
    payload = _run_daily_sales_fetch(
        busi_date=busi_date, report_source="weekly", store_ids=store_ids
    )
    payload["reportType"] = "daily_flash"
    return payload


def _run_mooyah_daily_sales_fetch(
    busi_date: str, store_ids: list[int] | None, lookback_days: int, force_refresh: bool = False,
    *, all_stores: bool = False, hourly_store_keys: list[int] | None = None, hourly_all_stores: bool = False,
) -> Dict[str, Any]:
    end = datetime.strptime(busi_date, "%m/%d/%Y").date()
    cookies = MOOYAH_SESSION_DIR / "cookies.json"
    headers = MOOYAH_SESSION_DIR / "headers.json"
    refresh = force_refresh or not (cookies.is_file() and headers.is_file())
    with tempfile.TemporaryDirectory(prefix="mooyah-plum-") as tmp:
        output = Path(tmp) / "report.json"
        cmd = [sys.executable, str(MOOYAH_SALES_SCRIPT), "--end", end.isoformat(),
               "--lookback", str(lookback_days),
               "--cookies", str(cookies), "--headers", str(headers), "--output", str(output)]
        if all_stores and store_ids is None:
            cmd.append("--all-stores")
        elif store_ids and not all_stores:
            cmd.extend(["--mapping", str(MOOYAH_MAPPING_FILE), "--stores", *(str(k) for k in store_ids)])
        else:
            raise ValueError("Select all_stores or a nonempty list of Mooyah store IDs")
        if hourly_all_stores:
            cmd.append("--hourly-all-stores")
        elif hourly_store_keys:
            cmd.extend(["--hourly-stores", *(str(k) for k in hourly_store_keys)])
        while True:
            if refresh:
                _run_session_helper(org="mooyah", cookies_file=cookies, headers_file=headers)
            _run_cmd(cmd, timeout_sec=SALES_TIMEOUT_SEC, label="Mooyah daily sales fetch")
            payload = _load_json(output)
            if not payload.get("sessionExpired"):
                return payload
            if refresh:
                raise RuntimeError("Mooyah session unusable after one refresh")
            refresh = True


def _dunn_run_dir(busi_date: str, attempt: int) -> Path:
    parsed = datetime.strptime(busi_date, "%m/%d/%Y")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    return (
        DUNN_RUN_ROOT
        / f"target_date={parsed.strftime('%Y-%m-%d')}"
        / f"run={stamp}-attempt-{attempt}"
    )


def _dunn_labor_run_dir(busi_date: str, attempt: int) -> Path:
    parsed = datetime.strptime(busi_date, "%m/%d/%Y")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    return (
        DUNN_RUN_ROOT
        / f"target_date={parsed.strftime('%Y-%m-%d')}"
        / f"labor-run={stamp}-attempt-{attempt}"
    )


def _run_dunn_sales_command(
    busi_date: str,
    store_ids: list[int] | None,
    lookback_days: int,
    attempt: int,
) -> Dict[str, Any]:
    end_date = datetime.strptime(busi_date, "%m/%d/%Y").date()
    start_date = end_date - timedelta(days=max(1, lookback_days) - 1)
    run_dir = _dunn_run_dir(busi_date, attempt)
    output_json = run_dir / "payload.json"
    cmd = [
        sys.executable,
        str(DUNN_SALES_SCRIPT),
        "--start",
        start_date.isoformat(),
        "--end",
        end_date.isoformat(),
        "--inventory",
        str(DUNN_INVENTORY_FILE),
        "--cookies-file",
        str(DUNN_COOKIES_FILE),
        "--headers-file",
        str(DUNN_HEADERS_FILE),
        "--run-dir",
        str(run_dir),
        "--workers",
        os.getenv("DUNN_PLUM_WORKERS", "6"),
        "--retries",
        os.getenv("DUNN_PLUM_RETRIES", "3"),
        "--force-refetch",
        "--output-json",
        str(output_json),
    ]
    if store_ids:
        cmd.extend(["--stores", ",".join(str(value) for value in store_ids)])
    _run_cmd(cmd, timeout_sec=SALES_TIMEOUT_SEC, label="Dunn daily sales fetch")
    if not output_json.exists():
        raise RuntimeError(f"Dunn payload JSON not found: {output_json}")
    payload = _load_json(output_json)
    payload["rawArchivePath"] = str(run_dir / "raw")
    return payload


def _run_dunn_labor_command(
    busi_date: str,
    store_ids: list[int] | None,
    lookback_days: int,
    attempt: int,
) -> Dict[str, Any]:
    end_date = datetime.strptime(busi_date, "%m/%d/%Y").date()
    start_date = end_date - timedelta(days=max(1, lookback_days) - 1)
    run_dir = _dunn_labor_run_dir(busi_date, attempt)
    output_json = run_dir / "payload.json"
    cmd = [
        sys.executable,
        str(DUNN_LABOR_SCRIPT),
        "--start",
        start_date.isoformat(),
        "--end",
        end_date.isoformat(),
        "--inventory",
        str(DUNN_INVENTORY_FILE),
        "--cookies-file",
        str(DUNN_COOKIES_FILE),
        "--headers-file",
        str(DUNN_HEADERS_FILE),
        "--run-dir",
        str(run_dir),
        "--workers",
        os.getenv("DUNN_PLUM_WORKERS", "6"),
        "--retries",
        os.getenv("DUNN_PLUM_RETRIES", "3"),
        "--force-refetch",
        "--output-json",
        str(output_json),
    ]
    if store_ids:
        cmd.extend(["--stores", ",".join(str(value) for value in store_ids)])
    _run_cmd(cmd, timeout_sec=SALES_TIMEOUT_SEC, label="Dunn daily labor fetch")
    if not output_json.exists():
        raise RuntimeError(f"Dunn labor payload JSON not found: {output_json}")
    payload = _load_json(output_json)
    payload["rawArchivePath"] = str(run_dir / "raw")
    return payload


def _dunn_payload_requires_session_refresh(payload: Dict[str, Any]) -> bool:
    stores = payload.get("stores")
    summary = payload.get("summary")
    if isinstance(stores, list) and stores:
        return False
    if not isinstance(summary, dict):
        return True
    jobs = int(summary.get("processed_jobs") or 0)
    errors = int(summary.get("request_errors") or 0)
    return jobs > 0 and errors >= jobs


def _run_dunn_item_mix_fetch(busi_date: str, *, store_days=False) -> Dict[str, Any]:
    business_date = datetime.strptime(busi_date, "%m/%d/%Y").date()
    with tempfile.TemporaryDirectory(prefix="dunn-item-mix-") as run_dir:
        output = Path(run_dir) / "report.json"
        cmd = [sys.executable, str(DUNN_ITEM_MIX_SCRIPT), "--date", business_date.isoformat(),
               "--output", str(output)]
        if store_days:
            cmd.append("--store-days")
        _run_cmd(cmd, timeout_sec=SALES_TIMEOUT_SEC, label="Dunn xFormity PMix fetch")
        return _load_json(output)


def _run_dunn_daily_sales_fetch(
    busi_date: str,
    store_ids: list[int] | None = None,
    lookback_days: int = 7,
) -> Dict[str, Any]:
    session_refresh_attempted = False

    def refresh_session_once(reason: str) -> None:
        nonlocal session_refresh_attempted
        if session_refresh_attempted:
            raise RuntimeError(
                f"Dunn session remained invalid after its single refresh attempt; reason={reason}"
            )
        session_refresh_attempted = True
        print(f"[host-service] Dunn session refresh reason={reason}")
        _run_session_helper(
            org="dunn",
            cookies_file=DUNN_COOKIES_FILE,
            headers_file=DUNN_HEADERS_FILE,
        )

    auth_files_missing = (
        not DUNN_COOKIES_FILE.exists() or not DUNN_HEADERS_FILE.exists()
    )
    if auth_files_missing:
        refresh_session_once("auth_files_missing")

    try:
        payload = _run_dunn_sales_command(
            busi_date,
            store_ids,
            lookback_days,
            attempt=1,
        )
    except Exception as exc:
        refresh_session_once(f"fetch_failed:{type(exc).__name__}")
        return _run_dunn_sales_command(
            busi_date,
            store_ids,
            lookback_days,
            attempt=2,
        )

    if _dunn_payload_requires_session_refresh(payload):
        refresh_session_once("payload_requires_refresh")
        return _run_dunn_sales_command(
            busi_date,
            store_ids,
            lookback_days,
            attempt=2,
        )
    return payload


def _run_dunn_daily_labor_fetch(
    busi_date: str,
    store_ids: list[int] | None = None,
    lookback_days: int = 7,
) -> Dict[str, Any]:
    session_refresh_attempted = False

    def refresh_session_once(reason: str) -> None:
        nonlocal session_refresh_attempted
        if session_refresh_attempted:
            raise RuntimeError(
                "Dunn labor session remained invalid after its single refresh "
                f"attempt; reason={reason}"
            )
        session_refresh_attempted = True
        print(f"[host-service] Dunn labor session refresh reason={reason}")
        _run_session_helper(
            org="dunn",
            cookies_file=DUNN_COOKIES_FILE,
            headers_file=DUNN_HEADERS_FILE,
        )

    auth_files_missing = (
        not DUNN_COOKIES_FILE.exists() or not DUNN_HEADERS_FILE.exists()
    )
    if auth_files_missing:
        refresh_session_once("auth_files_missing")

    try:
        payload = _run_dunn_labor_command(
            busi_date,
            store_ids,
            lookback_days,
            attempt=1,
        )
    except Exception as exc:
        refresh_session_once(f"fetch_failed:{type(exc).__name__}")
        return _run_dunn_labor_command(
            busi_date,
            store_ids,
            lookback_days,
            attempt=2,
        )

    if _dunn_payload_requires_session_refresh(payload):
        refresh_session_once("payload_requires_refresh")
        return _run_dunn_labor_command(
            busi_date,
            store_ids,
            lookback_days,
            attempt=2,
        )
    return payload


def _run_daily_labor_fetch(
    busi_date: str, store_ids: list[int] | None = None
) -> Dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="rusty-plum-labor-") as tmp_dir:
        out_dir = Path(tmp_dir)
        auth_files_missing = (not COOKIES_FILE.exists()) or (not HEADERS_FILE.exists())
        auto_launch_session = SALES_AUTO_LAUNCH_SESSION or auth_files_missing
        cmd = [
            sys.executable,
            str(LABOR_SCRIPT),
            "--busi-date",
            busi_date,
            "--org",
            ORG,
            "--cookies-file",
            str(COOKIES_FILE),
            "--headers-file",
            str(HEADERS_FILE),
            "--out-dir",
            str(out_dir),
        ]
        resolved_sspks: list[int] | None = None
        if store_ids is None:
            cmd.append("--all-from-store-mapping")
        else:
            resolved_sspks = _resolve_sspk_from_store_ids(store_ids)
            if not resolved_sspks:
                raise ValueError("store_ids resolved to empty mapped store set")
            cmd.extend(["--stores", ",".join(str(v) for v in resolved_sspks)])
        if SALES_HOST:
            cmd.extend(["--host", SALES_HOST])
        if SALES_FULL_COOKIE_JAR:
            cmd.append("--full-cookie-jar")
        if auto_launch_session:
            cmd.append("--auto-launch-session")
        else:
            cmd.append("--no-auto-launch-session")
        if SESSION_HEADFUL:
            cmd.append("--session-headful")
        else:
            cmd.append("--no-session-headful")
        if SALES_REFRESH_ON_401:
            cmd.append("--refresh-on-401")
        else:
            cmd.append("--no-refresh-on-401")
        if SALES_DEBUG:
            cmd.append("--debug")
        if store_ids is not None:
            print(
                f"[host-service] labor filter requested_store_ids={store_ids} resolved_sspk={resolved_sspks}"
            )
        _run_cmd(cmd, timeout_sec=SALES_TIMEOUT_SEC, label="daily labor fetch")

        csv_path = out_dir / busi_date.replace("/", "-") / "onefile.csv"
        if not csv_path.exists():
            raise RuntimeError(f"summary CSV not found: {csv_path}")

        rows: list[Dict[str, Any]] = []
        with csv_path.open("r", encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                rows.append(
                    {
                        "ssPK": row.get("ssPK", ""),
                        "store_id": row.get("store_id", ""),
                        "org": row.get("org", ""),
                        "busiDate": row.get("busiDate", busi_date),
                        "status_code": row.get("status_code", ""),
                        "host_used": row.get("host_used", ""),
                        "action_used": row.get("action_used", ""),
                        "url_used": row.get("url_used", ""),
                        "labor_hours": row.get("labor_hours", ""),
                        "labor_cost": row.get("labor_cost", ""),
                        "labor_pct_net_sales": row.get("labor_pct_net_sales", ""),
                        "guest_per_labor_hour": row.get("guest_per_labor_hour", ""),
                        "orders_per_labor_hour": row.get("orders_per_labor_hour", ""),
                        "labor_source_field": row.get("labor_source_field", ""),
                        "no_data": row.get("no_data", ""),
                        "raw_plum_dsr": row.get("raw_plum_dsr", ""),
                    }
                )

        if SALES_FAIL_ON_ALL_401 and rows and all(str(r.get("status_code", "")) == "401" for r in rows):
            raise RuntimeError(
                "all labor store requests returned 401; session/cookies are not accepted for the labor endpoint"
            )

        payload = {
            "busiDate": busi_date,
            "stores": rows,
            "generatedAt": _utc_now_iso(),
            "reportType": "daily_labor",
        }
        payload.update(_load_auth_debug_payload())
        return payload


class Handler(BaseHTTPRequestHandler):
    server_version = "RustyPlumHostService/1.0"

    def _write_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=True).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, OSError):
            # Client disconnected before response flush (common on caller timeout).
            return

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stdout.write(
            "%s - - [%s] %s\n"
            % (self.address_string(), self.log_date_time_string(), fmt % args)
        )

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] != "/healthz":
            self._write_json(404, {"error": "not_found"})
            return

        dependencies = _dependency_status()
        missing = [name for name, available in dependencies.items() if not available]
        unavailable_endpoints = [
            endpoint
            for endpoint in ENDPOINT_DEPENDENCIES
            if _missing_endpoint_dependencies(endpoint)
        ]
        healthy = not missing
        self._write_json(
            200 if healthy else 503,
            {
                "status": "healthy" if healthy else "degraded",
                "service": "rusty-plum-host",
                "dependencies": dependencies,
                "unavailableEndpoints": unavailable_endpoints,
                "toastRuntime": {
                    "downloadsDir": str(SELENIUMBASE_DOWNLOADS_DIR),
                    "downloadsWritable": _toast_downloads_writable(),
                    "driverCacheDir": (
                        str(SELENIUMBASE_DRIVERS_DIR)
                        if SELENIUMBASE_DRIVERS_DIR
                        else None
                    ),
                    "driverCacheWritable": _toast_driver_cache_writable(),
                },
                "toastBrowser": _toast_workers[LEGACY_TOAST_STORE].health_snapshot(),
                "toastBrowsers": {
                    key: worker.health_snapshot() for key, worker in _toast_workers.items()
                },
            },
        )

    def do_POST(self) -> None:
        if self.path == "/ezcater_browser_login":
            handle_browser_request(self)
            return
        if self.path not in {
            *HOURLY_ENDPOINTS,
            "/rusty_plum_daily_sales_report",
            "/rusty_plum_daily_flash_report",
            "/rusty_plum_daily_labor_report",
            "/toast_daily_metrics",
            "/mooyah_plum_daily_sales_report",
            "/dunn_plum_daily_sales_report",
            "/dunn_plum_item_mix_report",
            "/dunn_plum_store_item_mix_reports",
            "/dunn_plum_daily_labor_report",
        }:
            self._write_json(404, {"error": "not_found"})
            return

        if self.path in HOURLY_ENDPOINTS:
            # Only the local host and the backend Docker bridge call this API.
            peer = ipaddress.ip_address(self.client_address[0])
            if not peer.is_loopback and peer not in ipaddress.ip_network("172.16.0.0/12"):
                self._write_json(403, {"error": "forbidden"})
                return

        missing_dependencies = _missing_endpoint_dependencies(self.path)
        if missing_dependencies:
            self._write_json(
                503,
                {
                    "error": "dependency_unavailable",
                    "path": self.path,
                    "missingDependencies": missing_dependencies,
                },
            )
            return

        content_length = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(content_length) if content_length > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception:
            self._write_json(400, {"error": "bad_request", "detail": "invalid JSON body"})
            return
        if not isinstance(body, dict):
            self._write_json(400, {"error": "bad_request", "detail": "JSON body must be an object"})
            return

        toast_request: Dict[str, Any] | None = None
        if self.path in HOURLY_ENDPOINTS:
            from fetch_plum_hourly_sales import parse_requests
            try:
                hourly_pairs = parse_requests(body)
            except ValueError:
                self._write_json(400, {"error": "bad_request", "detail": "Invalid hourly requests"})
                return
            busi_date = ",".join(sorted({item["businessDate"] for item in hourly_pairs}))
            store_ids = sorted({int(item["storeKey"]) for item in hourly_pairs})
        elif self.path == "/toast_daily_metrics":
            raw_dates = body.get("business_dates")
            if raw_dates is None:
                raw_dates = [body.get("business_date") or body.get("busi_date")]
            if not isinstance(raw_dates, list) or not raw_dates or len(raw_dates) > 35:
                self._write_json(
                    400,
                    {
                        "error": "bad_request",
                        "detail": "business_dates must contain 1 to 35 YYYY-MM-DD values",
                    },
                )
                return
            try:
                business_dates = sorted(
                    {_parse_ymd_date(str(value or "")) for value in raw_dates}
                )
                toast_request = {
                    "business_dates": business_dates,
                    "store_key": toast_store_key(body.get("store_key")),
                    "restaurant_guid": _required_uuid(body, "restaurant_guid"),
                    "management_set_guid": _required_uuid(body, "management_set_guid"),
                    "restaurant_set_guid": _required_uuid(body, "restaurant_set_guid"),
                    "report_group_id": _required_text(body, "report_group_id"),
                    "report_location_token": _required_text(
                        body, "report_location_token"
                    ),
                }
            except ValueError as exc:
                self._write_json(400, {"error": "bad_request", "detail": str(exc)})
                return
            busi_date = ",".join(business_dates)
            store_ids = None
            lookback_days = len(business_dates)
        else:
            busi_date_raw = body.get("busi_date")
            if not isinstance(busi_date_raw, str) or not busi_date_raw.strip():
                self._write_json(400, {"error": "bad_request", "detail": "missing busi_date"})
                return
            try:
                busi_date = _parse_busi_date(busi_date_raw)
                raw_store_ids = body.get("store_ids")
                if self.path in {"/dunn_plum_item_mix_report", "/dunn_plum_store_item_mix_reports"}:
                    datetime.strptime(busi_date, "%m/%d/%Y")
                    if "store_ids" in body or "lookback_days" in body:
                        raise ValueError("The Dunn product mix uses its own location and date scope")
                    store_ids = None
                elif self.path == "/mooyah_plum_daily_sales_report":
                    hourly_all_stores = body.get("hourly_all_stores", False)
                    if not isinstance(hourly_all_stores, bool):
                        raise ValueError("hourly_all_stores must be a boolean")
                    raw_hourly = body.get("hourly_store_keys", [])
                    if not isinstance(raw_hourly, list) or any(
                        not re.fullmatch(r"[1-9][0-9]{0,8}", str(key)) for key in raw_hourly
                    ):
                        raise ValueError("hourly_store_keys must be an array of positive restaurant numbers")
                    hourly_store_keys = sorted({int(key) for key in raw_hourly})
                    datetime.strptime(busi_date, "%m/%d/%Y")
                    all_stores = body.get("all_stores", False)
                    if not isinstance(all_stores, bool) or (all_stores and "store_ids" in body):
                        raise ValueError("Select all_stores or a nonempty list of Mooyah store IDs")
                    store_ids = None
                    if not all_stores:
                        parts = raw_store_ids.split(",") if isinstance(raw_store_ids, str) else raw_store_ids
                        if not isinstance(parts, list) or not parts:
                            raise ValueError("A nonempty Mooyah store selection is required")
                        if not all(str(v).strip().isascii() and str(v).strip().isdigit() for v in parts):
                            raise ValueError("Mooyah store_ids must be numeric store keys")
                        store_ids = sorted({int(v) for v in parts})
                        if not MOOYAH_MAPPING_FILE.is_file():
                            self._write_json(503, {"error": "dependency_unavailable", "detail": "Missing explicit Mooyah subset mapping"})
                            return
                        known = {int(s["store_key"]) for s in _load_json(MOOYAH_MAPPING_FILE)}
                        if not set(store_ids) <= known:
                            raise ValueError("Unknown Mooyah store requested")
                else:
                    store_ids = _parse_store_ids(raw_store_ids)
            except ValueError as exc:
                self._write_json(400, {"error": "bad_request", "detail": str(exc)})
                return
            if "store_ids" in body and store_ids == []:
                self._write_json(
                    400,
                    {"error": "bad_request", "detail": "store_ids resolved to empty selection"},
                )
                return
            lookback_days_raw = body.get("lookback_days", 7)
            try:
                lookback_days = max(1, min(35, int(lookback_days_raw)))
            except (TypeError, ValueError):
                self._write_json(
                    400,
                    {"error": "bad_request", "detail": "lookback_days must be an integer"},
                )
                return

        queue_label = f"{self.path}:{busi_date}"
        if toast_request:
            queue_label = f"{self.path}:{toast_request['store_key']}:{busi_date}"
        queue_priority = 1 if self.path.startswith("/dunn_plum_") else 0
        if self.path == "/mooyah_plum_daily_sales_report":
            queue_priority = 2
        if self.path in HOURLY_ENDPOINTS:
            queue_priority = 3  # Always yield to daily jobs for every brand.
        try:
            queue_meta = _request_queue.acquire(
                label=queue_label,
                priority=queue_priority,
                timeout_sec=QUEUE_WAIT_TIMEOUT_SEC,
            )
        except HostQueueTimeoutError as exc:
            self._write_json(
                409,
                {
                    "error": "queue_timeout",
                    "detail": str(exc),
                    "path": self.path,
                    "busiDate": busi_date,
                },
            )
            return

        start = time.monotonic()
        print(
            f"[host-service] request start path={self.path} busi_date={busi_date} "
            f"store_ids={store_ids} queue_ticket={queue_meta['ticket']} "
            f"queued_ahead={queue_meta['queuedAhead']} waited_sec={queue_meta['waitedSec']}"
        )
        try:
            if RUN_SESSION_HELPER and self.path not in {
                *HOURLY_ENDPOINTS,
                "/toast_daily_metrics", "/mooyah_plum_daily_sales_report", "/dunn_plum_item_mix_report",
                "/dunn_plum_store_item_mix_reports",
            }:
                if self.path.startswith("/dunn_plum_"):
                    _run_session_helper(
                        org="dunn",
                        cookies_file=DUNN_COOKIES_FILE,
                        headers_file=DUNN_HEADERS_FILE,
                    )
                else:
                    _run_session_helper()
            if self.path in HOURLY_ENDPOINTS:
                try:
                    fetch = (_run_dunn_hourly_sales_fetch if self.path == DUNN_HOURLY_ENDPOINT
                             else _run_hourly_sales_fetch)
                    payload = fetch(hourly_pairs)
                except Exception as exc:
                    # The login helper's output can contain session diagnostics.
                    raise RuntimeError(f"Hourly report unavailable ({type(exc).__name__})") from None
            elif self.path == "/toast_daily_metrics":
                if toast_request is None:
                    raise RuntimeError("Toast request was not initialized")
                payload = _run_toast_daily_metrics_fetch(**toast_request)
            elif self.path == "/mooyah_plum_daily_sales_report":
                payload = _run_mooyah_daily_sales_fetch(
                    busi_date, store_ids, lookback_days,
                    force_refresh=RUN_SESSION_HELPER or body.get("force_session_refresh") is True,
                    all_stores=all_stores, hourly_store_keys=hourly_store_keys,
                    hourly_all_stores=hourly_all_stores,
                )
            elif self.path == "/dunn_plum_item_mix_report":
                payload = _run_dunn_item_mix_fetch(busi_date)
            elif self.path == "/dunn_plum_store_item_mix_reports":
                payload = _run_dunn_item_mix_fetch(busi_date, store_days=True)
            elif self.path == "/dunn_plum_daily_sales_report":
                payload = _run_dunn_daily_sales_fetch(
                    busi_date,
                    store_ids=store_ids,
                    lookback_days=lookback_days,
                )
            elif self.path == "/dunn_plum_daily_labor_report":
                payload = _run_dunn_daily_labor_fetch(
                    busi_date,
                    store_ids=store_ids,
                    lookback_days=lookback_days,
                )
            elif self.path == "/rusty_plum_daily_flash_report":
                payload = _run_daily_flash_fetch(busi_date, store_ids=store_ids)
            elif self.path == "/rusty_plum_daily_labor_report":
                payload = _run_daily_labor_fetch(busi_date, store_ids=store_ids)
            else:
                payload = _run_daily_sales_fetch(busi_date, store_ids=store_ids)
            payload["hostQueue"] = queue_meta
            self._write_json(200, payload)
            elapsed = round(time.monotonic() - start, 3)
            print(f"[host-service] request done path={self.path} busi_date={busi_date} elapsed_sec={elapsed}")
        except ToastBrowserError as exc:
            elapsed = round(time.monotonic() - start, 3)
            key = toast_request["store_key"]
            print(
                f"[host-service] Toast request failed store={key} "
                f"busi_date={busi_date} elapsed_sec={elapsed} "
                f"error_code={exc.code}"
            )
            self._write_json(
                503,
                {
                    "error": exc.code,
                    "detail": exc.public_detail,
                    "toastBrowser": _toast_workers[key].health_snapshot(),
                },
            )
        except Exception as exc:
            elapsed = round(time.monotonic() - start, 3)
            detail = ToastBrowserError.public_detail if toast_request else str(exc)
            print(
                f"[host-service] request failed path={self.path} busi_date={busi_date} "
                f"elapsed_sec={elapsed} error={detail}"
            )
            self._write_json(500, {"error": "script_failed", "detail": detail})
        finally:
            _request_queue.release(label=queue_label)


def main() -> None:
    missing_dependencies = [
        name for name, available in _dependency_status().items() if not available
    ]
    if missing_dependencies:
        print(
            "[host-service] degraded startup missing_dependencies="
            + ",".join(missing_dependencies)
        )

    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[host-service] listening on http://{HOST}:{PORT}")
    print(f"[host-service] helper={HELPER_SCRIPT}")
    print(f"[host-service] cookies={COOKIES_FILE}")
    print(f"[host-service] headers={HEADERS_FILE}")
    def stop_server(_signum: int, _frame: Any) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop_server)
    signal.signal(signal.SIGINT, stop_server)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("[host-service] shutdown requested")
    finally:
        server.server_close()
        for key, worker in _toast_workers.items():
            try:
                worker.stop()
            except Exception:
                print(f"[host-service] Toast shutdown failed store={key}")
        browser_host.close_all()


if __name__ == "__main__":
    main()
