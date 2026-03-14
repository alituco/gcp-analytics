#!/usr/bin/env python3
"""
Harvest Plum POS app-session cookies using an existing Chrome profile.

This helper validates the captured browser session by replaying:
  POST /hwot007/rest/auth/ajax/EOCustUser.custAppStoreList

Outputs
-------
../data/cookies.json  – cookie jar
../data/headers.json  – {"host": "<gcpu-host>", "csrf": "<optional>"}
"""

from __future__ import annotations

import base64
import json
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.error import HTTPError, URLError
from urllib.parse import unquote
from urllib.request import Request, urlopen
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from webdriver_manager.chrome import ChromeDriverManager

# ─── EDIT ME ────────────────────────────────────────────────────────────────
USER_DATA_DIR = str(Path.home() / "chrome-profiles" / "plumpos")  # <― ①
PROFILE_DIR = "Default"  # <― ②
SSO_URL = "https://growthsso.altametrics.com/hwsso/#/login"
DEFAULT_LAUNCH_URL = (
    "https://gcpu2.plumpos.com/hwot007/#/hw/en/"
    "eyJpc1NTT011bHRpcGxlT3JnRXhpc3RzIjp0cnVlLCJzaG93UHN3ZEV4cGlyeU1zZyI6ZmFsc2Us"
    "ImRheXNUb1Bzd2RFeHBpcmUiOjM2NSwiaXNNb2JMb2dpbiI6ZmFsc2UsIndJbmRleCI6MCwic2FQ"
    "SyI6MCwic2F1UEsiOjUyMzAzLCJzY3VQSyI6NTQ5NTMsInNjUEsiOjEyMDAyLCJzY2NQSyI6MTIw"
    "MDIsInNzUEsiOjU4NzEsInJpZCI6IjAuODYifQ==/launch-app"
)
# ────────────────────────────────────────────────────────────────────────────

SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
DATA_DIR = SCRAPER_ROOT / "data"

COOKIES_OUT = DATA_DIR / "cookies.json"
HEADERS_OUT = DATA_DIR / "headers.json"
PROBE_PATH = "/hwot007/rest/auth/ajax/EOCustUser.custAppStoreList"
PROBE_ACTION_ID = "EOCustUser_custAppStoreList"
VALID_HOSTS = {"gcpu1.plumpos.com", "gcpu2.plumpos.com"}
HOST_RE = re.compile(r"https://(gcpu[0-9]+\.plumpos\.com)(?:/|$)", re.I)
HW_CONTEXT_RE = re.compile(
    r"https://(gcpu[0-9]+\.plumpos\.com)/hwot007/#/hw/en/([^/?#]+)/",
    re.I,
)
PLUMPOS_HOME_RE = re.compile(r"^https://(www\.)?plumpos\.com/?", re.I)


def is_login_url(url: str) -> bool:
    u = (url or "").strip().lower()
    return "#/login" in u or "/hwsso/#/login" in u or u.endswith("/login")


def start_driver(
    headful: bool,
    window_width: int,
    window_height: int,
) -> webdriver.Chrome:
    opts = Options()
    opts.add_argument(f"--user-data-dir={USER_DATA_DIR}")
    opts.add_argument(f"--profile-directory={PROFILE_DIR}")
    opts.add_argument(f"--window-size={window_width},{window_height}")
    opts.add_argument("--force-device-scale-factor=1")
    if not headful:
        opts.add_argument("--headless=new")  # Chrome 118+
    else:
        opts.add_argument("--start-maximized")
    opts.set_capability("goog:loggingPrefs", {"browser": "ALL"})
    return webdriver.Chrome(
        service=Service(ChromeDriverManager().install()),
        options=opts,
    )


def cookies_to_dict(driver: webdriver.Chrome) -> Dict[str, str]:
    return {c["name"]: c["value"] for c in driver.get_cookies()}


def switch_to_latest_window(driver: webdriver.Chrome) -> None:
    try:
        handles = driver.window_handles
        if handles:
            driver.switch_to.window(handles[-1])
    except Exception:
        pass


def normalize_gcpu_host(host: Optional[str]) -> Optional[str]:
    raw = (host or "").strip().lower()
    if raw in VALID_HOSTS:
        return raw
    return None


