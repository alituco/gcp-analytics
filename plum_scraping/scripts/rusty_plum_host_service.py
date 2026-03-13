#!/usr/bin/env python3
"""
Minimal host-side service for Rusty Plum daily sales.

Endpoints:
  POST /rusty_plum_daily_sales_report
  POST /rusty_plum_daily_flash_report
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
import threading
import csv
import tempfile
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict


SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent

HELPER_SCRIPT = SCRIPT_DIR / "plumpos_get_session_chrome.py"
SALES_SCRIPT = SCRIPT_DIR / "fetch_daily_sales.py"
COOKIES_FILE = SCRAPER_ROOT / "data" / "cookies.json"
HEADERS_FILE = SCRAPER_ROOT / "data" / "headers.json"

HOST = os.getenv("PLUM_HOST_SERVICE_BIND", "127.0.0.1")
PORT = int(os.getenv("PLUM_HOST_SERVICE_PORT", "8787"))
TIMEOUT_SEC = int(os.getenv("PLUM_HOST_SERVICE_TIMEOUT_SEC", "600"))
SALES_TIMEOUT_SEC = int(os.getenv("PLUM_HOST_SERVICE_SALES_TIMEOUT_SEC", "600"))
ORG = os.getenv("PLUM_SESSION_ORG", "rusty")
WINDOW_WIDTH = int(os.getenv("PLUM_SESSION_WINDOW_WIDTH", "1400"))
WINDOW_HEIGHT = int(os.getenv("PLUM_SESSION_WINDOW_HEIGHT", "900"))
SESSION_HEADFUL = os.getenv("PLUM_SESSION_HEADFUL", "1").strip().lower() not in {
    "0",
    "false",
    "no",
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

_run_lock = threading.Lock()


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


def _load_auth_debug_payload() -> Dict[str, Any]:
    cookies: Dict[str, Any] = {}
    headers: Dict[str, Any] = {}
    if COOKIES_FILE.exists():
        try:
            cookies = _load_json(COOKIES_FILE)
        except Exception:
            cookies = {}
    if HEADERS_FILE.exists():
        try:
            headers = _load_json(HEADERS_FILE)
        except Exception:
            headers = {}
    return {
        "cookies": cookies,
        "headers": headers,
        "rawCookiesText": _stringify_cookie_header(cookies),
    }


def _run_cmd(cmd: list[str], *, timeout_sec: int, label: str) -> None:
    print(f"[host-service] {label}: {shlex.join(cmd)}")
    if STREAM_CHILD_LOGS:
        proc = subprocess.run(cmd, text=True, timeout=timeout_sec)
        if proc.returncode != 0:
            raise RuntimeError(f"{label} failed with exit code {proc.returncode}")
        return

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout_sec,
    )
    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        stdout = (proc.stdout or "").strip()
        detail = stderr or stdout or f"{label} failed with non-zero status"
        raise RuntimeError(detail[-1200:])


def _run_session_helper() -> Dict[str, Any]:
    cmd = [
        sys.executable,
        str(HELPER_SCRIPT),
        "--org",
        ORG,
        "--window-width",
        str(WINDOW_WIDTH),
        "--window-height",
        str(WINDOW_HEIGHT),
        "--cookies-file",
        str(COOKIES_FILE),
        "--headers-file",
        str(HEADERS_FILE),
    ]
    if SESSION_HEADFUL:
        cmd.insert(2, "--headful")
    _run_cmd(cmd, timeout_sec=TIMEOUT_SEC, label="session helper")

    if not COOKIES_FILE.exists() or not HEADERS_FILE.exists():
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


def _run_daily_sales_fetch(busi_date: str, report_source: str | None = None) -> Dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="rusty-plum-") as tmp_dir:
        out_dir = Path(tmp_dir)
        auth_files_missing = (not COOKIES_FILE.exists()) or (not HEADERS_FILE.exists())
        auto_launch_session = SALES_AUTO_LAUNCH_SESSION or auth_files_missing
        cmd = [
            sys.executable,
            str(SALES_SCRIPT),
            "--busi-date",
            busi_date,
            "--all-from-store-mapping",
            "--org",
            ORG,
            "--cookies-file",
            str(COOKIES_FILE),
            "--headers-file",
            str(HEADERS_FILE),
            "--out-dir",
            str(out_dir),
        ]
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

def _run_daily_flash_fetch(busi_date: str) -> Dict[str, Any]:
    # Daily Flash scraper path should prefer weekly endpoint semantics.
    payload = _run_daily_sales_fetch(busi_date=busi_date, report_source="weekly")
    payload["reportType"] = "daily_flash"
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

    def do_POST(self) -> None:
        if self.path not in {"/rusty_plum_daily_sales_report", "/rusty_plum_daily_flash_report"}:
            self._write_json(404, {"error": "not_found"})
            return

        content_length = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(content_length) if content_length > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception:
            self._write_json(400, {"error": "bad_request", "detail": "invalid JSON body"})
            return
        busi_date_raw = body.get("busi_date") if isinstance(body, dict) else None
        if not isinstance(busi_date_raw, str) or not busi_date_raw.strip():
            self._write_json(400, {"error": "bad_request", "detail": "missing busi_date"})
            return
        try:
            busi_date = _parse_busi_date(busi_date_raw)
        except ValueError as exc:
            self._write_json(400, {"error": "bad_request", "detail": str(exc)})
            return

        if not _run_lock.acquire(blocking=False):
            self._write_json(409, {"error": "busy", "detail": "helper is already running"})
            return

        start = time.monotonic()
        print(f"[host-service] request start path={self.path} busi_date={busi_date}")
        try:
            if RUN_SESSION_HELPER:
                _run_session_helper()
            if self.path == "/rusty_plum_daily_flash_report":
                payload = _run_daily_flash_fetch(busi_date)
            else:
                payload = _run_daily_sales_fetch(busi_date)
            self._write_json(200, payload)
            elapsed = round(time.monotonic() - start, 3)
            print(f"[host-service] request done path={self.path} busi_date={busi_date} elapsed_sec={elapsed}")
        except Exception as exc:
            elapsed = round(time.monotonic() - start, 3)
            print(
                f"[host-service] request failed path={self.path} busi_date={busi_date} "
                f"elapsed_sec={elapsed} error={exc}"
            )
            self._write_json(500, {"error": "script_failed", "detail": str(exc)})
        finally:
            _run_lock.release()


def main() -> None:
    if not HELPER_SCRIPT.exists():
        raise SystemExit(f"Missing helper script: {HELPER_SCRIPT}")

    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[host-service] listening on http://{HOST}:{PORT}")
    print(f"[host-service] helper={HELPER_SCRIPT}")
    print(f"[host-service] cookies={COOKIES_FILE}")
    print(f"[host-service] headers={HEADERS_FILE}")
    server.serve_forever()


if __name__ == "__main__":
    main()
