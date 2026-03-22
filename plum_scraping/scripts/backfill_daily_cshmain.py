#!/usr/bin/env python3
"""
Backfill daily cshMain data for all mapped Rusty stores.

Fetches the weekly cash-report endpoint for each (store, date) pair,
extracts the full cshMain object, and writes one NDJSON row per attempt.

Usage
-----
# Full backfill (2025-01-01 → yesterday Phoenix)
python plum_scraping/scripts/backfill_daily_cshmain.py

# Specific date range
python plum_scraping/scripts/backfill_daily_cshmain.py \
    --start-date 2025-06-01 --end-date 2025-06-30

# Resume an interrupted run
python plum_scraping/scripts/backfill_daily_cshmain.py --resume

# Subset of stores, capped at 10 rows (smoke test)
python plum_scraping/scripts/backfill_daily_cshmain.py \
    --stores 2621,5522 --max-rows 10 --debug
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote

import requests
from requests import RequestException, Response

# ── Paths ──────────────────────────────────────────────────────────────────
SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
DATA_DIR = SCRAPER_ROOT / "data"
BACKFILL_DIR = DATA_DIR / "backfill"

COOKIES_FILE = DATA_DIR / "cookies.json"
HEADERS_FILE = DATA_DIR / "headers.json"
STORE_MAPPING_FILE = DATA_DIR / "plum_store_mapping.json"
SESSION_HELPER = SCRIPT_DIR / "plumpos_get_session_chrome.py"

DEFAULT_LAUNCH_URL = (
    "https://gcpu2.plumpos.com/hwot007/#/hw/en/"
    "eyJpc1NTT011bHRpcGxlT3JnRXhpc3RzIjp0cnVlLCJzaG93UHN3ZEV4cGlyeU1zZyI6ZmFsc2Us"
    "ImRheXNUb1Bzd2RFeHBpcmUiOjM2NSwiaXNNb2JMb2dpbiI6ZmFsc2UsIndJbmRleCI6MCwic2FQ"
    "SyI6MCwic2F1UEsiOjUyMzAzLCJzY3VQSyI6NTQ5NTMsInNjUEsiOjEyMDAyLCJzY2NQSyI6MTIw"
    "MDIsInNzUEsiOjU4NzEsInJpZCI6IjAuODYifQ==/launch-app"
)

WEEKLY_ACTION_ID = "EOSiteCSGroup_weeklyCashReportData"
WEEKLY_PATH = "/hwot007/rest/auth/ajax/EOSiteCSGroup_weeklyCashReportData"

# How many transient retries per request (network errors, not 401)
TRANSIENT_RETRIES = 2
TRANSIENT_BACKOFF = 3  # seconds

# Polite delay between requests (sequential mode)
REQUEST_DELAY = 0.5  # seconds


# ── Utility helpers (reused from fetch_daily_sales.py patterns) ────────────

def load_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def load_sspk_map(path: Path) -> Dict[int, Dict[str, str]]:
    """Return map: ssPK → {store_id, org} from plum_store_mapping.json."""
    if not path.exists():
        return {}
    obj = json.loads(path.read_text(encoding="utf-8"))
    out: Dict[int, Dict[str, str]] = {}
    for org, rows in obj.items():
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            sspk = row.get("ssPK")
            store_id = row.get("store_id")
            try:
                sspk_int = int(sspk)
            except (TypeError, ValueError):
                continue
            out[sspk_int] = {"store_id": str(store_id or ""), "org": str(org)}
    return out


def parse_selected_app(raw: str) -> Dict[str, Any]:
    try:
        meta = json.loads(raw)
    except json.JSONDecodeError:
        meta = json.loads(unquote(raw))
    if not isinstance(meta, dict):
        return {}
    app_url = meta.get("appUrl", "")
    match = re.search(r"/main/([^/]+)/", app_url)
    if match:
        blob = match.group(1)
        pad = "=" * ((4 - len(blob) % 4) % 4)
        try:
            deep = json.loads(base64.b64decode(blob + pad).decode("utf-8"))
            meta.update(deep)
        except Exception:
            pass
    return meta


def normalize_money(v: Any) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return round(v / 100.0, 2)
    if isinstance(v, float):
        return round(v, 2)
    if isinstance(v, str):
        s = v.strip().replace(",", "")
        if not s:
            return None
        try:
            n = float(s)
        except ValueError:
            return None
        if re.fullmatch(r"-?\d+", s) and abs(n) >= 1000:
            return round(n / 100.0, 2)
        return round(n, 2)
    return None


def normalize_count(v: Any) -> Optional[int]:
    if v is None:
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return max(v, 0)
    if isinstance(v, float):
        if not (v == v):  # NaN
            return None
        return max(int(round(v)), 0)
    if isinstance(v, str):
        s = v.strip().replace(",", "")
        if not s:
            return None
        try:
            n = float(s)
        except ValueError:
            return None
        if not (n == n):  # NaN
            return None
        return max(int(round(n)), 0)
    return None


def _normalize_busi_date(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    token = text[:10]
    if len(token) == 10 and token[4] == "-" and token[7] == "-":
        yyyy, mm, dd = token.split("-")
        return f"{mm}/{dd}/{yyyy}"
    if len(token) == 10 and token[2] == "/" and token[5] == "/":
        return token
    return text


def _matches_busi_date(row: Dict[str, Any], busi_date: str) -> bool:
    expected = _normalize_busi_date(busi_date)
    for key in ("busiDate", "busi_date", "businessDate", "date"):
        if key in row and _normalize_busi_date(row.get(key)) == expected:
            return True
    return False


# ── Request building ───────────────────────────────────────────────────────

def build_payload(
    busi_date: str,
    store_pk: int,
    meta: Dict[str, Any],
) -> Dict[str, Any]:
    return {
        "queryParamHash": {
            "langId": "en",
            "actionID": WEEKLY_ACTION_ID,
        },
        "objectHash": {
            "busiDate": busi_date,
        },
        "selectedObjectHash": {
            "ssPK": store_pk,
            "sccPK": int(meta.get("sccPK", 12002)),
            "scaPK": int(meta.get("scaPK", 12610)),
            "saPK": int(meta.get("saPK", 17)),
            "scPK": int(meta.get("scPK", 12002)),
            "scuPK": int(meta.get("scuPK", 54953)),
            "sauPK": int(meta.get("sauPK", 52303)),
            "wIndex": 0,
            "mid": "Menu_ZipPosRpt_Dashboard",
            "frnchGrpPk": int(meta.get("frnchGrpPk", 17201)),
            "frnchUserPk": int(meta.get("frnchUserPk", 15151)),
            "isSSOMultipleOrgExists": True,
        },
    }


def make_headers(host: str) -> Dict[str, str]:
    return {
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/json",
        "Origin": f"https://{host}",
        "Referer": f"https://{host}/hwot007/hwPOSDashBoard/",
        "Connection": "keep-alive",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
        "TE": "trailers",
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) "
            "Gecko/20100101 Firefox/140.0"
        ),
        "X-Requested-With": "XMLHttpRequest",
    }


def build_cookie_subset(cookies: Dict[str, Any]) -> Dict[str, str]:
    preferred = [
        "userAppLang", "chatGrpPK", "isSplashPageEnabledOnLogin",
        "logoutUrl", "JSESSIONID", "loggingEnabled",
        "EaLtAlaMi", "PaLtAsWdOrSa", "RaLtArEebMeM",
        "mid", "xpiHeader", "upgradeNotif", "selectedApp",
        "_clck", "cookiepal-consent", "_clsk",
    ]
    out: Dict[str, str] = {}
    for k in preferred:
        v = cookies.get(k)
        if v is not None:
            out[k] = str(v)
    out.setdefault("selectedApp", "null")
    return out


def build_cookie_header(cookies: Dict[str, Any]) -> str:
    return "; ".join(f"{k}={v}" for k, v in cookies.items() if v is not None)


def infer_host_from_cookies(cookies: Dict[str, Any]) -> Optional[str]:
    host_re = re.compile(r"https://(gcpu[0-9]+\.plumpos\.com)/", re.I)
    for val in cookies.values():
        if isinstance(val, str):
            m = host_re.search(unquote(val))
            if m:
                return m.group(1).lower()
    return None


def fallback_host(host: str) -> Optional[str]:
    h = host.lower()
    if h == "gcpu1.plumpos.com":
        return "gcpu2.plumpos.com"
    if h == "gcpu2.plumpos.com":
        return "gcpu1.plumpos.com"
    return None


def short_headers(headers: Dict[str, str]) -> Dict[str, str]:
    keep = {"content-type", "www-authenticate", "location", "set-cookie", "server"}
    return {k: v[:300] for k, v in headers.items() if k.lower() in keep}


# ── Session refresh ────────────────────────────────────────────────────────

def maybe_refresh_session(
    already_refreshed: bool,
    org: Optional[str],
    host: str,
    cookies_file: Path,
    headers_file: Path,
    launch_url: Optional[str],
    headful: bool,
) -> bool:
    if already_refreshed:
        return False
    if not SESSION_HELPER.exists():
        print(f"[WARN] session helper missing: {SESSION_HELPER}")
        return False
    cmd = [sys.executable, str(SESSION_HELPER), "--host", host]
    cmd.extend(["--cookies-file", str(cookies_file)])
    cmd.extend(["--headers-file", str(headers_file)])
    if headful:
        cmd.append("--headful")
    if org:
        cmd.extend(["--org", org])
    # NOTE: Do NOT pass --launch-url here. The session helper defaults to
    # the SSO login URL, which is the correct flow — it goes through SSO,
    # shows the org chooser page (where we click "Rusty Taco's Organization"),
    # then lands on the app context. Passing a gcpu launch-app deep-link
    # skips the org chooser entirely and fails to establish a valid session.
    print(f"[WARN] refreshing session: {' '.join(cmd)}")
    try:
        subprocess.run(cmd, check=True)
        return cookies_file.exists() and headers_file.exists()
    except subprocess.CalledProcessError as exc:
        print(f"[WARN] session helper failed: {exc}")
        return False


# ── cshMain extraction ─────────────────────────────────────────────────────

def extract_cshmain_for_date(
    payload_json: Dict[str, Any],
    busi_date_mm_dd_yyyy: str,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """
    Walk the weekly-cash-report response looking for the cshMain object
    that matches `busi_date_mm_dd_yyyy`.

    Returns (cshMain_dict | None, error_type | None).
    """
    data = (
        payload_json
        .get("responseResult", {})
        .get("result", {})
        .get("data", payload_json)
    )

    # data is usually a list of day-objects
    if isinstance(data, list):
        for day in data:
            if not isinstance(day, dict):
                continue
            csh = day.get("cshMain")
            if isinstance(csh, dict) and _matches_busi_date(csh, busi_date_mm_dd_yyyy):
                return csh, None
        # Date found in list but no cshMain sub-key?
        for day in data:
            if isinstance(day, dict) and _matches_busi_date(day, busi_date_mm_dd_yyyy):
                return None, "no_cshMain_in_day"
        return None, "no_matching_day"

    if isinstance(data, dict):
        # Try dayDetailArray (some response shapes)
        day_rows = data.get("dayDetailArray")
        if isinstance(day_rows, list):
            for row in day_rows:
                if not isinstance(row, dict):
                    continue
                csh = row.get("cshMain")
                if isinstance(csh, dict) and _matches_busi_date(csh, busi_date_mm_dd_yyyy):
                    return csh, None
            for row in day_rows:
                if isinstance(row, dict) and _matches_busi_date(row, busi_date_mm_dd_yyyy):
                    return None, "no_cshMain_in_day"

        # Top-level cshMain
        csh = data.get("cshMain")
        if isinstance(csh, dict) and _matches_busi_date(csh, busi_date_mm_dd_yyyy):
            return csh, None

    return None, "no_matching_day"


# ── Date helpers ───────────────────────────────────────────────────────────

def yesterday_in_tz(tz_name: str) -> str:
    """Return yesterday's date as YYYY-MM-DD in the given IANA timezone."""
    try:
        import zoneinfo
        tz = zoneinfo.ZoneInfo(tz_name)
    except ImportError:
        # Python < 3.9 fallback – just use UTC-7 approximation for Phoenix
        from datetime import timezone as _tz
        tz = _tz(timedelta(hours=-7))
    now = datetime.now(tz)
    return (now - timedelta(days=1)).strftime("%Y-%m-%d")