def fallback_host(host: Optional[str]) -> Optional[str]:
    h = normalize_gcpu_host(host)
    if h == "gcpu1.plumpos.com":
        return "gcpu2.plumpos.com"
    if h == "gcpu2.plumpos.com":
        return "gcpu1.plumpos.com"
    return None


def extract_host_from_url(url: str) -> Optional[str]:
    m = HOST_RE.search(url or "")
    if not m:
        return None
    return normalize_gcpu_host(m.group(1))


def infer_host_from_cookie_values(cookie_dict: Dict[str, str]) -> Optional[str]:
    for val in cookie_dict.values():
        if not isinstance(val, str):
            continue
        m = HOST_RE.search(unquote(val))
        if m:
            return normalize_gcpu_host(m.group(1))
    return None


def decode_hw_context_blob(blob: str) -> Dict[str, Any]:
    raw = unquote(blob or "").strip()
    if not raw:
        return {}
    candidate = raw.replace("-", "+").replace("_", "/")
    candidate += "=" * ((4 - len(candidate) % 4) % 4)
    try:
        decoded = base64.b64decode(candidate).decode("utf-8")
    except Exception:
        return {}
    try:
        obj = json.loads(decoded)
    except json.JSONDecodeError:
        return {}
    return obj if isinstance(obj, dict) else {}


def extract_selected_object_hash_from_url(
    url: str,
) -> Tuple[Optional[str], Optional[str], Dict[str, Any]]:
    m = HW_CONTEXT_RE.search(url or "")
    if not m:
        return None, None, {}
    host = normalize_gcpu_host(m.group(1))
    blob = m.group(2)
    return host, blob, decode_hw_context_blob(blob)


def xpath_literal(text: str) -> str:
    if "'" not in text:
        return f"'{text}'"
    if '"' not in text:
        return f'"{text}"'
    parts = text.split("'")
    tokens: List[str] = []
    for i, part in enumerate(parts):
        if part:
            tokens.append(f"'{part}'")
        if i != len(parts) - 1:
            tokens.append('"\'"')
    return f"concat({', '.join(tokens)})"


def maybe_pick_org(driver: webdriver.Chrome, org_hint: str | None, timeout: int = 20) -> None:
    if not org_hint:
        return
    target = org_hint.lower()
    phrases = [target]
    if target == "rusty":
        phrases = [
            "rusty taco's organization",
            "rusty taco’s organization",
            "rusty tacos organization",
            "rusty taco organization",
            "rusty",
        ]

    def click_continue_js() -> bool:
        try:
            return bool(
                driver.execute_script(
                    """
                    const words = ["continue", "next", "submit", "save", "go"];
                    const roots = [document];
                    const addShadowRoots = (root) => {
                      for (const el of root.querySelectorAll('*')) {
                        if (el.shadowRoot) roots.push(el.shadowRoot);
                      }
                    };
                    addShadowRoots(document);
                    for (const root of roots) {
                      const nodes = Array.from(root.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]'));
                      for (const n of nodes) {
                        const txt = ((n.textContent || n.value || "").trim().toLowerCase());
                        if (!words.some(w => txt.includes(w))) continue;
                        const r = n.getBoundingClientRect();
                        if (r.width < 2 || r.height < 2) continue;
                        n.click();
                        return true;
                      }
                    }
                    return false;
                    """
                )
            )
        except Exception:
            return False

    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        frame_indices = [None] + list(range(len(driver.find_elements(By.TAG_NAME, "iframe"))))
        for frame_idx in frame_indices:
            try:
                driver.switch_to.default_content()
                if frame_idx is not None:
                    frames = driver.find_elements(By.TAG_NAME, "iframe")
                    if frame_idx < len(frames):
                        driver.switch_to.frame(frames[frame_idx])
            except Exception:
                continue

            for phrase in phrases:
                xlit = xpath_literal(phrase)
                xpaths = [
                    f"//*[contains(normalize-space(translate(., 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')), {xlit})]",
                    f"//button[contains(normalize-space(translate(., 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')), {xlit})]",
                    f"//a[contains(normalize-space(translate(., 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')), {xlit})]",
                    f"//*[@role='button' and contains(normalize-space(translate(., 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')), {xlit})]",
                ]
                for xp in xpaths:
                    matches = driver.find_elements(By.XPATH, xp)
                    for el in matches:
                        try:
                            if not el.is_displayed():
                                continue
                            driver.execute_script(
                                "arguments[0].scrollIntoView({block:'center'});",
                                el,
                            )
                            driver.execute_script("arguments[0].click();", el)
                            click_continue_js()
                            driver.switch_to.default_content()
                            print(f"[•] selected org/app option matching: {phrase!r}")
                            time.sleep(0.8)
                            return
                        except Exception:
                            continue
        try:
            clicked = driver.execute_script(
                """
                const phrases = arguments[0];
                const roots = [document];
                const addShadowRoots = (root) => {
                  for (const el of root.querySelectorAll('*')) {
                    if (el.shadowRoot) roots.push(el.shadowRoot);
                  }
                };
                addShadowRoots(document);
                for (const root of roots) {
                  const nodes = Array.from(root.querySelectorAll('button,a,[role="button"],div,span,label,input'));
                  for (const n of nodes) {
                    const t = (n.textContent || n.value || '').trim().toLowerCase();
                    if (!phrases.some(p => t.includes(p))) continue;
                    const r = n.getBoundingClientRect();
                    if (r.width < 2 || r.height < 2) continue;
                    const c = n.closest('button,a,[role="button"],label,li,div') || n;
                    c.click();
                    const inp = c.querySelector?.('input[type="radio"],input[type="checkbox"]');
                    if (inp) inp.click();
                    return true;
                  }
                }
                return false;
                """,
                phrases,
            )
            if clicked:
                click_continue_js()
                print(f"[•] selected org/app option via JS fallback: {org_hint!r}")
                time.sleep(0.8)
                return
        except Exception:
            pass
        time.sleep(0.3)


