#!/usr/bin/env python3
"""
Fetch Plum POS labor metrics from:
  POST /hwot007/rest/auth02/v1/zippos/dashboard/getPlumDSRRpt

Runs for one or many stores (ssPK values) and writes one CSV summary row per
store to:
  <out-dir>/<MM-DD-YYYY>/onefile.csv
"""

from __future__ import annotations

import argparse
import base64
import csv
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple
from urllib.parse import unquote

import requests
from requests import RequestException, Response


SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
DATA_DIR = SCRAPER_ROOT / "data"

COOKIES_FILE = DATA_DIR / "cookies.json"
HEADERS_FILE = DATA_DIR / "headers.json"
OUT_DIR = DATA_DIR
STORE_MAPPING_FILE = DATA_DIR / "plum_store_mapping.json"
SESSION_HELPER = SCRIPT_DIR / "plumpos_get_session_chrome.py"
LABOR_PATH = "/hwot007/rest/auth02/v1/zippos/dashboard/getPlumDSRRpt"
LABOR_ACTION_ID = "getPlumDSRRpt"
DEFAULT_LAUNCH_URL = (
    "https://gcpu2.plumpos.com/hwot007/#/hw/en/"
    "eyJpc1NTT011bHRpcGxlT3JnRXhpc3RzIjp0cnVlLCJzaG93UHN3ZEV4cGlyeU1zZyI6ZmFsc2Us"
    "ImRheXNUb1Bzd2RFeHBpcmUiOjM2NSwiaXNNb2JMb2dpbiI6ZmFsc2UsIndJbmRleCI6MCwic2FQ"
    "SyI6MCwic2F1UEsiOjUyMzAzLCJzY3VQSyI6NTQ5NTMsInNjUEsiOjEyMDAyLCJzY2NQSyI6MTIw"
    "MDIsInNzUEsiOjU4NzEsInJpZCI6IjAuODYifQ==/launch-app"
)


def load_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_selected_app(raw: str) -> Dict[str, Any]:
    # selectedApp is usually URL-encoded JSON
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


def parse_store_ids(raw_csv: str) -> List[int]:
    out: List[int] = []
    for part in raw_csv.split(","):
        val = part.strip()
        if not val:
            continue
        out.append(int(val))
    return out


def parse_store_file(path: Path) -> List[int]:
    out: List[int] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        out.append(int(s))
    return out


def load_sspk_map(path: Path) -> Dict[int, Dict[str, str]]:
    """
    Returns map: ssPK -> {"store_id": "...", "org": "..."} from plum_store_mapping.json.
    """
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


def normalize_numeric(v: Any, decimals: int = 4) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        if isinstance(v, float) and not (v == v):  # NaN
            return None
        return round(float(v), decimals)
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
        return round(n, decimals)
    return None


def _iter_dict_nodes(node: Any) -> Iterator[Dict[str, Any]]:
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from _iter_dict_nodes(value)
    elif isinstance(node, list):
        for item in node:
            yield from _iter_dict_nodes(item)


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


def _extract_plum_dsr(payload: Dict[str, Any], busi_date: str) -> Tuple[Dict[str, Any], str]:
    """
    Return (plum_dsr_dict, source_path) where source_path is a short debug marker.
    """
    if not isinstance(payload, dict):
        return {}, "invalid_payload"

    data = payload.get("data")
    if isinstance(data, dict):
        plum_dsr_box = data.get("plumDsr")
        if isinstance(plum_dsr_box, dict):
            plum_dsr = plum_dsr_box.get("plumDSR")
            if isinstance(plum_dsr, dict):
                if _matches_busi_date(plum_dsr, busi_date) or "busiDate" not in plum_dsr:
                    return plum_dsr, "data.plumDsr.plumDSR"
        plum_dsr_direct = data.get("plumDSR")
        if isinstance(plum_dsr_direct, dict):
            return plum_dsr_direct, "data.plumDSR"

    for row in _iter_dict_nodes(payload):
        if {"lbrHrs", "lbrCst", "lbrNet"} & set(row.keys()):
            return row, "deep_search"

    return {}, "no_labor_row"