def date_range(start: str, end: str) -> List[str]:
    """Return inclusive list of YYYY-MM-DD strings."""
    s = datetime.strptime(start, "%Y-%m-%d")
    e = datetime.strptime(end, "%Y-%m-%d")
    if s > e:
        return []
    out: List[str] = []
    cur = s
    while cur <= e:
        out.append(cur.strftime("%Y-%m-%d"))
        cur += timedelta(days=1)
    return out


def iso_to_plum(iso_date: str) -> str:
    """Convert YYYY-MM-DD → MM/DD/YYYY for Plum API payloads."""
    dt = datetime.strptime(iso_date, "%Y-%m-%d")
    return dt.strftime("%m/%d/%Y")


# ── Checkpoint ─────────────────────────────────────────────────────────────

def checkpoint_key(sspk: int, iso_date: str) -> str:
    return f"{sspk}:{iso_date}"


def load_checkpoint(path: Path) -> set[str]:
    if not path.exists():
        return set()
    obj = json.loads(path.read_text(encoding="utf-8"))
    return set(obj.get("completed_keys", []))


def save_checkpoint(path: Path, completed: set[str], run_id: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"run_id": run_id, "completed_keys": sorted(completed)}, indent=0)
        + "\n",
        encoding="utf-8",
    )


# ── Find latest checkpoint for --resume ────────────────────────────────────

