#!/usr/bin/env python3
"""
Harvest Plum POS app-session cookies using an existing Chrome profile.

Outputs
-------
../data/cookies.json  – cookie jar
../data/headers.json  – {"host": "<gcpu-host>", "csrf": "<optional>"}
"""

from __future__ import annotations
import json, re, time, sys
from pathlib import Path
from typing import Dict, Optional
from urllib.parse import unquote

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from webdriver_manager.chrome import ChromeDriverManager

# ─── EDIT ME ────────────────────────────────────────────────────────────────
USER_DATA_DIR  = str(Path.home() / "chrome-profiles" / "plumpos")   # <― ①
PROFILE_DIR    = "Default"                                          # <― ②
SSO_URL        = "https://growthsso.altametrics.com/hwsso/#/login"
DEFAULT_LAUNCH_URL = (
    "https://gcpu2.plumpos.com/hwot007/#/hw/en/"
    "eyJpc1NTT011bHRpcGxlT3JnRXhpc3RzIjp0cnVlLCJzaG93UHN3ZEV4cGlyeU1zZyI6ZmFsc2Us"
    "ImRheXNUb1Bzd2RFeHBpcmUiOjM2NSwiaXNNb2JMb2dpbiI6ZmFsc2UsIndJbmRleCI6MCwic2FQ"
    "SyI6MCwic2F1UEsiOjUyMzAzLCJzY3VQSyI6NTQ5NTMsInNjUEsiOjEyMDAyLCJzY2NQSyI6MTIw"
    "MDIsInNzUEsiOjU4NzEsInJpZCI6IjAuODYifQ==/launch-app"
)
PLUMPOS_REDIRECT_LAUNCH_URL = (
    "https://gcpu2.plumpos.com/hwot007/#/hw/en/"
    "eyJpc1NTT011bHRpcGxlT3JnRXhpc3RzIjp0cnVlLCJzaG93UHN3ZEV4cGlyeU1zZyI6ZmFsc2Us"
    "ImRheXNUb1Bzd2RFeHBpcmUiOjM2NSwiaXNNb2JMb2dpbiI6ZmFsc2UsIndJbmRleCI6MCwic2FQ"
    "SyI6MCwic2F1UEsiOjUyMzAzLCJzY3VQSyI6NTQ5NTMsInNjUEsiOjEyMDAyLCJzY2NQSyI6MTIw"
    "MDIsInNzUEsiOjU2NTR9/launch-app"
)
# ────────────────────────────────────────────────────────────────────────────

SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
DATA_DIR = SCRAPER_ROOT / "data"

COOKIES_OUT = DATA_DIR / "cookies.json"
HEADERS_OUT = DATA_DIR / "headers.json"
HOST_RE     = re.compile(r"https://(gcpu[0-9]+\.plumpos\.com)/", re.I)
PLUMPOS_HOME_RE = re.compile(r"^https://(www\.)?plumpos\.com/?", re.I)

def start_driver(headful: bool, window_width: int, window_height: int) -> webdriver.Chrome:
    opts = Options()
    opts.add_argument(f"--user-data-dir={USER_DATA_DIR}")
    opts.add_argument(f"--profile-directory={PROFILE_DIR}")
    opts.add_argument(f"--window-size={window_width},{window_height}")
    opts.add_argument("--force-device-scale-factor=1")
    if not headful:
        opts.add_argument("--headless=new")          # Chrome 118+
    else:
        opts.add_argument("--start-maximized")
    # capture DevTools console messages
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

def infer_host_from_cookie_values(cookie_dict: Dict[str, str]) -> Optional[str]:
    for val in cookie_dict.values():
        if not isinstance(val, str):
            continue
        m = HOST_RE.search(unquote(val))
        if m:
            return m.group(1).lower()
    return None

def xpath_literal(text: str) -> str:
    """Return a safe XPath string literal for arbitrary text."""
    if "'" not in text:
        return f"'{text}'"
    if '"' not in text:
        return f'"{text}"'
    parts = text.split("'")
    # concat('a', "'", 'b', "'", 'c')
    tokens = []
    for i, p in enumerate(parts):
        if p:
            tokens.append(f"'{p}'")
        if i != len(parts) - 1:
            tokens.append('"\'"')
    return f"concat({', '.join(tokens)})"

def maybe_pick_org(driver: webdriver.Chrome, org_hint: str | None, timeout: int = 20) -> None:
    """
    If an org/app chooser appears (e.g. Rusty vs Dunn), click the matching card.
    We keep selectors broad because the chooser markup can vary by tenant/theme.
    """
    if not org_hint:
        return
    target = org_hint.lower()
    phrases = [target]
    # Exact phrase variants for this page.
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
        # try in main doc + each iframe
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
                            driver.execute_script("arguments[0].scrollIntoView({block:'center'});", el)
                            driver.execute_script("arguments[0].click();", el)
                            click_continue_js()
                            driver.switch_to.default_content()
                            print(f"[•] selected org/app option matching: {phrase!r}")
                            time.sleep(0.8)
                            return
                        except Exception:
                            continue
        # Fallback: click first visible element containing target text via JS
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
                    // prefer clicking selectable ancestor card/button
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
    """
    New SSO flow can stop on /custLangPage. Click through common buttons
    so we can reach /hwot007 and capture session cookies.
    """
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
    """
    Dismisses the in-app minimum-resolution warning popup (1200 x 800) if shown.
    """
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