def extract_labor_metrics(
    payload: Dict[str, Any],
    busi_date: str,
) -> Tuple[Optional[float], Optional[float], Optional[float], Optional[float], Optional[float], str, Dict[str, Any]]:
    row, source_field = _extract_plum_dsr(payload, busi_date)
    if not row:
        return None, None, None, None, None, source_field, {}

    labor_hours = normalize_numeric(row.get("lbrHrs"), decimals=4)
    labor_cost = normalize_numeric(row.get("lbrCst"), decimals=2)
    labor_pct_net_sales = normalize_numeric(row.get("lbrNet"), decimals=4)
    guest_per_labor_hour = normalize_numeric(row.get("guestPerLbrHrs"), decimals=4)
    orders_per_labor_hour = normalize_numeric(row.get("orderPerLbrHrs"), decimals=4)
    return (
        labor_hours,
        labor_cost,
        labor_pct_net_sales,
        guest_per_labor_hour,
        orders_per_labor_hour,
        source_field,
        row,
    )


def build_payload(busi_date: str) -> Dict[str, Any]:
    return {"busiDate": busi_date}


def build_sel_hash(
    store_id: int,
    meta: Dict[str, Any],
    w_index: int,
    mid: str,
    is_sso_multiple_org_exists: bool,
) -> Dict[str, Any]:
    return {
        "ssPK": store_id,
        "sccPK": int(meta.get("sccPK", 12002)),
        "scaPK": int(meta.get("scaPK", 12610)),
        "saPK": int(meta.get("saPK", 17)),
        "scPK": int(meta.get("scPK", 12002)),
        "scuPK": int(meta.get("scuPK", 54953)),
        "sauPK": int(meta.get("sauPK", 52303)),
        "wIndex": int(w_index),
        "mid": mid,
        "frnchGrpPk": int(meta.get("frnchGrpPk", 17201)),
        "frnchUserPk": int(meta.get("frnchUserPk", 15151)),
        "isSSOMultipleOrgExists": bool(is_sso_multiple_org_exists),
    }


def make_headers(host: str, sel_hash: Dict[str, Any]) -> Dict[str, str]:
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
        "Priority": "u=0",
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) "
            "Gecko/20100101 Firefox/150.0"
        ),
        "selHash": json.dumps(sel_hash, separators=(",", ":")),
    }


def build_cookie_subset(cookies: Dict[str, Any]) -> Dict[str, str]:
    preferred = [
        "userAppLang",
        "chatGrpPK",
        "isSplashPageEnabledOnLogin",
        "logoutUrl",
        "JSESSIONID",
        "loggingEnabled",
        # Auth/session companion cookies seen in real Plum browser requests.
        "EaLtAlaMi",
        "PaLtAsWdOrSa",
        "RaLtArEebMeM",
        "mid",
        "xpiHeader",
        "upgradeNotif",
        "selectedApp",
        "_clck",
        "cookiepal-consent",
        "_clsk",
    ]
    out: Dict[str, str] = {}
    for k in preferred:
        v = cookies.get(k)
        if v is None:
            continue
        out[k] = str(v)
    out.setdefault("selectedApp", "null")
    return out


def build_cookie_header(cookies: Dict[str, Any]) -> str:
    pairs: List[str] = []
    for k, v in cookies.items():
        if v is None:
            continue
        pairs.append(f"{k}={v}")
    return "; ".join(pairs)


def infer_host_from_cookies(cookies: Dict[str, Any]) -> Optional[str]:
    """
    Best-effort detect the cluster host from analytics/session cookie values.
    """
    host_re = re.compile(r"https://(gcpu[0-9]+\.plumpos\.com)/", re.I)
    for _, val in cookies.items():
        if not isinstance(val, str):
            continue
        m = host_re.search(unquote(val))
        if m:
            return m.group(1).lower()
    return None


def short_headers(headers: Dict[str, str]) -> Dict[str, str]:
    keep = {
        "content-type",
        "www-authenticate",
        "location",
        "set-cookie",
        "server",
        "x-powered-by",
    }
    out: Dict[str, str] = {}
    for k, v in headers.items():
        if k.lower() in keep:
            out[k] = v[:300]
    return out


