#!/usr/bin/env python3
"""
Minimal host-side service for refreshing Plum session cookies.

Endpoint:
  POST /rusty_plum_daily_sales_report
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict


SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent

HELPER_SCRIPT = SCRIPT_DIR / "plumpos_get_session_chrome.py"
COOKIES_FILE = SCRAPER_ROOT / "data" / "cookies.json"
HEADERS_FILE = SCRAPER_ROOT / "data" / "headers.json"

HOST = os.getenv("PLUM_HOST_SERVICE_BIND", "127.0.0.1")
PORT = int(os.getenv("PLUM_HOST_SERVICE_PORT", "8787"))
TIMEOUT_SEC = int(os.getenv("PLUM_HOST_SERVICE_TIMEOUT_SEC", "180"))
ORG = os.getenv("PLUM_SESSION_ORG", "rusty")
WINDOW_WIDTH = int(os.getenv("PLUM_SESSION_WINDOW_WIDTH", "1400"))
WINDOW_HEIGHT = int(os.getenv("PLUM_SESSION_WINDOW_HEIGHT", "900"))
SESSION_HEADFUL = os.getenv("PLUM_SESSION_HEADFUL", "0").strip().lower() not in {
    "0",
    "false",
    "no",
}

_run_lock = threading.Lock()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _load_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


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
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SEC,
    )
    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        stdout = (proc.stdout or "").strip()
        detail = stderr or stdout or "helper exited with non-zero status"
        raise RuntimeError(detail[-1200:])

    if not COOKIES_FILE.exists() or not HEADERS_FILE.exists():
        raise RuntimeError("cookies.json or headers.json not found after helper run")

    cookies = _load_json(COOKIES_FILE)
    headers = _load_json(HEADERS_FILE)
    cookie_items = []
    if isinstance(cookies, dict):
        for key, value in cookies.items():
            cookie_items.append(f"{key}={value}")
    raw_cookies_text = "; ".join(cookie_items)
    return {
        "cookies": cookies if isinstance(cookies, dict) else {},
        "headers": headers if isinstance(headers, dict) else {},
        "rawCookiesText": raw_cookies_text,
        "generatedAt": _utc_now_iso(),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "RustyPlumHostService/1.0"

    def _write_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stdout.write(
            "%s - - [%s] %s\n"
            % (self.address_string(), self.log_date_time_string(), fmt % args)
        )

    def do_POST(self) -> None:
        if self.path != "/rusty_plum_daily_sales_report":
            self._write_json(404, {"error": "not_found"})
            return

        if not _run_lock.acquire(blocking=False):
            self._write_json(409, {"error": "busy", "detail": "helper is already running"})
            return

        try:
            payload = _run_session_helper()
            self._write_json(200, payload)
        except Exception as exc:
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