def find_latest_checkpoint() -> Optional[Path]:
    """Return the most-recently-modified *.checkpoint.json in the backfill dir."""
    if not BACKFILL_DIR.exists():
        return None
    candidates = sorted(BACKFILL_DIR.glob("*.checkpoint.json"), key=lambda p: p.stat().st_mtime)
    return candidates[-1] if candidates else None


# ── Core loop ──────────────────────────────────────────────────────────────

def run_backfill(args: argparse.Namespace) -> None:
    run_id = args.resume_run_id or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "_" + uuid.uuid4().hex[:8]
    BACKFILL_DIR.mkdir(parents=True, exist_ok=True)

    out_path = Path(args.out_file) if args.out_file else (BACKFILL_DIR / f"{run_id}.ndjson")
    summary_path = BACKFILL_DIR / f"{run_id}.summary.json"
    checkpoint_path = BACKFILL_DIR / f"{run_id}.checkpoint.json"

    # ── Load store map ──
    sspk_map = load_sspk_map(Path(args.store_mapping_file))
    if not sspk_map:
        raise SystemExit(f"No stores found in {args.store_mapping_file}")

    if args.stores:
        requested = {int(s.strip()) for s in args.stores.split(",") if s.strip()}
        sspk_map = {k: v for k, v in sspk_map.items() if k in requested}
        if not sspk_map:
            raise SystemExit(f"None of the requested stores found in mapping: {args.stores}")

    store_pks = sorted(sspk_map.keys())

    # ── Date range ──
    end_date = args.end_date or yesterday_in_tz(args.timezone)
    dates = date_range(args.start_date, end_date)
    if not dates:
        raise SystemExit(f"Empty date range: {args.start_date} → {end_date}")

    total_tasks = len(store_pks) * len(dates)
    if args.max_rows:
        total_tasks = min(total_tasks, args.max_rows)

    # ── Checkpoint ──
    completed_keys: set[str] = set()
    if args.resume:
        completed_keys = load_checkpoint(checkpoint_path)
        print(f"[RESUME] Loaded {len(completed_keys)} completed keys from {checkpoint_path}")

    # ── Load auth (auto-run session helper if files missing/empty) ──
    cookies_file = Path(args.cookies_file)
    headers_file = Path(args.headers_file)

    def _auth_files_valid() -> bool:
        """Return True if both auth files exist, are non-empty, and parse as JSON."""
        for p in (cookies_file, headers_file):
            if not p.exists():
                return False
            text = p.read_text(encoding="utf-8").strip()
            if not text:
                return False
            try:
                json.loads(text)
            except json.JSONDecodeError:
                return False
        return True

    if not _auth_files_valid():
        print("[INFO] Auth files missing or empty — running session helper to get cookies ...")
        refreshed = maybe_refresh_session(
            already_refreshed=False,
            org=args.org,
            host="gcpu2.plumpos.com",
            cookies_file=cookies_file,
            headers_file=headers_file,
            launch_url=args.launch_url,
            headful=args.session_headful,
        )
        if not refreshed or not _auth_files_valid():
            raise SystemExit(
                "Session helper failed to produce valid auth files. "
                "Run manually:  python scripts/plumpos_get_session_chrome.py --headful"
            )
        print("[INFO] Session helper succeeded — auth files are now ready.")

    try:
        cookies = load_json(cookies_file)
        hdr_meta = load_json(headers_file)
    except (FileNotFoundError, json.JSONDecodeError) as exc:
        raise SystemExit(f"Cannot load auth files: {exc}. Run session helper first.") from exc

    csrf = str(hdr_meta.get("csrf", "") or "")
    if csrf and "csrf" not in cookies:
        cookies["csrf"] = csrf

    selected_app = cookies.get("selectedApp")
    meta = parse_selected_app(selected_app) if selected_app else {}

    header_host = str(hdr_meta.get("host", "")).strip().lower()
    inferred_host = infer_host_from_cookies(cookies)
    primary_host = (header_host or inferred_host or "gcpu2.plumpos.com").lower()
    secondary_host = fallback_host(primary_host)

    send_cookies = build_cookie_subset(cookies)
    cookie_header = build_cookie_header(send_cookies)

    # ── Progress state ──
    processed = 0
    success_count = 0
    fail_count = 0
    error_counts: Dict[str, int] = {}
    consecutive_401s = 0          # how many 401s in a row (reset on any non-401)
    max_401_before_refresh = 3    # trigger session refresh after this many consecutive 401s
    session_refresh_count = 0     # total refreshes done this run
    max_session_refreshes = 5     # hard cap to avoid infinite refresh loops
    last_refresh_at = 0.0         # monotonic timestamp of last refresh
    refresh_cooldown = 60.0       # minimum seconds between refreshes
    start_ts = time.monotonic()

    def reload_auth() -> None:
        nonlocal cookies, hdr_meta, csrf, meta, send_cookies, cookie_header, primary_host, secondary_host
        cookies = load_json(cookies_file)
        hdr_meta = load_json(headers_file)
        csrf = str(hdr_meta.get("csrf", "") or "")
        if csrf and "csrf" not in cookies:
            cookies["csrf"] = csrf
        selected_app_inner = cookies.get("selectedApp")
        meta.update(parse_selected_app(selected_app_inner) if selected_app_inner else {})
        h = str(hdr_meta.get("host", "")).strip().lower()
        if h:
            primary_host = h
            secondary_host = fallback_host(primary_host)
        send_cookies = build_cookie_subset(cookies)
        cookie_header = build_cookie_header(send_cookies)

    def log_progress() -> None:
        elapsed = time.monotonic() - start_ts
        rate = processed / elapsed if elapsed > 0 else 0
        remaining = total_tasks - processed
        eta_s = remaining / rate if rate > 0 else 0
        eta_m = eta_s / 60
        print(
            f"[PROGRESS] {processed}/{total_tasks}  "
            f"ok={success_count} fail={fail_count}  "
            f"elapsed={elapsed:.0f}s  eta≈{eta_m:.1f}m"
        )

    print(f"[INFO] run_id={run_id}")
    print(f"[INFO] stores={len(store_pks)}  dates={len(dates)}  total_tasks={total_tasks}")
    print(f"[INFO] date range: {dates[0]} → {dates[-1]}")
    print(f"[INFO] primary_host={primary_host}")
    print(f"[INFO] output: {out_path}")
    if args.resume:
        print(f"[INFO] skipping {len(completed_keys)} already-completed keys")

    # Open output in append mode (safe for resume)
    with open(out_path, "a", encoding="utf-8") as ndjson_fh, \
         requests.Session() as sess:

        sess.cookies.update(send_cookies)

        task_index = 0
        for iso_date in dates:
            plum_date = iso_to_plum(iso_date)

            for sspk in store_pks:
                ck = checkpoint_key(sspk, iso_date)
                if ck in completed_keys:
                    continue

                task_index += 1
                if args.max_rows and task_index > args.max_rows:
                    print(f"[INFO] --max-rows {args.max_rows} reached, stopping.")
                    break

                store_meta = sspk_map.get(sspk, {})
                row_base: Dict[str, Any] = {
                    "run_id": run_id,
                    "scraped_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "busi_date": iso_date,
                    "ssPK": sspk,
                    "store_id": store_meta.get("store_id", ""),
                    "org": store_meta.get("org", ""),
                    "host_used": primary_host,
                    "url_used": "",
                    "action_id": WEEKLY_ACTION_ID,
                    "status_code": None,
                    "cshMain": None,
                    "sales": None,
                    "netSales": None,
                    "grossSales": None,
                    "taxes": None,
                    "transCount": None,
                    "error_type": None,
                    "error_detail": None,
                }

                payload = build_payload(plum_date, sspk, meta)

                # ── Request with transient retry ──
                resp: Optional[Response] = None
                host_used = primary_host
                url_used = f"https://{primary_host}{WEEKLY_PATH}"
                last_exc: Optional[Exception] = None

                for attempt in range(1 + TRANSIENT_RETRIES):
                    for host_candidate in [primary_host, secondary_host]:
                        if host_candidate is None:
                            continue
                        url_used = f"https://{host_candidate}{WEEKLY_PATH}"
                        headers = make_headers(host_candidate)
                        headers["Cookie"] = cookie_header
                        try:
                            resp = sess.post(
                                url_used,
                                data=json.dumps(payload, separators=(",", ":")),
                                headers=headers,
                                timeout=45,
                            )
                            host_used = host_candidate
                            last_exc = None
                            break
                        except RequestException as exc:
                            last_exc = exc
                            resp = None
                            print(f"[WARN] request error store={sspk} date={iso_date} host={host_candidate}: {exc}")
                    if resp is not None:
                        break
                    if attempt < TRANSIENT_RETRIES:
                        time.sleep(TRANSIENT_BACKOFF)

                row_base["host_used"] = host_used
                row_base["url_used"] = url_used

                if resp is None:
                    row_base["error_type"] = "request_exception"
                    row_base["error_detail"] = str(last_exc)[:500]
                    _write_row(ndjson_fh, row_base, args.debug)
                    fail_count += 1
                    error_counts["request_exception"] = error_counts.get("request_exception", 0) + 1
                    processed += 1
                    completed_keys.add(ck)
                    if processed % 50 == 0:
                        log_progress()
                        save_checkpoint(checkpoint_path, completed_keys, run_id)
                    time.sleep(REQUEST_DELAY)
                    continue

                row_base["status_code"] = resp.status_code

                # ── 401 handling: auto-refresh when consecutive 401s pile up ──
                if resp.status_code == 401:
                    consecutive_401s += 1
                    can_refresh = (
                        session_refresh_count < max_session_refreshes
                        and (time.monotonic() - last_refresh_at) >= refresh_cooldown
                    )

                    if consecutive_401s >= max_401_before_refresh and can_refresh:
                        print(
                            f"[WARN] {consecutive_401s} consecutive 401s "
                            f"(refresh #{session_refresh_count + 1}/{max_session_refreshes}); "
                            f"attempting session refresh ..."
                        )
                        refreshed = maybe_refresh_session(
                            already_refreshed=False,
                            org=args.org,
                            host=host_used,
                            cookies_file=cookies_file,
                            headers_file=headers_file,
                            launch_url=args.launch_url,
                            headful=args.session_headful,
                        )
                        last_refresh_at = time.monotonic()
                        session_refresh_count += 1

                        if refreshed:
                            reload_auth()
                            sess.cookies.clear()
                            sess.cookies.update(send_cookies)
                            consecutive_401s = 0
                            # Retry this one request with fresh cookies
                            headers = make_headers(primary_host)
                            headers["Cookie"] = cookie_header
                            url_used = f"https://{primary_host}{WEEKLY_PATH}"
                            try:
                                resp = sess.post(
                                    url_used,
                                    data=json.dumps(payload, separators=(",", ":")),
                                    headers=headers,
                                    timeout=45,
                                )
                                host_used = primary_host
                                row_base["host_used"] = host_used
                                row_base["url_used"] = url_used
                                row_base["status_code"] = resp.status_code
                            except RequestException as exc:
                                row_base["error_type"] = "request_exception_after_refresh"
                                row_base["error_detail"] = str(exc)[:500]
                                _write_row(ndjson_fh, row_base, args.debug)
                                fail_count += 1
                                error_counts["request_exception_after_refresh"] = error_counts.get("request_exception_after_refresh", 0) + 1
                                processed += 1
                                completed_keys.add(ck)
                                if processed % 50 == 0:
                                    log_progress()
                                    save_checkpoint(checkpoint_path, completed_keys, run_id)
                                time.sleep(REQUEST_DELAY)
                                continue
                        else:
                            print(f"[WARN] session refresh #{session_refresh_count} failed")

                if resp.status_code == 401:
                    row_base["error_type"] = "auth_401"
                    row_base["error_detail"] = resp.text[:500] if resp.text else ""
                    _write_row(ndjson_fh, row_base, args.debug)
                    fail_count += 1
                    error_counts["auth_401"] = error_counts.get("auth_401", 0) + 1
                    processed += 1
                    completed_keys.add(ck)
                    if processed % 50 == 0:
                        log_progress()
                        save_checkpoint(checkpoint_path, completed_keys, run_id)
                    time.sleep(REQUEST_DELAY)
                    continue

                if resp.status_code >= 400:
                    consecutive_401s = 0  # non-401 error still resets streak
                    row_base["error_type"] = f"http_{resp.status_code}"
                    row_base["error_detail"] = resp.text[:500] if resp.text else ""
                    _write_row(ndjson_fh, row_base, args.debug)
                    fail_count += 1
                    et = f"http_{resp.status_code}"
                    error_counts[et] = error_counts.get(et, 0) + 1
                    processed += 1
                    completed_keys.add(ck)
                    if processed % 50 == 0:
                        log_progress()
                        save_checkpoint(checkpoint_path, completed_keys, run_id)
                    time.sleep(REQUEST_DELAY)
                    continue

                # ── Parse JSON response (got 2xx — session is alive) ──
                consecutive_401s = 0
                try:
                    parsed = resp.json()
                except ValueError as exc:
                    row_base["error_type"] = "json_parse_error"
                    row_base["error_detail"] = str(exc)[:500]
                    _write_row(ndjson_fh, row_base, args.debug)
                    fail_count += 1
                    error_counts["json_parse_error"] = error_counts.get("json_parse_error", 0) + 1
                    processed += 1
                    completed_keys.add(ck)
                    if processed % 50 == 0:
                        log_progress()
                        save_checkpoint(checkpoint_path, completed_keys, run_id)
                    time.sleep(REQUEST_DELAY)
                    continue

                # ── Extract cshMain ──
                csh_main, err_type = extract_cshmain_for_date(parsed, plum_date)

                if csh_main is not None:
                    row_base["cshMain"] = csh_main
                    row_base["sales"] = normalize_money(csh_main.get("sales"))
                    row_base["netSales"] = normalize_money(csh_main.get("netSales"))
                    row_base["grossSales"] = normalize_money(csh_main.get("grossSales"))
                    row_base["taxes"] = normalize_money(csh_main.get("taxes"))
                    trans_count = normalize_count(csh_main.get("transCount"))
                    if trans_count is None:
                        # Some stores expose guestCount instead of transCount.
                        trans_count = normalize_count(csh_main.get("guestCount"))
                    row_base["transCount"] = trans_count
                    _write_row(ndjson_fh, row_base, args.debug)
                    success_count += 1
                else:
                    row_base["error_type"] = err_type
                    row_base["error_detail"] = (
                        f"Response keys: {list(parsed.keys())[:10]}"
                        if isinstance(parsed, dict) else f"Response type: {type(parsed).__name__}"
                    )
                    _write_row(ndjson_fh, row_base, args.debug)
                    fail_count += 1
                    error_counts[err_type or "unknown"] = error_counts.get(err_type or "unknown", 0) + 1

                processed += 1
                completed_keys.add(ck)

                if processed % 50 == 0:
                    log_progress()
                    save_checkpoint(checkpoint_path, completed_keys, run_id)

                if args.debug:
                    status = "OK" if csh_main else f"FAIL:{err_type}"
                    print(f"  [{resp.status_code}] store={sspk} date={iso_date} → {status}")

                time.sleep(REQUEST_DELAY)

            else:
                # inner loop completed normally; continue outer loop
                continue
            # inner loop was broken by max_rows; break outer loop too
            break

    # ── Final checkpoint + summary ──
    save_checkpoint(checkpoint_path, completed_keys, run_id)

    elapsed = time.monotonic() - start_ts
    summary = {
        "run_id": run_id,
        "start_date": args.start_date,
        "end_date": end_date,
        "timezone": args.timezone,
        "stores": len(store_pks),
        "dates": len(dates),
        "total_tasks": total_tasks,
        "processed": processed,
        "success": success_count,
        "fail": fail_count,
        "error_counts": error_counts,
        "elapsed_seconds": round(elapsed, 1),
        "output_file": str(out_path),
        "checkpoint_file": str(checkpoint_path),
    }
    save_json(summary_path, summary)

    print()
    print("=" * 60)
    print(f"[DONE] run_id={run_id}")
    print(f"  processed : {processed}/{total_tasks}")
    print(f"  success   : {success_count}")
    print(f"  fail      : {fail_count}")
    print(f"  elapsed   : {elapsed:.0f}s ({elapsed / 60:.1f}m)")
    if error_counts:
        print(f"  errors    : {json.dumps(error_counts)}")
    print(f"  output    : {out_path}")
    print(f"  summary   : {summary_path}")
    print(f"  checkpoint: {checkpoint_path}")
    print("=" * 60)