def fallback_host(host: str) -> Optional[str]:
    h = host.lower()
    if h == "gcpu1.plumpos.com":
        return "gcpu2.plumpos.com"
    if h == "gcpu2.plumpos.com":
        return "gcpu1.plumpos.com"
    return None


def build_request_headers(
    host: str,
    sel_hash: Dict[str, Any],
    cookie_header: str = "",
) -> Dict[str, str]:
    headers = make_headers(host, sel_hash)
    if cookie_header:
        headers["Cookie"] = cookie_header
    return headers


def post_with_host_fallback(
    sess: requests.Session,
    payload: Dict[str, Any],
    primary_host: str,
    secondary_host: Optional[str],
    path: str,
    cookie_header: str,
    store_id: int,
    sel_hash: Dict[str, Any],
) -> Tuple[Response, str, str, Dict[str, str]]:
    host_used = primary_host
    url = f"https://{host_used}{path}"
    headers = build_request_headers(host_used, sel_hash, cookie_header)
    try:
        resp = sess.post(
            url,
            data=json.dumps(payload, separators=(",", ":")),
            headers=headers,
            timeout=45,
        )
    except RequestException as exc:
        if not secondary_host:
            raise
        host_used = secondary_host
        url = f"https://{host_used}{path}"
        headers = build_request_headers(host_used, sel_hash, cookie_header)
        print(f"[WARN] primary host {primary_host} failed: {exc}")
        print(f"       retrying store={store_id} on {secondary_host} ...")
        resp = sess.post(
            url,
            data=json.dumps(payload, separators=(",", ":")),
            headers=headers,
            timeout=45,
        )

    if resp.status_code == 401 and secondary_host and host_used == primary_host:
        host_used = secondary_host
        url = f"https://{host_used}{path}"
        headers = build_request_headers(host_used, sel_hash, cookie_header)
        print(f"[WARN] 401 on {primary_host}; retrying store={store_id} on {secondary_host} ...")
        resp = sess.post(
            url,
            data=json.dumps(payload, separators=(",", ":")),
            headers=headers,
            timeout=45,
        )

    return resp, host_used, url, headers


_SESSION_REFRESH_ATTEMPTED = False


def maybe_refresh_session(
    enabled: bool,
    already_refreshed: bool,
    org: Optional[str],
    host: str,
    cookies_file: Path,
    headers_file: Path,
    launch_url: Optional[str],
    headful: bool,
) -> bool:
    global _SESSION_REFRESH_ATTEMPTED

    if not enabled:
        return False
    if already_refreshed or _SESSION_REFRESH_ATTEMPTED:
        print("[WARN] session refresh already attempted for this labor batch; skipping")
        return False
    _SESSION_REFRESH_ATTEMPTED = True
    if not SESSION_HELPER.exists():
        print(f"[WARN] helper missing: {SESSION_HELPER}")
        return False
    cmd = [sys.executable, str(SESSION_HELPER), "--host", host]
    cmd.extend(["--cookies-file", str(cookies_file)])
    cmd.extend(["--headers-file", str(headers_file)])
    if headful:
        cmd.append("--headful")
    if org:
        cmd.extend(["--org", org])
    if launch_url:
        cmd.extend(["--launch-url", launch_url])
    print(f"[WARN] refreshing session via helper: {' '.join(cmd)}")
    try:
        subprocess.run(cmd, check=True)
        if not cookies_file.exists() or not headers_file.exists():
            print("[WARN] helper ran but cookie/header files were not found.")
            return False
        return True
    except subprocess.CalledProcessError as exc:
        print(f"[WARN] helper failed: {exc}")
        return False