def maybe_pass_cust_lang_page(driver: webdriver.Chrome, timeout: int = 20) -> None:
    clicks = [
        "//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'continue')]",
        "//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'next')]",
        "//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'save')]",
        "//button[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'submit')]",
        "//a[contains(translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'continue')]",
    ]
    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        url = (driver.current_url or "").lower()
        if "custlangpage" not in url:
            return
        for xp in clicks:
            els = driver.find_elements(By.XPATH, xp)
            for el in els:
                try:
                    if not el.is_displayed():
                        continue
                    driver.execute_script("arguments[0].click();", el)
                    time.sleep(0.5)
                except Exception:
                    continue
        time.sleep(0.3)


def maybe_click_plumpos_login(driver: webdriver.Chrome, timeout: int = 8) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        cur = (driver.current_url or "").strip()
        if not PLUMPOS_HOME_RE.match(cur):
            return True
        try:
            clicked = driver.execute_script(
                """
                const words = ['login', 'log in', 'sign in'];
                const nodes = Array.from(document.querySelectorAll('a,button,[role="button"],input[type="button"],input[type="submit"]'));
                for (const n of nodes) {
                  const txt = ((n.textContent || n.value || '').trim().toLowerCase());
                  if (!words.some(w => txt.includes(w))) continue;
                  const r = n.getBoundingClientRect();
                  if (r.width < 2 || r.height < 2) continue;
                  n.click();
                  return true;
                }
                return false;
                """
            )
            if clicked:
                print("[•] clicked Login on plumpos.com")
                time.sleep(1.0)
                return True
        except Exception:
            pass
        time.sleep(0.3)
    return False


def maybe_click_rusty_org_card(driver: webdriver.Chrome, timeout: int = 10) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        try:
            clicked = driver.execute_script(
                """
                const normalize = (s) => (s || '').toLowerCase().replace(/\\s+/g, ' ').trim();
                const targets = [
                  "rusty taco's organization",
                  "rusty taco’s organization"
                ];
                const h4s = Array.from(document.querySelectorAll('h4'));
                for (const h4 of h4s) {
                  const t = normalize(h4.textContent);
                  if (!targets.includes(t)) continue;
                  let node = h4;
                  for (let i = 0; i < 8 && node; i++, node = node.parentElement) {
                    if (node.matches?.('button,a,[role=\"button\"],label,li,div,[class*=\"org\"],[class*=\"card\"]')) {
                      node.click();
                      return true;
                    }
                  }
                  const wrap = h4.parentElement?.querySelector?.('.org_img_wrapper');
                  if (wrap) { wrap.click(); return true; }
                  h4.click();
                  return true;
                }
                return false;
                """
            )
            if clicked:
                print("[•] clicked org card: Rusty Taco's Organization")
                time.sleep(0.8)
                return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