def flip_gcpu_host(url: str) -> str:
    if "gcpu1.plumpos.com" in url:
        return url.replace("gcpu1.plumpos.com", "gcpu2.plumpos.com")
    if "gcpu2.plumpos.com" in url:
        return url.replace("gcpu2.plumpos.com", "gcpu1.plumpos.com")
    return url

def redirect_if_plumpos_home(driver: webdriver.Chrome, launch_url: str, plumpos_hits: int) -> tuple[bool, str, int]:
    switch_to_latest_window(driver)
    cur = (driver.current_url or "").strip()
    if PLUMPOS_HOME_RE.match(cur):
        plumpos_hits += 1
        if maybe_click_plumpos_login(driver, timeout=4):
            return True, launch_url, plumpos_hits
        target = launch_url
        # If we keep bouncing, flip cluster host to break redirect loops.
        if plumpos_hits > 1:
            target = flip_gcpu_host(launch_url)
            if target != launch_url:
                print(f"[•] redirect loop detected ({plumpos_hits}); switching host in launch URL")
                launch_url = target
        print(f"[•] landed on plumpos.com; redirecting to launch URL: {launch_url}")
        driver.get(launch_url)
        time.sleep(0.8)
        return True, launch_url, plumpos_hits
    return False, launch_url, plumpos_hits

def main() -> None:
    import argparse, textwrap
    ap = argparse.ArgumentParser(
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description=textwrap.dedent("""\
            Collect app-session cookies once the Angular bundle has loaded.
            With a pre-authenticated profile this runs in < 3 seconds.
        """)
    )
    ap.add_argument("--headful", action="store_true",
                    help="open a visible browser window (default: headless)")
    ap.add_argument(
        "--org",
        default="rusty",
        help="org/app text to click on chooser screen (default: rusty)",
    )
    ap.add_argument(
        "--host",
        default=None,
        help="force app host (gcpu1.plumpos.com or gcpu2.plumpos.com); default infers from cookies",
    )
    ap.add_argument(
        "--launch-url",
        default=DEFAULT_LAUNCH_URL,
        help="direct Plum launch-app URL to open first",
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
    ns = ap.parse_args()

    drv = start_driver(
        headful=ns.headful,
        window_width=max(ns.window_width, 1200),
        window_height=max(ns.window_height, 800),
    )
    try:
        start_url = ns.launch_url or DEFAULT_LAUNCH_URL or SSO_URL
        active_launch_url = start_url if "/launch-app" in start_url else PLUMPOS_REDIRECT_LAUNCH_URL
        plumpos_hits = 0
        print(f"[•] opening start URL: {start_url}")
        drv.get(start_url)
        maybe_accept_resolution_warning(drv, timeout=2)
        _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(drv, active_launch_url, plumpos_hits)
        maybe_pass_cust_lang_page(drv)
        maybe_accept_resolution_warning(drv, timeout=2)
        _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(drv, active_launch_url, plumpos_hits)
        if (ns.org or "").strip().lower() == "rusty":
            maybe_click_rusty_org_card(drv, timeout=4)
        maybe_pick_org(drv, ns.org)
        maybe_accept_resolution_warning(drv, timeout=2)
        _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(drv, active_launch_url, plumpos_hits)

        # wait for any login session cookie on SSO stage (selectedApp may be null/missing now)
        for _ in range(60):
            _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(drv, active_launch_url, plumpos_hits)
            maybe_accept_resolution_warning(drv, timeout=0.6)
            if (ns.org or "").strip().lower() == "rusty":
                maybe_click_rusty_org_card(drv, timeout=1)
            jar = cookies_to_dict(drv)
            if any(k.lower().startswith("jsessionid") for k in jar):
                break
            time.sleep(0.5)
        else:
            print("[!] no JSESSION cookie yet on start URL; proceeding with current page cookies")

        host = (ns.host or infer_host_from_cookie_values(jar) or "gcpu2.plumpos.com").lower()
        # Do not force navigation to /hwPOSDashBoard; keep cookies from current flow.
        for _ in range(60):
            _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(drv, active_launch_url, plumpos_hits)
            maybe_accept_resolution_warning(drv, timeout=0.6)
            jar = cookies_to_dict(drv)
            if any(k.lower().startswith("jsessionid") for k in jar):
                break
            time.sleep(0.5)
        else:
            print("[!] no JSESSION cookie detected; session may be incomplete")

        # Some sessions explicitly use selectedApp=null for this request path.
        jar = cookies_to_dict(drv)
        jar.setdefault("selectedApp", "null")

        # csrf is optional for this API flow; keep only if already present in cookies.
        token = str(jar.get("csrf", "") or "")

        ns.cookies_file.parent.mkdir(parents=True, exist_ok=True)
        ns.headers_file.parent.mkdir(parents=True, exist_ok=True)
        ns.cookies_file.write_text(json.dumps(jar, indent=2))
        ns.headers_file.write_text(json.dumps({"csrf": token, "host": host}, indent=2))
        print(f"✔ cookies saved to {ns.cookies_file}")
        print(f"✔ csrf  = {token or '<empty>'} (optional)")
        print(f"✔ host  = {host}")
    finally:
        drv.quit()

if __name__ == "__main__":
    main()