def _write_row(fh, row: Dict[str, Any], debug: bool) -> None:
    fh.write(json.dumps(row, separators=(",", ":"), ensure_ascii=False) + "\n")
    fh.flush()
    if debug:
        sales = row.get("sales")
        err = row.get("error_type")
        tag = f"sales={sales}" if err is None else f"err={err}"
        print(f"  → wrote row store={row['ssPK']} date={row['busi_date']} {tag}")


# ── CLI ────────────────────────────────────────────────────────────────────

def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Backfill daily cshMain for all mapped Rusty stores (NDJSON output).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument(
        "--start-date",
        default="2025-01-01",
        help="Start date YYYY-MM-DD (default: 2025-01-01)",
    )
    ap.add_argument(
        "--end-date",
        default=None,
        help="End date YYYY-MM-DD (default: yesterday in --timezone)",
    )
    ap.add_argument(
        "--timezone",
        default="America/Phoenix",
        help="IANA timezone for 'yesterday' default (default: America/Phoenix)",
    )
    ap.add_argument(
        "--all-from-store-mapping",
        action="store_true",
        default=True,
        help="Use all stores from mapping file (default: true)",
    )
    ap.add_argument(
        "--stores",
        default=None,
        help="Comma-separated ssPK subset (e.g. 2621,5522,3769)",
    )
    ap.add_argument(
        "--store-mapping-file",
        default=str(STORE_MAPPING_FILE),
        help="Path to plum_store_mapping.json",
    )
    ap.add_argument(
        "--out-file",
        default=None,
        help="Output NDJSON path (default: data/backfill/<run_id>.ndjson)",
    )
    ap.add_argument(
        "--resume",
        action="store_true",
        default=False,
        help="Resume from the latest checkpoint file",
    )
    ap.add_argument(
        "--retry-failures",
        default=None,
        metavar="NDJSON_FILE",
        help="Path to a previous run's .ndjson file; removes failed keys from its checkpoint so they are re-attempted on --resume",
    )
    ap.add_argument(
        "--max-rows",
        type=int,
        default=None,
        help="Stop after N store-day attempts (for testing)",
    )
    ap.add_argument(
        "--debug",
        action="store_true",
        help="Verbose per-row logging",
    )
    ap.add_argument(
        "--cookies-file",
        default=str(COOKIES_FILE),
        help=argparse.SUPPRESS,
    )
    ap.add_argument(
        "--headers-file",
        default=str(HEADERS_FILE),
        help=argparse.SUPPRESS,
    )
    ap.add_argument(
        "--org",
        default="rusty",
        help="Org hint for session refresh (default: rusty)",
    )
    ap.add_argument(
        "--launch-url",
        default=DEFAULT_LAUNCH_URL,
        help=argparse.SUPPRESS,
    )
    ap.add_argument(
        "--session-headful",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Show browser window during session refresh (default: true)",
    )
    return ap


