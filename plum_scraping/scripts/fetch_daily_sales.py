#!/usr/bin/env python3
"""
Fetch Plum POS dashboard JSON from:
  POST /hwot007/rest/auth/ajax/EOSiteMain_posDashBoard

Runs for one or many stores (ssPK values).

Examples
--------
python3 singleordertest.py --busi-date 03/09/2026
python3 singleordertest.py --busi-date 03/09/2026 --stores 2621,5522,3769
python3 singleordertest.py --busi-date 03/09/2026 --stores-file store_ids.txt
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
REPORT_VARIANTS = {
    "weekly": (
        "EOSiteCSGroup_weeklyCashReportData",
        "/hwot007/rest/auth/ajax/EOSiteCSGroup_weeklyCashReportData",
    ),
    "dashboard": (
        "EOSiteMain_posDashBoard",
        "/hwot007/rest/auth/ajax/EOSiteMain_posDashBoard",
    ),
}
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


def normalize_money(v: Any) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        # Plum dashboard commonly returns cents as int.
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
        # If string is integer-like and large, treat as cents.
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
        if not (v == v):  # NaN check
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
        if not (n == n):  # NaN check
            return None
        return max(int(round(n)), 0)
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


def _has_sales_hint(row: Dict[str, Any]) -> bool:
    for key in row.keys():
        k = str(key).lower()
        if "net" in k and ("sale" in k or "amount" in k):
            return True
        if "gross" in k and ("sale" in k or "amount" in k):
            return True
    return False


def extract_day_row(payload: Dict[str, Any], busi_date: str) -> Dict[str, Any]:
    data = payload.get("responseResult", {}).get("result", {}).get("data", payload)
    search_root: Any = data if isinstance(data, (dict, list)) else payload

    # Weekly cash report responses are a list of day objects.
    # Always prefer the matching day's cshMain rollup over day-part detail rows.
    if isinstance(data, list):
        for day in data:
            if not isinstance(day, dict):
                continue
            csh_main = day.get("cshMain")
            if isinstance(csh_main, dict) and _matches_busi_date(csh_main, busi_date):
                return csh_main
        for day in data:
            if isinstance(day, dict) and _matches_busi_date(day, busi_date):
                return day

    if isinstance(data, dict):
        day_rows = data.get("dayDetailArray")
        if isinstance(day_rows, list):
            for row in day_rows:
                if not isinstance(row, dict):
                    continue
                csh_main = row.get("cshMain")
                if isinstance(csh_main, dict) and _matches_busi_date(csh_main, busi_date):
                    return csh_main
                if _matches_busi_date(row, busi_date):
                    return row

        # Some payloads return a single-day rollup at top-level data.
        csh_main = data.get("cshMain")
        if isinstance(csh_main, dict) and _matches_busi_date(csh_main, busi_date):
            return csh_main
        if _matches_busi_date(data, busi_date):
            return data

    # Generic fallback: first prefer rows with canonical daily sales.
    for row in _iter_dict_nodes(search_root):
        if _matches_busi_date(row, busi_date) and "sales" in row:
            return row
    for row in _iter_dict_nodes(search_root):
        if _matches_busi_date(row, busi_date) and _has_sales_hint(row):
            return row
    for row in _iter_dict_nodes(search_root):
        if _matches_busi_date(row, busi_date):
            return row

    return {}


def extract_net_sales(payload: Dict[str, Any], busi_date: str) -> Tuple[Optional[float], str, Optional[float]]:
    row = extract_day_row(payload, busi_date)
    if not row:
        return None, "no_matching_day_row", None

    # Prefer "sales" first. For Plum dashboard/weekly payloads this has proven
    # to be the canonical daily net sales field, while "netSales" can be a
    # different metric for some stores/views.
    for key in (
        "sales",
        "netSales",
        "net_sales",
        "netSale",
        "netSalesAmt",
        "netAmount",
    ):
        if key in row:
            net = normalize_money(row.get(key))
            gross = None
            for gross_key in ("grossSales", "gross_sales", "grossSale", "grossAmount"):
                if gross_key in row:
                    gross = normalize_money(row.get(gross_key))
                    break
            return net, key, gross

    for key in row.keys():
        k = str(key).lower()
        if "net" in k and ("sale" in k or "amount" in k):
            net = normalize_money(row.get(key))
            gross = None
            for gross_key in row.keys():
                gk = str(gross_key).lower()
                if "gross" in gk and ("sale" in gk or "amount" in gk):
                    gross = normalize_money(row.get(gross_key))
                    break
            return net, str(key), gross

    return None, "no_net_field", normalize_money(row.get("grossSales"))


def extract_tax_and_trans_count(
    payload: Dict[str, Any],
    busi_date: str,
) -> Tuple[Optional[float], Optional[int]]:
    row = extract_day_row(payload, busi_date)
    if not row:
        return None, None

    tax_value: Optional[float] = None
    for key in ("taxes", "tax", "revTax", "taxAmount", "totalTax"):
        if key in row:
            tax_value = normalize_money(row.get(key))
            if tax_value is not None:
                break

    trans_count: Optional[int] = None
    for key in ("transCount", "trans_count", "guestCount", "guest_count"):
        if key in row:
            trans_count = normalize_count(row.get(key))
            if trans_count is not None:
                break

    return tax_value, trans_count


def day_row_debug_fields(payload: Dict[str, Any], busi_date: str) -> Dict[str, Any]:
    row = extract_day_row(payload, busi_date)
    if not row:
        return {}
    keys = (
        "busiDate",
        "businessDate",
        "date",
        "sales",
        "netSales",
        "net_sales",
        "netSale",
        "netSalesAmt",
        "netAmount",
        "grossSales",
        "gross_sales",
        "grossSale",
        "grossAmount",
        "taxes",
        "tax",
        "revTax",
        "transCount",
        "trans_count",
        "guestCount",
    )
    out: Dict[str, Any] = {}
    for key in keys:
        if key in row:
            out[key] = row.get(key)
    return out


def build_sel_hash(
    store_id: int,
    meta: Dict[str, Any],
    w_index: Optional[int],
    mid: str,
    is_sso_multiple_org_exists: Optional[bool],
    validated_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if w_index is None:
        w_index = (validated_context or {}).get("wIndex", 0)
    if is_sso_multiple_org_exists is None:
        is_sso_multiple_org_exists = (validated_context or {}).get("isSSOMultipleOrgExists", True)
    if validated_context:
        # Account and franchise keys must come from this authenticated session.
        # Legacy captures below predate the helper's validated selection metadata.
        return {
            **validated_context,
            "ssPK": store_id,
            "wIndex": int(w_index),
            "mid": mid,
            "isSSOMultipleOrgExists": bool(is_sso_multiple_org_exists),
        }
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


def build_payload(
    busi_date: str,
    store_id: int,
    meta: Dict[str, Any],
    action_id: str,
    is_refresh: bool,
    w_index: Optional[int],
    mid: str,
    is_sso_multiple_org_exists: Optional[bool],
    validated_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    object_hash: Dict[str, Any] = {
        "busiDate": busi_date,
    }
    # Weekly endpoint is observed to use only busiDate in objectHash.
    # Keep isRefresh only for dashboard mode.
    if action_id == "EOSiteMain_posDashBoard":
        object_hash["isRefresh"] = is_refresh

    return {
        "queryParamHash": {
            "langId": "en",
            "actionID": action_id,
        },
        "objectHash": object_hash,
        "selectedObjectHash": build_sel_hash(
            store_id, meta, w_index, mid, is_sso_multiple_org_exists, validated_context
        ),
    }


def make_headers(host: str, csrf: str = "") -> Dict[str, str]:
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
    # Match the observed successful request style: mostly session + app prefs.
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
    # Your captured request can carry selectedApp=null; keep that shape if absent.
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
    for key, val in cookies.items():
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


def report_session_context(
    cookies: Dict[str, Any], headers: Dict[str, Any], host: Optional[str], host_fallback: bool,
) -> Tuple[Dict[str, Any], str, Optional[str]]:
    selected_app = cookies.get("selectedApp")
    meta = parse_selected_app(selected_app) if selected_app else {}
    validated_context = headers.get("selected_object_hash")
    if isinstance(validated_context, dict):
        meta.update(validated_context)
    primary = (host or str(headers.get("host") or "").strip() or infer_host_from_cookies(cookies)
               or "gcpu2.plumpos.com").lower()
    return meta, primary, fallback_host(primary) if host_fallback else None


def build_request_headers(
    host: str,
    csrf: str,
    send_csrf_headers: bool,
    cookie_header: str = "",
) -> Dict[str, str]:
    headers = make_headers(host, csrf)
    if cookie_header:
        headers["Cookie"] = cookie_header
    if send_csrf_headers and csrf:
        headers["X-CSRF-Token"] = csrf
        headers["csrf"] = csrf
    return headers


def post_with_host_fallback(
    sess: requests.Session,
    payload: Dict[str, Any],
    primary_host: str,
    secondary_host: Optional[str],
    path: str,
    csrf: str,
    send_csrf_headers: bool,
    cookie_header: str,
    store_id: int,
) -> Tuple[Response, str, str, Dict[str, str]]:
    host_used = primary_host
    url = f"https://{host_used}{path}"
    headers = build_request_headers(host_used, csrf, send_csrf_headers, cookie_header)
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
        headers = build_request_headers(host_used, csrf, send_csrf_headers, cookie_header)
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
        headers = build_request_headers(host_used, csrf, send_csrf_headers, cookie_header)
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
        print("[WARN] session refresh already attempted for this sales batch; skipping")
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


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--busi-date", required=True, help="MM/DD/YYYY (e.g. 03/09/2026)")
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
    ap.add_argument("--is-refresh", action="store_true", default=True)
    ap.add_argument("--w-index", type=int, default=None)
    ap.add_argument("--mid", default="Menu_ZipPosRpt_Dashboard")
    ap.add_argument(
        "--is-sso-multiple-org-exists",
        action=argparse.BooleanOptionalAction,
        default=None,
    )
    ap.add_argument(
        "--out-dir",
        type=Path,
        default=OUT_DIR,
        help="base output dir; writes one summary file to <out-dir>/<MM-DD-YYYY>/onefile.csv",
    )
    ap.add_argument("--debug", action="store_true")
    ap.add_argument(
        "--report-source",
        choices=["auto", "weekly", "dashboard"],
        default="auto",
        help="which Plum report endpoint to use (auto tries weekly then dashboard)",
    )
    ap.add_argument(
        "--full-cookie-jar",
        action="store_true",
        help="send all cookies from file; default sends a cURL-like minimal subset",
    )
    ap.add_argument(
        "--send-csrf-headers",
        action="store_true",
        help="include csrf headers (off by default to match your captured cURL)",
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
    csrf = str(hdr_meta.get("csrf", "") or "")
    if csrf and "csrf" not in cookies:
        cookies["csrf"] = csrf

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
            csrf = str(hdr_meta.get("csrf", "") or "")
            if csrf and "csrf" not in cookies:
                cookies["csrf"] = csrf

    meta, primary_host, secondary_host = report_session_context(cookies, hdr_meta, ns.host, ns.host_fallback)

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

    if ns.report_source == "auto":
        report_modes = ["weekly", "dashboard"]
    else:
        report_modes = [ns.report_source]
    busi_date_dir = ns.out_dir / ns.busi_date.replace("/", "-")
    busi_date_dir.mkdir(parents=True, exist_ok=True)

    if ns.send_csrf_headers and not csrf:
        print("[WARN] --send-csrf-headers requested but no csrf is available; skipping csrf headers.")

    report_debug_urls = [f"https://{primary_host}{REPORT_VARIANTS[m][1]}" for m in report_modes]
    print(f"[INFO] URLs: {report_debug_urls}")
    print(f"[INFO] Date: {ns.busi_date}")
    print(f"[INFO] Stores: {store_ids}")
    print(f"[INFO] Report source: {ns.report_source}")
    inferred_host = infer_host_from_cookies(cookies)
    if inferred_host and primary_host != inferred_host:
        print(
            f"[WARN] Cookie/session appears tied to {inferred_host}, "
            f"but selected host is {primary_host}. This commonly causes 401."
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

        def request_store(store_id: int, action_id: str, path: str):
            payload = build_payload(
                busi_date=ns.busi_date,
                store_id=store_id,
                meta=meta,
                action_id=action_id,
                is_refresh=ns.is_refresh,
                w_index=ns.w_index,
                mid=ns.mid,
                is_sso_multiple_org_exists=ns.is_sso_multiple_org_exists,
                validated_context=hdr_meta.get("selected_object_hash"),
            )
            return post_with_host_fallback(
                sess=sess,
                payload=payload,
                primary_host=primary_host,
                secondary_host=secondary_host,
                path=path,
                csrf=csrf,
                send_csrf_headers=ns.send_csrf_headers,
                cookie_header=cookie_header,
                store_id=store_id,
            )

        for store_id in store_ids:
            best_row: Optional[Dict[str, Any]] = None

            for report_mode in report_modes:
                action_id, path = REPORT_VARIANTS[report_mode]
                try:
                    resp, host_used, url, _headers = request_store(store_id, action_id, path)
                except RequestException as exc:
                    print(f"[ERR] store={store_id} mode={report_mode} request failed: {exc}")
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
                        meta, primary_host, secondary_host = report_session_context(
                            cookies, hdr_meta, ns.host, ns.host_fallback
                        )
                        csrf = str(hdr_meta.get("csrf") or "")
                        if csrf:
                            cookies.setdefault("csrf", csrf)
                        send_cookies = cookies if ns.full_cookie_jar else build_cookie_subset(cookies)
                        sess.cookies.clear()
                        sess.cookies.update(send_cookies)
                        cookie_header = build_cookie_header(send_cookies)
                        if ns.debug:
                            cookie_keys = sorted(send_cookies.keys())
                            print(f"[DEBUG] after refresh sending {len(cookie_keys)} cookies: {cookie_keys}")
                            print(f"[DEBUG] after refresh cookie header length: {len(cookie_header)}")
                        print(f"[WARN] retrying store={store_id} mode={report_mode} after session refresh ...")
                        try:
                            resp, host_used, url, _headers = request_store(store_id, action_id, path)
                        except RequestException as exc:
                            print(
                                f"[ERR] store={store_id} mode={report_mode} retry failed after refresh: {exc}"
                            )
                            continue

                response_headers = short_headers(dict(resp.headers))
                try:
                    parsed = resp.json()
                except ValueError:
                    parsed = {}

                net_sales, net_source_field, gross_sales = extract_net_sales(parsed, ns.busi_date)
                tax, trans_count = extract_tax_and_trans_count(parsed, ns.busi_date)
                meta_row = sspk_meta.get(store_id, {})
                row = {
                    "ssPK": store_id,
                    "store_id": meta_row.get("store_id", ""),
                    "org": meta_row.get("org", ""),
                    "busiDate": ns.busi_date,
                    "status_code": resp.status_code,
                    "host_used": host_used,
                    "action_used": action_id,
                    "url_used": url,
                    "net_sales": net_sales,
                    "gross_sales": gross_sales,
                    "tax": tax,
                    "trans_count": trans_count,
                    "net_sales_source_field": net_source_field,
                }
                best_row = row

                print(f"[{resp.status_code}] store={store_id} host={host_used} mode={report_mode}")
                if ns.debug or resp.status_code >= 400:
                    print(f"  headers: {json.dumps(response_headers, ensure_ascii=True)}")
                    if not resp.text:
                        print("  body: <empty>")
                    else:
                        body_preview = resp.text[:400].replace("\n", " ")
                        print(f"  body: {body_preview}")
                if ns.debug and resp.status_code < 400:
                    dbg = day_row_debug_fields(parsed, ns.busi_date)
                    if dbg:
                        print(f"  day_row_fields: {json.dumps(dbg, ensure_ascii=True)}")

                # Successful extraction; don't try other modes.
                if resp.status_code < 400 and net_source_field not in {"no_matching_day_row", "no_net_field"}:
                    break

                # In auto mode, weekly may return different shape/no date row. Fall through to dashboard.
                if report_mode == "weekly" and ns.report_source == "auto":
                    print(f"[WARN] store={store_id} weekly mode did not yield net sales, trying dashboard ...")
                    continue

            if best_row is not None:
                summary_rows.append(best_row)

    summary_path = busi_date_dir / "onefile.csv"
    with summary_path.open("w", newline="", encoding="utf-8") as fh:
        if summary_rows:
            writer = csv.DictWriter(fh, fieldnames=list(summary_rows[0].keys()))
            writer.writeheader()
            writer.writerows(summary_rows)
    print(f"[OK] Net sales summary -> {summary_path}")
    for row in summary_rows:
        print(
            f"  ssPK={row['ssPK']} net_sales={row['net_sales']} "
            f"gross_sales={row['gross_sales']} status={row['status_code']}"
        )


if __name__ == "__main__":
    main()