def maybe_accept_resolution_warning(driver: webdriver.Chrome, timeout: float = 5) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        try:
            clicked = driver.execute_script(
                """
                const body = (document.body?.innerText || '').toLowerCase();
                const hasWarning =
                  (body.includes('1200') && body.includes('800')) ||
                  body.includes('screen resolution') ||
                  body.includes('recommended resolution');
                if (!hasWarning) return false;

                const words = ['ok', 'okay', 'continue', 'proceed', 'got it', 'close'];
                const nodes = Array.from(document.querySelectorAll(
                  'button,a,[role="button"],input[type="button"],input[type="submit"]'
                ));
                for (const n of nodes) {
                  const txt = ((n.textContent || n.value || '').trim().toLowerCase());
                  if (!words.some(w => txt.includes(w))) continue;
                  const r = n.getBoundingClientRect();
                  if (r.width < 2 || r.height < 2) continue;
                  n.click();
                  return true;
                }
                return false;
                """
            )
            if clicked:
                print("[•] dismissed resolution warning popup")
                time.sleep(0.3)
                return True
        except Exception:
            pass
        time.sleep(0.2)
    return False


def force_gcpu_host(url: str, host: str) -> str:
    target = normalize_gcpu_host(host)
    if not target:
        return url
    return re.sub(r"gcpu[0-9]+\.plumpos\.com", target, url, flags=re.I)


def redirect_if_plumpos_home(
    driver: webdriver.Chrome,
    launch_url: str,
    plumpos_hits: int,
    pinned_host: Optional[str] = None,
    force_launch_redirect: bool = True,
) -> tuple[bool, str, int]:
    switch_to_latest_window(driver)
    cur = (driver.current_url or "").strip()
    if PLUMPOS_HOME_RE.match(cur):
        plumpos_hits += 1
        if maybe_click_plumpos_login(driver, timeout=4):
            return True, launch_url, plumpos_hits
        if not force_launch_redirect:
            print("[•] landed on plumpos.com; waiting for native redirect/login")
            time.sleep(0.6)
            return True, launch_url, plumpos_hits
        target = launch_url
        if plumpos_hits > 1:
            if pinned_host:
                target = force_gcpu_host(launch_url, pinned_host)
            else:
                target = force_gcpu_host(
                    launch_url,
                    fallback_host(extract_host_from_url(launch_url) or "gcpu2.plumpos.com")
                    or "gcpu2.plumpos.com",
                )
            if target != launch_url:
                print(f"[•] redirect loop detected ({plumpos_hits}); switching host in launch URL")
                launch_url = target
        print(f"[•] landed on plumpos.com; redirecting to launch URL: {launch_url}")
        driver.get(launch_url)
        time.sleep(0.8)
        return True, launch_url, plumpos_hits
    return False, launch_url, plumpos_hits


def is_post_org_app_context(url: str) -> bool:
    lower = (url or "").lower()
    if "/hwot007/hwposdashboard/" in lower:
        return True
    if "/appredirection" in lower:
        return True
    _host, _blob, selected_obj = extract_selected_object_hash_from_url(url)
    return bool(selected_obj)


def build_cookie_header(cookie_dict: Dict[str, str]) -> str:
    pairs: List[str] = []
    for key, value in cookie_dict.items():
        if value is None:
            continue
        pairs.append(f"{key}={value}")
    return "; ".join(pairs)


def read_user_agent(driver: webdriver.Chrome) -> str:
    try:
        ua = str(driver.execute_script("return navigator.userAgent") or "").strip()
    except Exception:
        ua = ""
    return ua or "Mozilla/5.0"


