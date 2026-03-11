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
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote

import requests
from requests import RequestException


SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
DATA_DIR = SCRAPER_ROOT / "data"

COOKIES_FILE = DATA_DIR / "cookies.json"
HEADERS_FILE = DATA_DIR / "headers.json"
OUT_DIR = DATA_DIR
STORE_MAPPING_FILE = DATA_DIR / "plum_store_mapping.json"
SESSION_HELPER = SCRIPT_DIR / "plumpos_get_session_chrome.py"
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


def extract_day_row(payload: Dict[str, Any], busi_date: str) -> Dict[str, Any]:
    data = payload.get("responseResult", {}).get("result", {}).get("data", {})
    day_rows = data.get("dayDetailArray")
    if isinstance(day_rows, list):
        for row in day_rows:
            if isinstance(row, dict) and row.get("busiDate") == busi_date:
                return row
    # fallback: some payloads return a single-day rollup at top-level data
    if isinstance(data, dict) and data.get("busiDate") == busi_date:
        return data
    return {}


def extract_net_sales(payload: Dict[str, Any], busi_date: str) -> Tuple[Optional[float], str, Optional[float]]:
    row = extract_day_row(payload, busi_date)
    if not row:
        return None, "no_matching_day_row", None

    # Prefer explicit net-sales naming, then observed "sales" field.
    for key in ("netSales", "net_sales", "sales"):
        if key in row:
            net = normalize_money(row.get(key))
            gross = normalize_money(row.get("grossSales"))
            return net, key, gross
    return None, "no_net_field", normalize_money(row.get("grossSales"))


def build_payload(
    busi_date: str,
    store_id: int,
    meta: Dict[str, Any],
    is_refresh: bool,
    w_index: int,
    mid: str,
    is_sso_multiple_org_exists: bool,
) -> Dict[str, Any]:
    return {
        "queryParamHash": {
            "typeID": None,
            "id": None,
            "langId": "en",
            "actionID": "EOSiteMain_posDashBoard",
            "headerID": None,
            "includeMetaData": None,
            "serialID": None,
            "qualValueMap": None,
            "entityName": None,
            "isSession": None,
            "useReqLang": False,
        },
        "objectHash": {
            "busiDate": busi_date,
            "isRefresh": is_refresh,
        },
        "selectedObjectHash": {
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
        },
    }