def _is_no_data(parsed: Dict[str, Any], labor_hours: Optional[float], labor_cost: Optional[float]) -> bool:
    if not isinstance(parsed, dict):
        return True
    if parsed.get("isError") is True:
        return True
    if labor_hours is None and labor_cost is None:
        return True
    return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--busi-date", required=True, help="MM/DD/YYYY (e.g. 03/25/2026)")
    ap.add_argument("--host", default=None, help="gcpu host; defaults to host in headers file")
    ap.add_argument("--stores", default="", help="comma-separated ssPK list (e.g. 2621,5522)")
    ap.add_argument("--stores-file", type=Path, default=None, help="one ssPK per line")
    ap.add_argument(
        "--all-from-store-mapping",
        dest="all_from_store_mapping",
        action="store_true",
        help="use all ssPK values from plum_store_mapping.json",
    )
    # Backward-compatible alias.
    ap.add_argument(
        "--all-from-restaurant-ids",
        dest="all_from_store_mapping",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    ap.add_argument(
        "--store-mapping-file",
        dest="store_mapping_file",
        type=Path,
        default=STORE_MAPPING_FILE,
        help="path to plum store mapping JSON",
    )
    # Backward-compatible alias.
    ap.add_argument(
        "--restaurant-ids-file",
        dest="store_mapping_file",
        type=Path,
        help=argparse.SUPPRESS,
    )
    ap.add_argument("--cookies-file", type=Path, default=COOKIES_FILE)
    ap.add_argument("--headers-file", type=Path, default=HEADERS_FILE)
    ap.add_argument("--w-index", type=int, default=0)
    ap.add_argument("--mid", default="Menu_ZipPosRpt_Dashboard")
    ap.add_argument(
        "--is-sso-multiple-org-exists",
        action=argparse.BooleanOptionalAction,
        default=True,
    )
    ap.add_argument(
        "--out-dir",
        type=Path,
        default=OUT_DIR,
        help="base output dir; writes one summary file to <out-dir>/<MM-DD-YYYY>/onefile.csv",
    )
    ap.add_argument("--debug", action="store_true")
    ap.add_argument(
        "--full-cookie-jar",
        action="store_true",
        help="send all cookies from file; default sends a cURL-like minimal subset",
    )
    ap.add_argument(
        "--host-fallback",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="allow automatic retry on the other gcpu host if request fails/401",
    )
    ap.add_argument(
        "--refresh-on-401",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="run plumpos_get_session_chrome.py once on first 401 and retry",
    )
    ap.add_argument(
        "--org",
        default=None,
        help="org hint for session refresh helper (e.g. 'rusty' or 'dunn')",
    )
    ap.add_argument(
        "--launch-url",
        default=DEFAULT_LAUNCH_URL,
        help="optional launch-app URL passed to session helper",
    )
    ap.add_argument(
        "--auto-launch-session",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="run session helper automatically if auth files are missing/invalid",
    )
    ap.add_argument(
        "--session-headful",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="run session helper with visible browser window (default: true)",
    )
    ns = ap.parse_args()

    def load_auth_files_or_refresh(host_hint: str) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        try:
            return load_json(ns.cookies_file), load_json(ns.headers_file)
        except (FileNotFoundError, json.JSONDecodeError) as exc:
            if ns.auto_launch_session:
                print(f"[WARN] failed to load auth files ({exc}); launching session helper ...")
                refreshed = maybe_refresh_session(
                    enabled=True,
                    already_refreshed=False,
                    org=ns.org,
                    host=host_hint,
                    cookies_file=ns.cookies_file,
                    headers_file=ns.headers_file,
                    launch_url=ns.launch_url,
                    headful=ns.session_headful,
                )
                if refreshed:
                    try:
                        return load_json(ns.cookies_file), load_json(ns.headers_file)
                    except (FileNotFoundError, json.JSONDecodeError) as exc2:
                        raise SystemExit(
                            f"Auth files still unavailable after session refresh: {exc2}"
                        ) from exc2
                raise SystemExit(
                    "Auth files are missing/invalid and session helper did not refresh them."
                ) from exc
            raise SystemExit(
                f"Auth files missing/invalid: {exc}. Re-run with --auto-launch-session."
            ) from exc

    # Bootstrap auth artifacts if missing
    pre_host = (ns.host or "gcpu2.plumpos.com").lower()
    if ns.auto_launch_session and (not ns.cookies_file.exists() or not ns.headers_file.exists()):
        print("[WARN] auth files missing; launching session helper ...")
        maybe_refresh_session(
            enabled=True,
            already_refreshed=False,
            org=ns.org,
            host=pre_host,
            cookies_file=ns.cookies_file,
            headers_file=ns.headers_file,
            launch_url=ns.launch_url,
            headful=ns.session_headful,
        )

    sspk_meta = load_sspk_map(ns.store_mapping_file)
    cookies, hdr_meta = load_auth_files_or_refresh(pre_host)

    # If cookies exist but session cookie is missing/stale, try one startup refresh.
    if ns.auto_launch_session and not any(k.lower().startswith("jsessionid") for k in cookies):
        print("[WARN] no JSESSIONID in cookie file; launching session helper ...")
        pre_host = (ns.host or str(hdr_meta.get("host", "")).strip().lower() or "gcpu2.plumpos.com")
        refreshed = maybe_refresh_session(
            enabled=True,
            already_refreshed=False,
            org=ns.org,
            host=pre_host,
            cookies_file=ns.cookies_file,
            headers_file=ns.headers_file,
            launch_url=ns.launch_url,
            headful=ns.session_headful,
        )
        if refreshed:
            cookies, hdr_meta = load_auth_files_or_refresh(pre_host)

    selected_app = cookies.get("selectedApp")
    meta = parse_selected_app(selected_app) if selected_app else {}

    store_ids: List[int] = []
    if ns.stores:
        store_ids.extend(parse_store_ids(ns.stores))
    if ns.stores_file:
        store_ids.extend(parse_store_file(ns.stores_file))
    if ns.all_from_store_mapping:
        store_ids.extend(sorted(sspk_meta.keys()))
    if not store_ids:
        # default to the currently-selected store in session
        store_ids = [int(meta.get("selectedSite", meta.get("ssPK", 0)))]

    # preserve order while de-duplicating
    seen: set[int] = set()
    store_ids = [s for s in store_ids if not (s in seen or seen.add(s))]
    store_ids = [s for s in store_ids if s > 0]
    if not store_ids:
        raise SystemExit("No valid store ids (ssPK) resolved.")

    header_host = str(hdr_meta.get("host", "")).strip().lower()
    inferred_host = infer_host_from_cookies(cookies)
    primary_host = (ns.host or header_host or inferred_host or "gcpu2.plumpos.com").lower()
    secondary_host = fallback_host(primary_host)
    if not ns.host_fallback:
        secondary_host = None

    busi_date_dir = ns.out_dir / ns.busi_date.replace("/", "-")
    busi_date_dir.mkdir(parents=True, exist_ok=True)

    print(f"[INFO] URL: https://{primary_host}{LABOR_PATH}")
    print(f"[INFO] Date: {ns.busi_date}")
    print(f"[INFO] Stores: {store_ids}")
    chosen = ns.host or header_host or inferred_host
    if inferred_host and chosen and str(chosen).lower() != inferred_host:
        print(
            f"[WARN] Cookie/session appears tied to {inferred_host}, "
            f"but selected host is {chosen}. This commonly causes 401."
        )

    summary_rows: List[Dict[str, Any]] = []
    session_refreshed = False
    with requests.Session() as sess:
        send_cookies = cookies if ns.full_cookie_jar else build_cookie_subset(cookies)
        sess.cookies.update(send_cookies)
        cookie_header = build_cookie_header(send_cookies)
        if ns.debug:
            cookie_keys = sorted(send_cookies.keys())
            print(f"[DEBUG] sending {len(cookie_keys)} cookies: {cookie_keys}")
            print(f"[DEBUG] cookie header length: {len(cookie_header)}")
        for store_id in store_ids:
            payload = build_payload(ns.busi_date)
            sel_hash = build_sel_hash(
                store_id=store_id,
                meta=meta,
                w_index=ns.w_index,
                mid=ns.mid,
                is_sso_multiple_org_exists=ns.is_sso_multiple_org_exists,
            )

            try:
                resp, host_used, url, _headers = post_with_host_fallback(
                    sess=sess,
                    payload=payload,
                    primary_host=primary_host,
                    secondary_host=secondary_host,
                    path=LABOR_PATH,
                    cookie_header=cookie_header,
                    store_id=store_id,
                    sel_hash=sel_hash,
                )
            except RequestException as exc:
                print(f"[ERR] store={store_id} request failed: {exc}")
                continue

            if resp.status_code == 401 and ns.refresh_on_401:
                refreshed = maybe_refresh_session(
                    enabled=True,
                    already_refreshed=session_refreshed,
                    org=ns.org,
                    host=host_used,
                    cookies_file=ns.cookies_file,
                    headers_file=ns.headers_file,
                    launch_url=ns.launch_url,
                    headful=ns.session_headful,
                )
                if refreshed:
                    session_refreshed = True
                    cookies, hdr_meta = load_auth_files_or_refresh(host_used)
                    send_cookies = cookies if ns.full_cookie_jar else build_cookie_subset(cookies)
                    sess.cookies.clear()
                    sess.cookies.update(send_cookies)
                    cookie_header = build_cookie_header(send_cookies)
                    if ns.debug:
                        cookie_keys = sorted(send_cookies.keys())
                        print(f"[DEBUG] after refresh sending {len(cookie_keys)} cookies: {cookie_keys}")
                        print(f"[DEBUG] after refresh cookie header length: {len(cookie_header)}")
                    print(f"[WARN] retrying store={store_id} after session refresh ...")
                    try:
                        resp, host_used, url, _headers = post_with_host_fallback(
                            sess=sess,
                            payload=payload,
                            primary_host=primary_host,
                            secondary_host=secondary_host,
                            path=LABOR_PATH,
                            cookie_header=cookie_header,
                            store_id=store_id,
                            sel_hash=sel_hash,
                        )
                    except RequestException as exc:
                        print(f"[ERR] store={store_id} retry failed after refresh: {exc}")
                        continue

            response_headers = short_headers(dict(resp.headers))
            try:
                parsed = resp.json()
            except ValueError:
                parsed = {}

            (
                labor_hours,
                labor_cost,
                labor_pct_net_sales,
                guest_per_labor_hour,
                orders_per_labor_hour,
                source_field,
                raw_plum_dsr,
            ) = extract_labor_metrics(parsed, ns.busi_date)
            no_data = _is_no_data(parsed, labor_hours, labor_cost)

            meta_row = sspk_meta.get(store_id, {})
            row = {
                "ssPK": store_id,
                "store_id": meta_row.get("store_id", ""),
                "org": meta_row.get("org", ""),
                "busiDate": ns.busi_date,
                "status_code": resp.status_code,
                "host_used": host_used,
                "action_used": LABOR_ACTION_ID,
                "url_used": url,
                "labor_hours": labor_hours,
                "labor_cost": labor_cost,
                "labor_pct_net_sales": labor_pct_net_sales,
                "guest_per_labor_hour": guest_per_labor_hour,
                "orders_per_labor_hour": orders_per_labor_hour,
                "labor_source_field": source_field,
                "no_data": str(bool(no_data)).lower(),
                "raw_plum_dsr": json.dumps(raw_plum_dsr, separators=(",", ":"), ensure_ascii=True)
                if raw_plum_dsr
                else "",
            }
            summary_rows.append(row)

            print(f"[{resp.status_code}] store={store_id} host={host_used}")
            if ns.debug or resp.status_code >= 400:
                print(f"  headers: {json.dumps(response_headers, ensure_ascii=True)}")
                if not resp.text:
                    print("  body: <empty>")
                else:
                    body_preview = resp.text[:400].replace("\n", " ")
                    print(f"  body: {body_preview}")

    summary_path = busi_date_dir / "onefile.csv"
    with summary_path.open("w", newline="", encoding="utf-8") as fh:
        if summary_rows:
            writer = csv.DictWriter(fh, fieldnames=list(summary_rows[0].keys()))
            writer.writeheader()
            writer.writerows(summary_rows)
    print(f"[OK] Labor summary -> {summary_path}")
    for row in summary_rows:
        print(
            f"  ssPK={row['ssPK']} labor_hours={row['labor_hours']} "
            f"labor_cost={row['labor_cost']} status={row['status_code']}"
        )


if __name__ == "__main__":
    main()