def collect_csrf_candidates(driver: webdriver.Chrome, cookie_dict: Dict[str, str]) -> List[str]:
    out: List[str] = []

    def add(value: Any) -> None:
        token = str(value or "").strip()
        if not token:
            return
        if token not in out:
            out.append(token)

    for key, value in cookie_dict.items():
        lk = str(key).lower()
        if "csrf" in lk or "xsrf" in lk:
            add(value)

    try:
        found = driver.execute_script(
            """
            return (() => {
              const out = [];
              const add = (v) => {
                if (v === null || v === undefined) return;
                const s = String(v).trim();
                if (!s) return;
                if (!out.includes(s)) out.push(s);
              };
              const names = [
                "csrf",
                "csrfToken",
                "csrf-token",
                "X-CSRF-Token",
                "x-csrf-token",
                "XSRF-TOKEN",
                "xsrf-token",
                "_csrf",
                "csrftoken"
              ];
              const stores = [window.localStorage, window.sessionStorage];
              for (const store of stores) {
                if (!store) continue;
                for (const name of names) {
                  try { add(store.getItem(name)); } catch (_) {}
                }
                for (let i = 0; i < store.length; i += 1) {
                  const key = store.key(i) || "";
                  const lower = key.toLowerCase();
                  if (!lower.includes("csrf") && !lower.includes("xsrf")) continue;
                  try { add(store.getItem(key)); } catch (_) {}
                }
              }
              for (const name of names) {
                try { add(window[name]); } catch (_) {}
              }
              return out;
            })();
            """
        )
        if isinstance(found, list):
            for token in found:
                add(token)
    except Exception:
        pass

    return out