def main() -> None:
    ap = build_parser()
    args = ap.parse_args()

    # ── --retry-failures: strip failed keys from checkpoint, then resume ──
    if args.retry_failures:
        ndjson_path = Path(args.retry_failures)
        if not ndjson_path.exists():
            raise SystemExit(f"--retry-failures file not found: {ndjson_path}")
        # Derive run_id and checkpoint path from the ndjson filename
        run_id = ndjson_path.stem  # e.g. "20260315T102436Z_d17f2908"
        checkpoint_path = ndjson_path.parent / f"{run_id}.checkpoint.json"
        if not checkpoint_path.exists():
            raise SystemExit(f"Checkpoint not found for retry: {checkpoint_path}")

        # Read ndjson and collect keys that had errors
        failed_keys: set[str] = set()
        total_rows = 0
        with open(ndjson_path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                total_rows += 1
                if row.get("error_type"):
                    sspk = row.get("ssPK")
                    busi_date = row.get("busi_date")
                    if sspk is not None and busi_date:
                        failed_keys.add(checkpoint_key(int(sspk), busi_date))

        if not failed_keys:
            print(f"[INFO] No failures found in {ndjson_path} ({total_rows} rows) — nothing to retry.")
            return

        # Load checkpoint and remove failed keys so they'll be re-attempted
        completed = load_checkpoint(checkpoint_path)
        before = len(completed)
        completed -= failed_keys
        after = len(completed)
        save_checkpoint(checkpoint_path, completed, run_id)
        print(f"[RETRY] Removed {before - after} failed keys from checkpoint ({before} → {after})")
        print(f"[RETRY] Now run with --resume to re-attempt them:")
        print(f"        python {sys.argv[0]} --resume")
        return

    # Resolve --resume: find latest checkpoint and extract run_id
    args.resume_run_id = None
    if args.resume:
        cp = find_latest_checkpoint()
        if cp is None:
            raise SystemExit("--resume requested but no checkpoint files found in data/backfill/")
        # run_id is the filename stem minus .checkpoint
        run_id = cp.name.replace(".checkpoint.json", "")
        args.resume_run_id = run_id
        print(f"[RESUME] Resuming run_id={run_id} from {cp}")

    run_backfill(args)


if __name__ == "__main__":
    main()