def make_headers(host: str, csrf: str = "") -> Dict[str, str]:
    return {
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json",
        "Origin": f"https://{host}",
        "Referer": f"https://{host}/hwot007/hwPOSDashBoard/",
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
    if not enabled or already_refreshed:
        return False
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
        "--send-csrf-headers",
        action="store_true",
        help="include csrf headers (off by default to match your captured cURL)",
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
    cookies = load_json(ns.cookies_file)
    hdr_meta = load_json(ns.headers_file)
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
            cookies = load_json(ns.cookies_file)
            hdr_meta = load_json(ns.headers_file)
            csrf = str(hdr_meta.get("csrf", "") or "")
            if csrf and "csrf" not in cookies:
                cookies["csrf"] = csrf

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
    primary_url = f"https://{primary_host}/hwot007/rest/auth/ajax/EOSiteMain_posDashBoard"
    primary_headers = make_headers(primary_host, csrf)
    if ns.send_csrf_headers:
        if not csrf:
            print("[WARN] --send-csrf-headers requested but no csrf is available; skipping csrf headers.")
        else:
            primary_headers["X-CSRF-Token"] = csrf
            primary_headers["csrf"] = csrf
    busi_date_dir = ns.out_dir / ns.busi_date.replace("/", "-")
    busi_date_dir.mkdir(parents=True, exist_ok=True)

    print(f"[INFO] URL: {primary_url}")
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
        for store_id in store_ids:
            payload = build_payload(
                busi_date=ns.busi_date,
                store_id=store_id,
                meta=meta,
                is_refresh=ns.is_refresh,
                w_index=ns.w_index,
                mid=ns.mid,
                is_sso_multiple_org_exists=ns.is_sso_multiple_org_exists,
            )
            host_used = primary_host
            headers = primary_headers
            url = primary_url
            tried_fallback = False
            try:
                resp = sess.post(
                    url,
                    data=json.dumps(payload, separators=(",", ":")),
                    headers=headers,
                    timeout=45,
                )
            except RequestException as exc:
                if secondary_host:
                    tried_fallback = True
                    host_used = secondary_host
                    url = f"https://{secondary_host}/hwot007/rest/auth/ajax/EOSiteMain_posDashBoard"
                    headers = make_headers(secondary_host, csrf)
                    if ns.send_csrf_headers and csrf:
                        headers["X-CSRF-Token"] = csrf
                        headers["csrf"] = csrf
                    print(f"[WARN] primary host {primary_host} failed: {exc}")
                    print(f"       retrying store={store_id} on {secondary_host} ...")
                    try:
                        resp = sess.post(
                            url,
                            data=json.dumps(payload, separators=(",", ":")),
                            headers=headers,
                            timeout=45,
                        )
                    except RequestException as exc2:
                        print(f"[ERR] store={store_id} fallback host also failed: {exc2}")
                        continue
                else:
                    print(f"[ERR] store={store_id} request failed: {exc}")
                    continue

            if resp.status_code == 401 and secondary_host and host_used == primary_host:
                tried_fallback = True
                host_used = secondary_host
                url = f"https://{secondary_host}/hwot007/rest/auth/ajax/EOSiteMain_posDashBoard"
                headers = make_headers(secondary_host, csrf)
                if ns.send_csrf_headers and csrf:
                    headers["X-CSRF-Token"] = csrf
                    headers["csrf"] = csrf
                print(f"[WARN] 401 on {primary_host}; retrying store={store_id} on {secondary_host} ...")
                resp = sess.post(
                    url,
                    data=json.dumps(payload, separators=(",", ":")),
                    headers=headers,
                    timeout=45,
                )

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
                    # Reload auth artifacts, reset session cookies, and retry current store once.
                    cookies = load_json(ns.cookies_file)
                    hdr_meta = load_json(ns.headers_file)
                    csrf = str(hdr_meta.get("csrf", csrf) or "")
                    send_cookies = cookies if ns.full_cookie_jar else build_cookie_subset(cookies)
                    sess.cookies.clear()
                    sess.cookies.update(send_cookies)
                    headers = make_headers(host_used, csrf)
                    if ns.send_csrf_headers and csrf:
                        headers["X-CSRF-Token"] = csrf
                        headers["csrf"] = csrf
                    print(f"[WARN] retrying store={store_id} after session refresh ...")
                    resp = sess.post(
                        url,
                        data=json.dumps(payload, separators=(",", ":")),
                        headers=headers,
                        timeout=45,
                    )

            response_headers = short_headers(dict(resp.headers))
            try:
                parsed = resp.json()
            except ValueError:
                parsed = {}

            net_sales, net_source_field, gross_sales = extract_net_sales(parsed, ns.busi_date)
            meta_row = sspk_meta.get(store_id, {})
            summary_rows.append(
                {
                    "ssPK": store_id,
                    "store_id": meta_row.get("store_id", ""),
                    "org": meta_row.get("org", ""),
                    "busiDate": ns.busi_date,
                    "status_code": resp.status_code,
                    "host_used": host_used,
                    "net_sales": net_sales,
                    "gross_sales": gross_sales,
                    "net_sales_source_field": net_source_field,
                }
            )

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
    print(f"[OK] Net sales summary -> {summary_path}")
    for row in summary_rows:
        print(
            f"  ssPK={row['ssPK']} net_sales={row['net_sales']} "
            f"gross_sales={row['gross_sales']} status={row['status_code']}"
        )


if __name__ == "__main__":
    main()