def build_probe_payload(selected_object_hash: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(selected_object_hash, dict) or not selected_object_hash:
        raise ValueError("selectedObjectHash missing from launch-app context")
    header_id = selected_object_hash.get("scuPK")
    if header_id in (None, ""):
        raise ValueError("selectedObjectHash.scuPK missing from launch-app context")
    return {
        "queryParamHash": {
            "actionID": PROBE_ACTION_ID,
            "headerID": header_id,
            "langId": "en",
        },
        "selectedObjectHash": selected_object_hash,
    }


def build_probe_headers(
    host: str,
    cookie_header: str,
    user_agent: str,
    csrf_token: str,
) -> Dict[str, str]:
    headers = {
        "User-Agent": user_agent,
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json;charset=utf-8",
        "Origin": f"https://{host}",
        "Referer": f"https://{host}/hwot007/",
        "Connection": "keep-alive",
        "Cookie": cookie_header,
        "X-Requested-With": "XMLHttpRequest",
    }
    if csrf_token:
        headers["csrf"] = csrf_token
        headers["X-CSRF-Token"] = csrf_token
    return headers


def run_validation_probe(
    hosts: List[str],
    selected_object_hash: Dict[str, Any],
    cookie_dict: Dict[str, str],
    csrf_candidates: List[str],
    user_agent: str,
) -> Tuple[Optional[str], str]:
    payload = build_probe_payload(selected_object_hash)
    body = json.dumps(payload, separators=(",", ":"))
    cookie_header = build_cookie_header(cookie_dict)
    if not cookie_header:
        return None, ""

    unique_hosts: List[str] = []
    for host in hosts:
        norm = normalize_gcpu_host(host)
        if norm and norm not in unique_hosts:
            unique_hosts.append(norm)

    tokens: List[str] = []
    for token in csrf_candidates:
        t = str(token or "").strip()
        if t and t not in tokens:
            tokens.append(t)
    if "" not in tokens:
        tokens.append("")

    for host in unique_hosts:
        url = f"https://{host}{PROBE_PATH}"
        for token in tokens:
            token_kind = "set" if token else "empty"
            print(f"[probe] host={host} csrf={token_kind} -> POST {PROBE_PATH}")
            headers = build_probe_headers(
                host=host,
                cookie_header=cookie_header,
                user_agent=user_agent,
                csrf_token=token,
            )
            try:
                req = Request(
                    url=url,
                    data=body.encode("utf-8"),
                    headers=headers,
                    method="POST",
                )
                with urlopen(req, timeout=45) as resp:
                    status = int(resp.getcode() or 0)
            except HTTPError as exc:
                status = int(exc.code or 0)
            except URLError as exc:
                print(f"[probe] host={host} request failed: {exc}")
                break

            print(f"[probe] host={host} status={status}")
            if status == 200:
                return host, token
            if status not in {401, 403}:
                break
    return None, ""


def main() -> None:
    import argparse
    import textwrap

    ap = argparse.ArgumentParser(
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description=textwrap.dedent(
            """\
            Collect app-session cookies from Chrome profile and validate with a real Plum API probe.
            """
        ),
    )
    ap.add_argument(
        "--headful",
        action="store_true",
        help="open a visible browser window (default: headless)",
    )
    ap.add_argument(
        "--org",
        default="rusty",
        help="org/app text to click on chooser screen (default: rusty)",
    )
    ap.add_argument(
        "--host",
        default=None,
        help="prefer app host (gcpu1.plumpos.com or gcpu2.plumpos.com); probe will fallback if needed",
    )
    ap.add_argument(
        "--launch-url",
        default=SSO_URL,
        help="starting URL (default: SSO login); launch-app URL is also accepted",
    )
    ap.add_argument(
        "--cookies-file",
        type=Path,
        default=COOKIES_OUT,
        help="path to write cookies JSON",
    )
    ap.add_argument(
        "--headers-file",
        type=Path,
        default=HEADERS_OUT,
        help="path to write headers JSON",
    )
    ap.add_argument(
        "--window-width",
        type=int,
        default=1400,
        help="Chrome window width for headful mode (default: 1400)",
    )
    ap.add_argument(
        "--window-height",
        type=int,
        default=900,
        help="Chrome window height for headful mode (default: 900)",
    )
    ap.add_argument(
        "--freeze-refresh-seconds",
        type=float,
        default=30.0,
        help="if browser state is unchanged for this many seconds, force refresh (default: 30)",
    )
    ns = ap.parse_args()

    pinned_host = normalize_gcpu_host(ns.host)
    if ns.host and not pinned_host:
        raise SystemExit("--host must be gcpu1.plumpos.com or gcpu2.plumpos.com")

    drv = start_driver(
        headful=ns.headful,
        window_width=max(ns.window_width, 1200),
        window_height=max(ns.window_height, 800),
    )
    try:
        start_url = (ns.launch_url or SSO_URL).strip() or SSO_URL
        active_launch_url = (
            start_url if "/launch-app" in start_url.lower() else DEFAULT_LAUNCH_URL
        )
        if pinned_host:
            start_url = force_gcpu_host(start_url, pinned_host)
            active_launch_url = force_gcpu_host(active_launch_url, pinned_host)

        plumpos_hits = 0
        print(f"[•] opening start URL: {start_url}")
        drv.get(start_url)

        reached_session_context = False
        org_selection_done = False
        org_click_attempts = 0
        next_org_click_at = 0.0
        latest_context: Dict[str, Any] = {}
        latest_blob: Optional[str] = None
        latest_host_from_context: Optional[str] = None
        freeze_refresh_seconds = max(float(ns.freeze_refresh_seconds), 5.0)
        last_progress_at = time.time()
        last_signature: Optional[Tuple[str, bool, bool]] = None
        refresh_count = 0

        for _ in range(180):
            switch_to_latest_window(drv)
            pre_cur = (drv.current_url or "").strip()
            if is_post_org_app_context(pre_cur):
                org_selection_done = True

            _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(
                drv,
                active_launch_url,
                plumpos_hits,
                pinned_host,
                force_launch_redirect=not org_selection_done,
            )
            maybe_pass_cust_lang_page(drv, timeout=1)
            maybe_accept_resolution_warning(drv, timeout=0.6)

            switch_to_latest_window(drv)
            mid_cur = (drv.current_url or "").strip()
            if is_post_org_app_context(mid_cur):
                org_selection_done = True

            if not org_selection_done and time.time() >= next_org_click_at:
                if (ns.org or "").strip().lower() == "rusty":
                    maybe_click_rusty_org_card(drv, timeout=1)
                maybe_pick_org(drv, ns.org, timeout=1)
                org_click_attempts += 1
                if org_click_attempts % 10 == 0:
                    print(
                        "[•] still waiting for org/app context; "
                        f"org click retries={org_click_attempts}"
                    )
                # Keep retrying org selection while waiting for app context,
                # but throttle attempts to avoid hammering dynamic UI.
                next_org_click_at = time.time() + 1.0

            switch_to_latest_window(drv)
            cur = (drv.current_url or "").strip()
            host_from_cur, blob, selected_obj = extract_selected_object_hash_from_url(cur)
            if host_from_cur:
                latest_host_from_context = host_from_cur
            if blob:
                latest_blob = blob
            if selected_obj:
                latest_context = selected_obj

            jar = cookies_to_dict(drv)
            has_jsession = any(k.lower().startswith("jsessionid") for k in jar)
            signature = (cur, has_jsession, bool(selected_obj))
            if signature != last_signature:
                last_signature = signature
                last_progress_at = time.time()

            stalled_for = time.time() - last_progress_at
            if stalled_for >= freeze_refresh_seconds:
                refresh_count += 1
                print(
                    "[WARN] browser appears stuck "
                    f"(no progress for {int(stalled_for)}s); refreshing page "
                    f"(count={refresh_count}, url={cur or '<empty>'})"
                )
                try:
                    drv.refresh()
                    time.sleep(1.0)
                except Exception as exc:
                    print(f"[WARN] refresh failed: {exc}")
                # Give org/app click routines another chance immediately after refresh.
                next_org_click_at = 0.0
                last_progress_at = time.time()
                continue

            if selected_obj and has_jsession and not is_login_url(cur):
                reached_session_context = True
                break
            time.sleep(0.5)

        switch_to_latest_window(drv)
        final_url = (drv.current_url or "").strip()
        if is_login_url(final_url):
            print(f"[!] still on login page after flow: {final_url}")
            raise SystemExit(
                "Session is not authenticated. Sign in with this Chrome profile, then rerun helper."
            )
        if not reached_session_context:
            raise SystemExit(
                "Did not reach post-org app context with decoded session data; aborting."
            )
        if not latest_context:
            raise SystemExit(
                "Could not decode selectedObjectHash from post-org app URL; aborting."
            )

        jar = cookies_to_dict(drv)
        if not any(k.lower().startswith("jsessionid") for k in jar):
            raise SystemExit("No JSESSIONID cookie found; aborting.")
        jar.setdefault("selectedApp", "null")

        csrf_candidates = collect_csrf_candidates(drv, jar)
        print(f"[•] csrf candidates found: {len(csrf_candidates)}")
        if latest_blob:
            print(f"[•] launch context blob decoded (len={len(latest_blob)})")

        live_host = extract_host_from_url(final_url) or latest_host_from_context
        inferred_host = infer_host_from_cookie_values(jar)
        primary_host = pinned_host or live_host or inferred_host or "gcpu2.plumpos.com"
        secondary_host = fallback_host(primary_host)
        hosts_to_try = [primary_host]
        if secondary_host and secondary_host not in hosts_to_try:
            hosts_to_try.append(secondary_host)

        print(f"[•] probe host order: {hosts_to_try}")
        validated_host, validated_token = run_validation_probe(
            hosts=hosts_to_try,
            selected_object_hash=latest_context,
            cookie_dict=jar,
            csrf_candidates=csrf_candidates,
            user_agent=read_user_agent(drv),
        )
        if not validated_host:
            raise SystemExit(
                "Session validation probe failed on both hosts; not writing cookies/headers."
            )

        host = validated_host
        token = validated_token

        ns.cookies_file.parent.mkdir(parents=True, exist_ok=True)
        ns.headers_file.parent.mkdir(parents=True, exist_ok=True)
        ns.cookies_file.write_text(json.dumps(jar, indent=2))
        ns.headers_file.write_text(json.dumps({"csrf": token, "host": host}, indent=2))
        print(f"✔ cookies saved to {ns.cookies_file}")
        print(f"✔ csrf  = {token or '<empty>'}")
        print(f"✔ host  = {host}")
        print(f"✔ final_url = {final_url or '<empty>'}")
    finally:
        drv.quit()


if __name__ == "__main__":
    main()
