#!/usr/bin/env python3
"""
Harvest Plum POS app-session cookies using an existing Chrome profile.

This helper validates the captured browser session by replaying:
  POST /<app-root>/rest/auth/ajax/EOCustUser.custAppStoreList

Outputs
-------
../data/cookies.json  – cookie jar
../data/headers.json  – {"host": "<plum-host>", "app_root": "...", "csrf": "..."}
"""

from __future__ import annotations

import base64
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, TextIO, Tuple
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.common.exceptions import WebDriverException
from webdriver_manager.chrome import ChromeDriverManager

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - optional outside the repo virtualenv
    load_dotenv = None

# ─── EDIT ME ────────────────────────────────────────────────────────────────
USER_DATA_DIR = str(Path.home() / "chrome-profiles" / "plumpos")  # <― ①
CAPTURE_MOOYAH_CONTEXT = False
PROFILE_DIR = "Default"  # <― ②
SSO_URL = "https://growthsso.altametrics.com/hwsso/#/login"
MOOYAH_SSO_URL = "https://sso.plumpos.com/hwsso/#/login"
MOOYAH_HOSTS = ("pmooyahu1.plumpos.com", "pmooyahu2.plumpos.com")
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
PROBE_ACTION_ID = "EOCustUser_custAppStoreList"
VALID_HOSTS = {
    *MOOYAH_HOSTS,
    "gcpu1.plumpos.com",
    "gcpu2.plumpos.com",
    "dbcu1.plumpos.com",
    "dbcu2.plumpos.com",
}
HOST_RE = re.compile(r"https://((?:gcpu|dbcu|pmooyahu)[0-9]+\.plumpos\.com)(?:/|$)", re.I)
HW_CONTEXT_RE = re.compile(
    r"https://((?:gcpu|dbcu|pmooyahu)[0-9]+\.plumpos\.com)/(hwot007|dbc1?|mooyah01)/#/hw/en/([^/?#]+)/",
    re.I,
)
PLUMPOS_HOME_RE = re.compile(r"^https://(www\.)?plumpos\.com/?", re.I)
PROFILE_LOCK_FILE = USER_DATA_DIR + ".automation.lock"


def _positive_float_env(name: str, default: float) -> float:
    try:
        return max(0.1, float(os.getenv(name, str(default))))
    except (TypeError, ValueError):
        return default


def acquire_browser_profile_lock(
    lock_path: Path,
    timeout_seconds: float,
) -> TextIO:
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    handle = lock_path.open("a+", encoding="utf-8")
    deadline = time.monotonic() + max(0.1, timeout_seconds)
    last_wait_log_at = 0.0

    while True:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            now = time.monotonic()
            if now >= deadline:
                handle.seek(0)
                holder = handle.read().strip() or "unknown"
                handle.close()
                raise TimeoutError(
                    f"timed out waiting {timeout_seconds:.1f}s for Plum browser lock; "
                    f"lock={lock_path} holder={holder}"
                )
            if now - last_wait_log_at >= 5:
                handle.seek(0)
                holder = handle.read().strip() or "unknown"
                print(
                    "[browser-lock] waiting for shared Plum browser profile; "
                    f"lock={lock_path} holder={holder}"
                )
                last_wait_log_at = now
            time.sleep(0.25)

    handle.seek(0)
    handle.truncate()
    handle.write(
        json.dumps(
            {
                "pid": os.getpid(),
                "acquiredAtEpoch": round(time.time(), 3),
            },
            separators=(",", ":"),
        )
    )
    handle.flush()
    print(f"[browser-lock] acquired lock={lock_path} pid={os.getpid()}")
    return handle


def release_browser_profile_lock(handle: TextIO, lock_path: Path) -> None:
    try:
        handle.seek(0)
        handle.truncate()
        handle.write(
            json.dumps(
                {
                    "pid": os.getpid(),
                    "releasedAtEpoch": round(time.time(), 3),
                },
                separators=(",", ":"),
            )
        )
        handle.flush()
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    finally:
        handle.close()
    print(f"[browser-lock] released lock={lock_path} pid={os.getpid()}")


def active_profile_processes(user_data_dir: str | None = None) -> List[Tuple[int, str]]:
    user_data_dir = user_data_dir or USER_DATA_DIR
    try:
        result = subprocess.run(
            ["ps", "-eo", "pid=,args="],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except Exception as exc:
        print(f"[WARN] unable to inspect Chrome profile processes: {exc}")
        return []

    needles = (
        f"--user-data-dir={user_data_dir}",
        f"--user-data-dir {user_data_dir}",
    )
    processes: List[Tuple[int, str]] = []
    for raw_line in result.stdout.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        pid_text, separator, command = line.partition(" ")
        if not separator or not pid_text.isdigit():
            continue
        pid = int(pid_text)
        if pid == os.getpid() or not any(needle in command for needle in needles):
            continue
        processes.append((pid, command[:500]))
    return processes


def wait_for_profile_processes_to_exit(timeout_seconds: float) -> List[Tuple[int, str]]:
    deadline = time.monotonic() + max(0.0, timeout_seconds)
    processes = active_profile_processes()
    if processes:
        print(
            "[browser-lock] waiting for Chrome profile processes to exit; "
            f"pids={[pid for pid, _ in processes]}"
        )
    while processes and time.monotonic() < deadline:
        time.sleep(0.25)
        processes = active_profile_processes()
    return processes


def remove_stale_chrome_singletons() -> List[str]:
    active = active_profile_processes()
    if active:
        print(
            "[browser-lock] refusing stale-lock cleanup while Chrome is active; "
            f"pids={[pid for pid, _ in active]}"
        )
        return []

    removed: List[str] = []
    profile_root = Path(USER_DATA_DIR)
    for name in ("SingletonCookie", "SingletonLock", "SingletonSocket"):
        path = profile_root / name
        try:
            if path.exists() or path.is_symlink():
                path.unlink()
                removed.append(str(path))
        except OSError as exc:
            print(f"[WARN] unable to remove stale Chrome singleton {path}: {exc}")
    if removed:
        print(f"[browser-lock] removed stale Chrome singleton files: {removed}")
    return removed


def _driver_log_tail(path: Path, max_chars: int = 6000) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")[-max_chars:]
    except OSError:
        return ""


def _prune_driver_logs(keep: int = 20) -> None:
    log_dir = Path(tempfile.gettempdir())
    try:
        paths = sorted(
            log_dir.glob("plum-chromedriver-*.log"),
            key=lambda path: path.stat().st_mtime,
            reverse=True,
        )
    except OSError:
        return
    for path in paths[max(1, keep) :]:
        try:
            path.unlink()
        except OSError:
            pass


def is_login_url(url: str) -> bool:
    u = (url or "").strip().lower()
    return "#/login" in u or "/hwsso/#/login" in u or u.endswith("/login")


def detect_sso_auth_failure(driver: webdriver.Chrome) -> Optional[str]:
    if not is_login_url(driver.current_url or ""):
        return None
    try:
        page_text = str(
            driver.execute_script(
                "return String(document.body?.innerText || '').toLowerCase();"
            )
            or ""
        )
    except Exception:
        return None

    failure_markers = (
        ("temporarily locked", "the Plum SSO account is temporarily locked"),
        ("invalid credentials", "Plum SSO rejected the configured credentials"),
        (
            "invalid username or password",
            "Plum SSO rejected the configured credentials",
        ),
        (
            "invalid user name or password",
            "Plum SSO rejected the configured credentials",
        ),
        ("incorrect password", "Plum SSO rejected the configured credentials"),
        ("password does not match", "Plum SSO rejected the configured credentials"),
        ("login failed", "Plum SSO rejected the configured credentials"),
    )
    for marker, message in failure_markers:
        if marker in page_text:
            return message
    return None


def start_driver(
    headful: bool,
    window_width: int,
    window_height: int,
    debugger_address: str | None = None,
    driver_log_path: Path | None = None,
    user_data_dir: str | None = None,
) -> webdriver.Chrome:
    opts = Options()
    if debugger_address:
        opts.add_experimental_option("debuggerAddress", debugger_address)
    else:
        opts.add_argument(f"--user-data-dir={user_data_dir or USER_DATA_DIR}")
        opts.add_argument(f"--profile-directory={PROFILE_DIR}")
        opts.add_argument(f"--window-size={window_width},{window_height}")
        opts.add_argument("--force-device-scale-factor=1")
        if not headful:
            opts.add_argument("--headless=new")  # Chrome 118+
        else:
            opts.add_argument("--start-maximized")
    log_prefs = {"browser": "ALL"}
    if CAPTURE_MOOYAH_CONTEXT:
        log_prefs["performance"] = "ALL"
    opts.set_capability("goog:loggingPrefs", log_prefs)
    service_kwargs: Dict[str, Any] = {}
    if driver_log_path is not None and not CAPTURE_MOOYAH_CONTEXT:
        service_kwargs = {
            "log_output": str(driver_log_path),
            "service_args": ["--verbose"],
        }
    return webdriver.Chrome(
        service=Service(ChromeDriverManager().install(), **service_kwargs),
        options=opts,
    )


def start_driver_with_retries(
    *,
    headful: bool,
    window_width: int,
    window_height: int,
    debugger_address: str | None,
    attempts: int,
    retry_seconds: float,
    profile_release_wait_seconds: float,
) -> Tuple[webdriver.Chrome, Path]:
    safe_attempts = max(1, attempts)
    last_error: Exception | None = None
    last_log_path: Path | None = None
    _prune_driver_logs()

    for attempt in range(1, safe_attempts + 1):
        if not debugger_address:
            active = wait_for_profile_processes_to_exit(profile_release_wait_seconds)
            if active:
                last_error = RuntimeError(
                    "Chrome profile is still in use by process IDs "
                    f"{[pid for pid, _ in active]}"
                )
                print(
                    f"[browser-start] attempt={attempt}/{safe_attempts} "
                    f"profile_busy_pids={[pid for pid, _ in active]}"
                )
                if attempt < safe_attempts:
                    time.sleep(retry_seconds)
                    continue
                break
            remove_stale_chrome_singletons()

        log_path = Path(tempfile.gettempdir()) / (
            f"plum-chromedriver-{os.getpid()}-{int(time.time() * 1000)}-{attempt}.log"
        )
        last_log_path = log_path
        print(
            f"[browser-start] attempt={attempt}/{safe_attempts} "
            f"driver_log={log_path}"
        )
        try:
            driver = start_driver(
                headful=headful,
                window_width=window_width,
                window_height=window_height,
                debugger_address=debugger_address,
                driver_log_path=log_path,
            )
            print(f"[browser-start] started attempt={attempt}/{safe_attempts}")
            return driver, log_path
        except WebDriverException as exc:
            last_error = exc
            processes = active_profile_processes()
            log_tail = _driver_log_tail(log_path)
            print(
                f"[browser-start] failed attempt={attempt}/{safe_attempts} "
                f"error={type(exc).__name__}: {exc} "
                f"profile_pids={[pid for pid, _ in processes]}"
            )
            if log_tail:
                print(f"[browser-start] chromedriver_log_tail:\n{log_tail}")
            if not processes and not debugger_address:
                remove_stale_chrome_singletons()
            if attempt < safe_attempts:
                time.sleep(retry_seconds)

    log_tail = _driver_log_tail(last_log_path) if last_log_path else ""
    detail = f"; chromedriver_log={last_log_path}" if last_log_path else ""
    if log_tail:
        detail += f"; chromedriver_log_tail={log_tail}"
    raise RuntimeError(
        f"Chrome session could not start after {safe_attempts} attempts: {last_error}{detail}"
    ) from last_error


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


def expected_host_prefix_for_org(org: str) -> Optional[str]:
    normalized = str(org or "").strip().lower()
    if normalized == "mooyah":
        return "pmooyahu"
    if normalized == "rusty":
        return "gcpu"
    if normalized == "dunn":
        return "dbcu"
    return None


def host_matches_org(host: Optional[str], org: str) -> bool:
    expected_prefix = expected_host_prefix_for_org(org)
    if expected_prefix is None:
        return True
    normalized = normalize_gcpu_host(host)
    return bool(normalized and normalized.startswith(expected_prefix))


def fallback_host(host: Optional[str]) -> Optional[str]:
    h = normalize_gcpu_host(host)
    if h and h.endswith("1.plumpos.com"):
        return h.replace("1.plumpos.com", "2.plumpos.com")
    if h and h.endswith("2.plumpos.com"):
        return h.replace("2.plumpos.com", "1.plumpos.com")
    return None


def app_root_for_host(host: str) -> str:
    normalized = host.lower()
    if normalized in MOOYAH_HOSTS:
        return "mooyah01"
    if normalized == "dbcu2.plumpos.com":
        return "dbc1"
    if normalized.startswith("dbcu"):
        return "dbc"
    return "hwot007"


def app_roots_for_host(host: str) -> List[str]:
    primary = app_root_for_host(host)
    if not host.lower().startswith("dbcu"):
        return [primary]
    alternate = "dbc" if primary == "dbc1" else "dbc1"
    return [primary, alternate]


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
    blob = m.group(3)
    return host, blob, decode_hw_context_blob(blob)


def mooyah_browser_context(driver: webdriver.Chrome, host: str) -> Dict[str, Any]:
    # The initial SSO redirect may contain an opaque handoff. The signed-in
    # portal then sends its selected account context on its own AJAX requests.
    for item in reversed(driver.get_log("performance")):
        event = json.loads(item["message"])["message"]
        if event["method"] != "Network.requestWillBeSent":
            continue
        request = event["params"]["request"]
        if not request["url"].startswith(f"https://{host}/mooyah01/rest/auth/"):
            continue
        try:
            context = json.loads(request.get("postData", "{}")).get("selectedObjectHash", {})
        except (ValueError, AttributeError):
            continue
        if all(context.get(key) for key in ("sauPK", "scuPK", "scPK", "sccPK")):
            return context
    return {}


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


def maybe_pick_org(driver: webdriver.Chrome, org_hint: str | None, timeout: int = 20) -> bool:
    if not org_hint:
        return False
    target = org_hint.lower()
    phrases = [target]
    if target == "rusty":
        phrases = [
            "rusty taco's organization",
            "rusty taco’s organization",
            "rusty tacos organization",
            "rusty taco organization",
            "rusty taco's",
            "rusty tacos",
            "rusty taco",
            "rusty",
        ]

    def click_continue_js() -> bool:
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

            try:
                clicked = bool(
                    driver.execute_script(
                        """
                        const words = ["continue", "next", "submit", "save", "go", "confirm", "ok"];
                        const roots = [];
                        const seen = new Set();
                        const queue = [document];
                        while (queue.length) {
                          const root = queue.shift();
                          if (!root || seen.has(root)) continue;
                          seen.add(root);
                          roots.push(root);
                          const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
                          for (const el of els) {
                            if (el.shadowRoot) queue.push(el.shadowRoot);
                          }
                        }

                        for (const root of roots) {
                          const nodes = Array.from(root.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]'));
                          for (const n of nodes) {
                            const txt = ((n.textContent || n.value || "").trim().toLowerCase());
                            if (!words.some(w => txt.includes(w))) continue;
                            const r = n.getBoundingClientRect();
                            if (r.width < 2 || r.height < 2) continue;
                            try { n.scrollIntoView({ block: "center" }); } catch (_) {}
                            n.click();
                            return true;
                          }
                        }
                        return false;
                        """
                    )
                )
                if clicked:
                    driver.switch_to.default_content()
                    return True
            except Exception:
                continue
        driver.switch_to.default_content()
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
                            return True
                        except Exception:
                            continue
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

            try:
                clicked = bool(
                    driver.execute_script(
                        """
                        const phrases = (arguments[0] || []).map((x) => String(x || "").toLowerCase().trim()).filter(Boolean);
                        if (!phrases.length) return false;

                        const normalize = (s) =>
                          (s || "")
                            .toLowerCase()
                            .replace(/[\\u2018\\u2019\\u201C\\u201D\\u0060\\u00B4]/g, "'")
                            .replace(/\\s+/g, " ")
                            .trim();

                        const clickLikeUser = (el) => {
                          if (!el) return false;
                          const r = el.getBoundingClientRect();
                          if (r.width < 2 || r.height < 2) return false;
                          try { el.scrollIntoView({ block: "center" }); } catch (_) {}
                          const base = { bubbles: true, cancelable: true, view: window };
                          const P = window.PointerEvent || window.MouseEvent;
                          try { el.dispatchEvent(new MouseEvent("mouseover", base)); } catch (_) {}
                          try { el.dispatchEvent(new P("pointerdown", { ...base, pointerType: "mouse", button: 0, buttons: 1 })); } catch (_) {}
                          try { el.dispatchEvent(new MouseEvent("mousedown", { ...base, button: 0, buttons: 1 })); } catch (_) {}
                          try { if (typeof el.focus === "function") el.focus(); } catch (_) {}
                          try { el.dispatchEvent(new P("pointerup", { ...base, pointerType: "mouse", button: 0, buttons: 0 })); } catch (_) {}
                          try { el.dispatchEvent(new MouseEvent("mouseup", { ...base, button: 0, buttons: 0 })); } catch (_) {}
                          try { el.dispatchEvent(new MouseEvent("click", { ...base, button: 0, buttons: 1 })); } catch (_) {}
                          try { if (typeof el.click === "function") el.click(); } catch (_) {}
                          return true;
                        };

                        const roots = [];
                        const seen = new Set();
                        const queue = [document];
                        while (queue.length) {
                          const root = queue.shift();
                          if (!root || seen.has(root)) continue;
                          seen.add(root);
                          roots.push(root);
                          const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
                          for (const el of els) {
                            if (el.shadowRoot) queue.push(el.shadowRoot);
                          }
                        }

                        for (const root of roots) {
                          const nodes = Array.from(root.querySelectorAll('button,a,[role="button"],div,span,label,input,li,h1,h2,h3,h4,h5,h6,p,[title],[aria-label]'));
                          for (const n of nodes) {
                            const txt = normalize(
                              (n.textContent || n.value || n.getAttribute?.("title") || n.getAttribute?.("aria-label") || "")
                            );
                            if (!txt) continue;
                            if (!phrases.some((p) => txt.includes(normalize(p)))) continue;
                            const r = n.getBoundingClientRect();
                            if (r.width < 2 || r.height < 2) continue;
                            const c =
                              n.closest('button,a,[role="button"],label,li,.org_wrap,.text-center.d-inline-block,[id^="app"],[class*="card"],[class*="org"]')
                              || n;
                            clickLikeUser(c);
                            const inp =
                              c.querySelector?.('input[type="radio"],input[type="checkbox"]') ||
                              n.querySelector?.('input[type="radio"],input[type="checkbox"]');
                            if (inp) {
                              clickLikeUser(inp);
                              inp.checked = true;
                              inp.dispatchEvent(new Event("change", { bubbles: true }));
                            }
                            return true;
                          }
                        }
                        return false;
                        """,
                        phrases,
                    )
                )
                if clicked:
                    click_continue_js()
                    driver.switch_to.default_content()
                    print(f"[•] selected org/app option via JS fallback: {org_hint!r}")
                    time.sleep(0.8)
                    return True
            except Exception:
                continue
        time.sleep(0.3)
    driver.switch_to.default_content()
    return False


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


def maybe_submit_sso_login(
    driver: webdriver.Chrome,
    timeout: float = 2.0,
    org: str = "",
) -> bool:
    """Fill from environment when needed, then submit the SSO login form."""
    credential_prefix = "MOOYAH_PLUM" if org == "mooyah" else "PLUM_ALTAMETRICS"
    username = str(os.getenv(credential_prefix + "_USERNAME") or "").strip()
    password = str(os.getenv(credential_prefix + "_PASSWORD") or "").strip()
    if org == "mooyah" and bool(username) != bool(password):
        raise ValueError("Both Mooyah credential settings must be set")
    allowed_origins = ["https://sso.plumpos.com"]
    if org != "mooyah":
        allowed_origins.append("https://growthsso.altametrics.com")
    end = time.time() + max(timeout, 0.1)
    while time.time() < end:
        switch_to_latest_window(driver)
        current_url = driver.current_url or ""
        if not is_login_url(current_url):
            return False
        parsed = urlsplit(current_url)
        if f"{parsed.scheme}://{parsed.netloc}" not in allowed_origins:
            return False
        try:
            clicked = bool(
                driver.execute_script(
                    """
                    if (!arguments[2].includes(window.location.origin)) return false;
                    const suppliedUsername = String(arguments[0] || '');
                    const suppliedPassword = String(arguments[1] || '');
                    const username = document.querySelector(
                      '#sso-cust-email,input[name="rname"],input[name="username"],input[type="email"],input[autocomplete="username"]'
                    );
                    const password = document.querySelector(
                      '#sso-cust-pwd,input[name="rpass"],input[name="password"],input[type="password"],input[autocomplete="current-password"]'
                    );
                    const setValue = (node, value) => {
                      if (!node || !value || node.value === value) return;
                      const setter = Object.getOwnPropertyDescriptor(
                        HTMLInputElement.prototype,
                        'value'
                      )?.set;
                      if (setter) setter.call(node, value);
                      else node.value = value;
                      node.dispatchEvent(new Event('input', { bubbles: true }));
                      node.dispatchEvent(new Event('change', { bubbles: true }));
                    };
                    setValue(username, suppliedUsername);
                    setValue(password, suppliedPassword);
                    if (!username?.value || !password?.value) return false;

                    const candidates = Array.from(document.querySelectorAll(
                      'button,input[type="submit"],input[type="button"],[role="button"]'
                    ));
                    for (const node of candidates) {
                      const text = String(node.textContent || node.value || '')
                        .trim()
                        .toLowerCase();
                      if (!text.includes('sign in') && !text.includes('login') && !text.includes('log in')) {
                        continue;
                      }
                      const rect = node.getBoundingClientRect();
                      if (rect.width < 2 || rect.height < 2 || node.disabled) continue;
                      node.click();
                      return true;
                    }
                    return false;
                    """,
                    username,
                    password,
                    allowed_origins,
                )
            )
            if clicked:
                print("[•] submitted SSO login form")
                time.sleep(1.0)
                return True
        except Exception:
            pass
        time.sleep(0.2)
    return False


def _click_continue_button(driver: webdriver.Chrome) -> bool:
    """Click an enabled Continue/Next/Submit button on the current page.

    Used after selecting an org card on custLangPage to actually submit.
    """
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

        try:
            button = driver.execute_script(
                """
                const words = ["continue", "next", "submit", "save", "go", "confirm", "ok"];
                const isEnabled = (el) => {
                  if (!el) return false;
                  const r = el.getBoundingClientRect();
                  if (r.width < 2 || r.height < 2) return false;
                  const style = window.getComputedStyle(el);
                  const disabled =
                    el.disabled === true ||
                    el.getAttribute('disabled') !== null ||
                    (el.getAttribute('aria-disabled') || '').toLowerCase() === 'true' ||
                    (el.className || '').toString().toLowerCase().includes('disabled') ||
                    style.pointerEvents === 'none';
                  if (disabled) return false;
                  return true;
                };
                const roots = [];
                const seen = new Set();
                const queue = [document];
                while (queue.length) {
                  const root = queue.shift();
                  if (!root || seen.has(root)) continue;
                  seen.add(root);
                  roots.push(root);
                  const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
                  for (const el of els) {
                    if (el.shadowRoot) queue.push(el.shadowRoot);
                  }
                }
                for (const root of roots) {
                  const nodes = Array.from(root.querySelectorAll(
                    'button,a,[role="button"],input[type="button"],input[type="submit"]'
                  ));
                  for (const n of nodes) {
                    const txt = ((n.textContent || n.value || "").trim().toLowerCase());
                    const matchesAction = words.some(
                      (w) => txt === w || txt.startsWith(w + " ")
                    );
                    if (!matchesAction) continue;
                    if (isEnabled(n)) return n;
                  }
                }
                return null;
                """
            )
            if button:
                driver.execute_script(
                    "arguments[0].scrollIntoView({block:'center'});",
                    button,
                )
                ActionChains(driver).move_to_element(button).pause(0.1).click().perform()
                driver.switch_to.default_content()
                return True
        except Exception:
            continue

    driver.switch_to.default_content()
    return False


def _summarize_browser_url(url: str) -> str:
    """Keep useful routing context without logging encoded session payloads."""
    try:
        parsed = urlsplit(url or "")
        route = (parsed.fragment or "").split("/")[-1]
        suffix = f"#/.../{route}" if route else ""
        return f"{parsed.scheme}://{parsed.netloc}{parsed.path}{suffix}"
    except Exception:
        return "<unavailable>"


def collect_org_debug_state(driver: webdriver.Chrome) -> Dict[str, Any]:
    """Collect bounded chooser diagnostics without cookies or full page HTML."""
    switch_to_latest_window(driver)
    current_url = _summarize_browser_url(driver.current_url or "")
    contexts: List[Dict[str, Any]] = []

    try:
        driver.switch_to.default_content()
        frame_count = len(driver.find_elements(By.TAG_NAME, "iframe"))
    except Exception:
        frame_count = 0

    for frame_idx in [None] + list(range(frame_count)):
        try:
            driver.switch_to.default_content()
            if frame_idx is not None:
                frames = driver.find_elements(By.TAG_NAME, "iframe")
                if frame_idx >= len(frames):
                    continue
                driver.switch_to.frame(frames[frame_idx])

            state = driver.execute_script(
                r"""
                const normalize = (s) => (s || '').replace(/\s+/g, ' ').trim();
                const describe = (el) => {
                  if (!el) return null;
                  const r = el.getBoundingClientRect();
                  const style = window.getComputedStyle(el);
                  const centerX = Math.max(0, Math.min(window.innerWidth - 1, r.left + r.width / 2));
                  const centerY = Math.max(0, Math.min(window.innerHeight - 1, r.top + r.height / 2));
                  const hit = document.elementFromPoint(centerX, centerY);
                  return {
                    tag: el.tagName || '',
                    id: (el.id || '').slice(0, 80),
                    className: String(el.className || '').slice(0, 160),
                    text: normalize(el.innerText || el.textContent || '').slice(0, 120),
                    role: el.getAttribute?.('role') || '',
                    tabIndex: el.getAttribute?.('tabindex') || '',
                    onclickAttribute: (el.getAttribute?.('onclick') || '').slice(0, 120),
                    rect: {
                      x: Math.round(r.x),
                      y: Math.round(r.y),
                      width: Math.round(r.width),
                      height: Math.round(r.height),
                    },
                    style: {
                      display: style.display,
                      visibility: style.visibility,
                      opacity: style.opacity,
                      pointerEvents: style.pointerEvents,
                      zIndex: style.zIndex,
                    },
                    centerHit: hit ? {
                      tag: hit.tagName || '',
                      id: (hit.id || '').slice(0, 80),
                      className: String(hit.className || '').slice(0, 160),
                      text: normalize(hit.innerText || hit.textContent || '').slice(0, 80),
                    } : null,
                  };
                };

                const cardSelectors = [
                  '.org_wrap',
                  '.text-center.d-inline-block',
                  '[id^="app"]',
                  '[class*="org"]',
                ];
                const candidates = Array.from(document.querySelectorAll(cardSelectors.join(',')));
                const cards = [];
                const seen = new Set();
                for (const card of candidates) {
                  const text = normalize(card.innerText || card.textContent || '').toLowerCase();
                  if (!text.includes('rusty') && !text.includes('dunn')) continue;
                  if (seen.has(card)) continue;
                  seen.add(card);
                  cards.push(describe(card));
                  if (cards.length >= 8) break;
                }

                const bodyText = normalize(document.body?.innerText || '').toLowerCase();
                return {
                  frame: window === window.top ? 'top' : 'iframe',
                  readyState: document.readyState,
                  visibilityState: document.visibilityState,
                  viewport: { width: window.innerWidth, height: window.innerHeight },
                  hasRustyText: bodyText.includes('rusty taco'),
                  hasDunnText: bodyText.includes('dunn brothers'),
                  h4Count: document.querySelectorAll('h4').length,
                  cardCount: cards.length,
                  activeElement: describe(document.activeElement),
                  cards,
                };
                """
            )
            if isinstance(state, dict):
                state["frameIndex"] = frame_idx
                contexts.append(state)
        except Exception as exc:
            contexts.append(
                {
                    "frameIndex": frame_idx,
                    "error": f"{type(exc).__name__}: {exc}"[:300],
                }
            )

    driver.switch_to.default_content()
    return {
        "url": current_url,
        "windowCount": len(driver.window_handles),
        "frameCount": frame_count,
        "contexts": contexts,
    }


def log_org_debug_state(driver: webdriver.Chrome, reason: str) -> None:
    if CAPTURE_MOOYAH_CONTEXT:
        return
    try:
        payload = collect_org_debug_state(driver)
        payload["reason"] = reason
        print(f"[org-debug] {json.dumps(payload, separators=(',', ':'))}")
    except Exception as exc:
        print(f"[org-debug] reason={reason} collection_error={type(exc).__name__}: {exc}")


def log_browser_console(driver: webdriver.Chrome, reason: str, limit: int = 20) -> None:
    if CAPTURE_MOOYAH_CONTEXT:
        return
    try:
        entries = driver.get_log("browser")
    except Exception as exc:
        print(f"[browser-debug] reason={reason} collection_error={type(exc).__name__}: {exc}")
        return

    relevant = [
        {
            "level": str(entry.get("level") or ""),
            "message": str(entry.get("message") or "")[:500],
        }
        for entry in entries
        if str(entry.get("level") or "").upper() in {"WARNING", "SEVERE"}
    ][-limit:]
    if relevant:
        print(
            "[browser-debug] "
            + json.dumps({"reason": reason, "entries": relevant}, separators=(",", ":"))
        )


def maybe_click_rusty_org_card(driver: webdriver.Chrome, timeout: int = 10) -> bool:
    end = time.time() + timeout
    targets = [
        "rusty taco's organization",
        "rusty taco’s organization",
        "rusty tacos organization",
        "rusty taco organization",
        "rusty taco's",
        "rusty tacos",
        "rusty taco",
        "rusty",
    ]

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

            try:
                selection = driver.execute_script(
                    r"""
                    const rawTargets = arguments[0] || [];
                    const normalize = (s) => (s || '')
                      .toLowerCase()
                      .replace(/[\u2018\u2019\u201C\u201D\u0060\u00B4]/g, "'")
                      .replace(/\s+/g, ' ')
                      .trim();
                    const targets = rawTargets.map(normalize).filter(Boolean);
                    if (!targets.length) return false;

                    const isVisible = (el) => {
                      if (!el) return false;
                      const r = el.getBoundingClientRect();
                      if (r.width < 2 || r.height < 2) return false;
                      const style = window.getComputedStyle(el);
                      return style.visibility !== 'hidden' && style.display !== 'none';
                    };

                    const roots = [];
                    const seen = new Set();
                    const queue = [document];
                    while (queue.length) {
                      const root = queue.shift();
                      if (!root || seen.has(root)) continue;
                      seen.add(root);
                      roots.push(root);
                      const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
                      for (const el of els) {
                        if (el.shadowRoot) queue.push(el.shadowRoot);
                      }
                    }

                    // Prefer the named heading and click its card exactly once. Multiple
                    // bubbled clicks can toggle a selectable card back off.
                    for (const root of roots) {
                      const h4s = Array.from(root.querySelectorAll('h4[title],h4'));
                      for (const h4 of h4s) {
                        const label = normalize(h4.getAttribute?.('title') || h4.textContent || '');
                        if (!targets.some((t) => label.includes(t))) continue;
                        const card =
                          h4.closest('.org_wrap') ||
                          h4.closest('.text-center.d-inline-block') ||
                          h4.closest('[id^="app"]') ||
                          h4.parentElement ||
                          h4;
                        const clickTarget = card;
                        if (!isVisible(clickTarget)) continue;
                        return {
                          element: clickTarget,
                          via: "exact_h4:" + (clickTarget.className || clickTarget.tagName),
                        };
                      }
                    }

                    const selectors = 'h1,h2,h3,h4,h5,h6,div,span,p,a,button,label,li,[title],[aria-label]';
                    for (const root of roots) {
                      const nodes = Array.from(root.querySelectorAll(selectors)).sort(
                        (a, b) => normalize(a.textContent).length - normalize(b.textContent).length
                      );
                      for (const node of nodes) {
                        const txt = normalize(
                          node.textContent ||
                          node.getAttribute?.('title') ||
                          node.getAttribute?.('aria-label') ||
                          ''
                        );
                        if (!txt) continue;
                        if (!targets.some((t) => txt.includes(t))) continue;
                        const r = node.getBoundingClientRect();
                        if (r.width < 2 || r.height < 2) continue;

                        const clickNode =
                          node.closest(
                            'button,a,[role="button"],label,li,.org_wrap,.text-center.d-inline-block,[id^="app"],.card,[class*="org"],[class*="card"],[class*="Card"]'
                          ) || node;

                        const clickTarget = clickNode;
                        if (!isVisible(clickTarget)) continue;
                        return {
                          element: clickTarget,
                          via: clickTarget.tagName + "." + (clickTarget.className || ""),
                        };
                      }
                    }
                    return null;
                    """,
                    targets,
                )
                if selection and selection.get("element"):
                    click_target = selection["element"]
                    clicked_via = selection.get("via") or "unknown"
                    driver.execute_script(
                        "arguments[0].scrollIntoView({block:'center'});",
                        click_target,
                    )
                    ActionChains(driver).move_to_element(click_target).pause(0.1).click().perform()
                    driver.switch_to.default_content()
                    print(
                        "[•] clicked org card with native mouse input: "
                        f"Rusty Taco's Organization (via {clicked_via})"
                    )
                    # This chooser normally navigates as soon as the card is clicked.
                    # Give that route transition time before checking older layouts
                    # that expose a separate, enabled Continue button.
                    navigation_deadline = time.time() + 5.0
                    while time.time() < navigation_deadline:
                        switch_to_latest_window(driver)
                        if is_target_org_app_context(driver.current_url or "", "rusty"):
                            print("[•] org selection confirmed by app navigation")
                            return True
                        time.sleep(0.25)

                    if _click_continue_button(driver):
                        print("[•] clicked enabled Continue after org card selection")
                        navigation_deadline = time.time() + 10.0
                        while time.time() < navigation_deadline:
                            switch_to_latest_window(driver)
                            if is_target_org_app_context(driver.current_url or "", "rusty"):
                                print("[•] org selection confirmed by app navigation")
                                return True
                            time.sleep(0.25)
                        print("[WARN] Continue was clicked, but the org chooser did not navigate")
                        return False

                    print("[WARN] Rusty card click did not navigate and no Continue button appeared")
                    return False
            except Exception as exc:
                print(
                    "[WARN] org card interaction error: "
                    f"{type(exc).__name__}: {exc}"
                )
        time.sleep(0.4)
    driver.switch_to.default_content()
    print(
        "[org-debug] Rusty target was not clicked before timeout "
        f"url={_summarize_browser_url(driver.current_url or '')}"
    )
    return False


def maybe_click_mooyah_org_card(driver: webdriver.Chrome) -> bool:
    """Click the named SSO card once and wait for the MOOYAH tenant."""
    chooser = urlsplit(driver.current_url or "")
    if (chooser.scheme, chooser.netloc) != ("https", "sso.plumpos.com"):
        return False
    if "custlangpage" not in chooser.fragment.lower():
        return False

    for card in driver.find_elements(By.CSS_SELECTOR, ".org_wrap"):
        if not card.is_displayed():
            continue
        labels = [line.strip().lower().replace("’", "'") for line in card.text.splitlines()]
        if "mooyah's organization" not in labels:
            continue

        card.click()
        # The chooser navigates on this click. Clicking Continue or selecting
        # again during the redirect can send the browser back to SSO.
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            switch_to_latest_window(driver)
            if is_target_org_app_context(driver.current_url or "", "mooyah"):
                print("[•] MOOYAH organization confirmed by tenant navigation")
                return True
            time.sleep(0.25)
        raise SystemExit("MOOYAH organization card did not open the MOOYAH tenant within 20 seconds.")
    return False


def maybe_click_dunn_franchise_group(
    driver: webdriver.Chrome,
    timeout: int = 10,
    *,
    corporate_only: bool = False,
) -> bool:
    """Enter Dunn through the first accessible franchise-group card.

    Dunn's SSO flow lands on a ``Franchise Groups`` page rather than an
    organization card bearing the Dunn name. The Corporate card is preferred
    because its session context can access every Dunn site available to this
    user.
    """
    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        if is_post_org_app_context(driver.current_url or ""):
            return True
        try:
            selection = driver.execute_script(
                r"""
                const visible = (node) => {
                  if (!node) return false;
                  const rect = node.getBoundingClientRect();
                  const style = window.getComputedStyle(node);
                  return rect.width >= 2 && rect.height >= 2 &&
                    style.display !== 'none' && style.visibility !== 'hidden';
                };

                const orgHeading = Array.from(document.querySelectorAll('h4'))
                  .find((node) =>
                    visible(node) &&
                    (node.getAttribute('title') || node.textContent || '')
                      .toLowerCase()
                      .includes('dunn brothers')
                  );
                if (orgHeading) {
                  const orgCard =
                    orgHeading.closest('.org_wrap') ||
                    orgHeading.closest('.text-center.d-inline-block') ||
                    orgHeading.parentElement ||
                    orgHeading;
                  return { kind: 'organization', element: orgCard };
                }

                const cards = Array.from(document.querySelectorAll(
                  '.apps-view[ng-click*="changeFranchise"], [ng-click*="changeFranchise"]'
                )).filter(visible);
                if (!cards.length) return null;
                const groupCard = cards.find((node) =>
                  (node.innerText || node.textContent || '')
                    .toLowerCase()
                    .includes('corporate')
                ) || (arguments[0] ? null : cards[0]);
                return groupCard ? { kind: 'franchise_group', element: groupCard } : null;
                """,
                corporate_only,
            )
            if selection and selection.get("element"):
                card = selection["element"]
                selection_kind = str(selection.get("kind") or "context")
                driver.execute_script(
                    "arguments[0].scrollIntoView({block:'center'});",
                    card,
                )
                ActionChains(driver).move_to_element(card).pause(0.1).click().perform()
                print(f"[•] selected Dunn {selection_kind.replace('_', ' ')}")
                navigation_deadline = time.time() + 12.0
                while time.time() < navigation_deadline:
                    switch_to_latest_window(driver)
                    if is_post_org_app_context(driver.current_url or ""):
                        print("[•] Dunn franchise group confirmed by app navigation")
                        return True
                    if selection_kind == "organization":
                        body_text = str(
                            driver.execute_script(
                                "return document.body ? document.body.innerText : '';"
                            )
                            or ""
                        ).lower()
                        if "franchise groups" in body_text:
                            break
                    time.sleep(0.25)
                continue
        except Exception as exc:
            print(
                "[WARN] Dunn franchise-group interaction error: "
                f"{type(exc).__name__}: {exc}"
            )
        time.sleep(0.4)
    return False


def is_on_org_chooser_page(driver: webdriver.Chrome) -> bool:
    """Detect if the current page looks like the SSO org-chooser screen.

    Covers both the legacy growthsso.altametrics.com and the newer
    sso.plumpos.com/hwsso/#/<blob>/custLangPage layout.
    """
    try:
        url = (driver.current_url or "").lower()
        # URL-based detection: custLangPage with isSSOMultipleOrgExists in the hash
        if "custlangpage" in url and "sso" in url:
            return True

        return bool(driver.execute_script(
            r"""
            const body = (document.body?.innerText || '').toLowerCase();
            // The org chooser page typically has "organization" text and h4 cards
            if (body.includes('organization')) {
              const h4s = document.querySelectorAll('h4');
              if (h4s.length > 0) return true;
            }
            // Also detect card-like lists that contain org names (some SSO versions
            // render cards without h4 — e.g. divs with org name text).
            if (body.includes('rusty taco') && (body.includes('select') || body.includes('choose') || body.includes('organization'))) {
              return true;
            }
            return false;
            """
        ))
    except Exception:
        return False


def wait_for_org_chooser_page(driver: webdriver.Chrome, timeout: int = 15) -> bool:
    """Wait up to `timeout` seconds for the org chooser page to render."""
    end = time.time() + timeout
    while time.time() < end:
        switch_to_latest_window(driver)
        if is_on_org_chooser_page(driver):
            print("[•] org chooser page detected")
            return True
        time.sleep(0.5)
    return False


def save_debug_screenshot(driver: webdriver.Chrome, label: str) -> Optional[Path]:
    """Save the visible browser state without persisting cookies or page HTML."""
    if CAPTURE_MOOYAH_CONTEXT:
        return None
    try:
        debug_dir = DATA_DIR / "debug"
        debug_dir.mkdir(parents=True, exist_ok=True)
        safe_label = re.sub(r"[^a-zA-Z0-9_-]+", "-", label).strip("-") or "browser"
        path = debug_dir / f"{time.strftime('%Y%m%d-%H%M%S')}-{safe_label}.png"
        switch_to_latest_window(driver)
        driver.save_screenshot(str(path))
        print(f"[•] saved browser debug screenshot: {path}")
        return path
    except Exception as exc:
        print(f"[WARN] could not save browser debug screenshot: {exc}")
        return None


def save_debug_page_html(driver: webdriver.Chrome, label: str) -> Optional[Path]:
    """Save the current rendered DOM beside screenshots for failed chooser runs."""
    if CAPTURE_MOOYAH_CONTEXT:
        return None
    try:
        debug_dir = DATA_DIR / "debug"
        debug_dir.mkdir(parents=True, exist_ok=True)
        safe_label = re.sub(r"[^a-zA-Z0-9_-]+", "-", label).strip("-") or "browser"
        path = debug_dir / f"{time.strftime('%Y%m%d-%H%M%S')}-{safe_label}.html"
        switch_to_latest_window(driver)
        driver.switch_to.default_content()
        html = str(
            driver.execute_script(
                "return document.documentElement ? document.documentElement.outerHTML : '';"
            )
            or ""
        )
        path.write_text(html, encoding="utf-8")
        print(f"[•] saved browser debug HTML: {path} ({len(html)} chars)")
        return path
    except Exception as exc:
        print(f"[WARN] could not save browser debug HTML: {type(exc).__name__}: {exc}")
        return None


def maybe_accept_browser_alert(driver: webdriver.Chrome) -> bool:
    """Accept native browser alert/confirm popups when present."""
    try:
        alert = driver.switch_to.alert
        text = (alert.text or "").strip()
        alert.accept()
        if text and not CAPTURE_MOOYAH_CONTEXT:
            print(f"[•] accepted browser alert popup: {text[:120]}")
        else:
            print("[•] accepted browser alert popup")
        time.sleep(0.2)
        return True
    except Exception:
        return False


def maybe_dismiss_interstitial_popup(driver: webdriver.Chrome, timeout: float = 0.8) -> bool:
    """
    Dismiss transient UI overlays (maintenance/info popups) by clicking
    OK/Next-like buttons inside dialog/modal containers.
    """
    end = time.time() + max(timeout, 0.2)
    while time.time() < end:
        switch_to_latest_window(driver)

        # Native browser alert()/confirm() popups.
        if maybe_accept_browser_alert(driver):
            return True

        try:
            clicked = bool(
                driver.execute_script(
                    """
                    const words = ['ok', 'okay', 'next', 'continue', 'proceed', 'got it', 'close', 'dismiss', 'confirm'];
                    const normalize = (s) => (s || '').toLowerCase().replace(/\\s+/g, ' ').trim();

                    const isVisible = (el) => {
                      if (!el) return false;
                      const r = el.getBoundingClientRect();
                      if (r.width < 2 || r.height < 2) return false;
                      const st = window.getComputedStyle(el);
                      if (!st) return true;
                      return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
                    };

                    const clickLikeUser = (el) => {
                      if (!isVisible(el)) return false;
                      try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
                      const base = { bubbles: true, cancelable: true, view: window };
                      const P = window.PointerEvent || window.MouseEvent;
                      try { el.dispatchEvent(new MouseEvent('mouseover', base)); } catch (_) {}
                      try { el.dispatchEvent(new P('pointerdown', { ...base, pointerType: 'mouse', button: 0, buttons: 1 })); } catch (_) {}
                      try { el.dispatchEvent(new MouseEvent('mousedown', { ...base, button: 0, buttons: 1 })); } catch (_) {}
                      try { if (typeof el.focus === 'function') el.focus(); } catch (_) {}
                      try { el.dispatchEvent(new P('pointerup', { ...base, pointerType: 'mouse', button: 0, buttons: 0 })); } catch (_) {}
                      try { el.dispatchEvent(new MouseEvent('mouseup', { ...base, button: 0, buttons: 0 })); } catch (_) {}
                      try { el.dispatchEvent(new MouseEvent('click', { ...base, button: 0, buttons: 1 })); } catch (_) {}
                      try { if (typeof el.click === 'function') el.click(); } catch (_) {}
                      return true;
                    };

                    const roots = [];
                    const seenRoots = new Set();
                    const queue = [document];
                    while (queue.length) {
                      const root = queue.shift();
                      if (!root || seenRoots.has(root)) continue;
                      seenRoots.add(root);
                      roots.push(root);
                      const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
                      for (const el of els) {
                        if (el.shadowRoot) queue.push(el.shadowRoot);
                      }
                    }

                    const dialogSelectors = [
                      '[role="dialog"]',
                      '[role="alertdialog"]',
                      '[aria-modal="true"]',
                      '.modal',
                      '.modal-dialog',
                      '.dialog',
                      '.popup',
                      '.swal2-popup',
                      '.ant-modal',
                      '.mat-dialog-container',
                      '.ui-dialog',
                      '[class*="modal"]',
                      '[class*="dialog"]',
                      '[class*="popup"]',
                      '[class*="alert"]',
                      '[id*="modal"]',
                      '[id*="dialog"]',
                      '[id*="popup"]',
                      '[id*="alert"]',
                    ];

                    const dialogSet = new Set();
                    for (const root of roots) {
                      for (const sel of dialogSelectors) {
                        const nodes = root.querySelectorAll ? root.querySelectorAll(sel) : [];
                        for (const n of nodes) {
                          if (isVisible(n)) dialogSet.add(n);
                        }
                      }
                    }

                    const isDialogLike = (el) => {
                      if (!el) return false;
                      const role = normalize(el.getAttribute?.('role'));
                      if (role === 'dialog' || role === 'alertdialog') return true;
                      const ariaModal = normalize(el.getAttribute?.('aria-modal'));
                      if (ariaModal === 'true') return true;
                      const cls = normalize(el.className);
                      const id = normalize(el.id);
                      const tag = normalize(el.tagName);
                      const blob = `${cls} ${id} ${tag}`;
                      return (
                        blob.includes('modal') ||
                        blob.includes('dialog') ||
                        blob.includes('popup') ||
                        blob.includes('alert') ||
                        blob.includes('swal') ||
                        blob.includes('notify') ||
                        blob.includes('maintenance')
                      );
                    };

                    for (const root of roots) {
                      const buttons = Array.from(
                        root.querySelectorAll(
                          'button,a,[role="button"],input[type="button"],input[type="submit"]'
                        )
                      );
                      for (const btn of buttons) {
                        const txt = normalize(btn.textContent || btn.value || btn.getAttribute?.('aria-label') || btn.getAttribute?.('title') || '');
                        if (!txt) continue;
                        if (!words.some((w) => txt === w || txt.includes(w))) continue;
                        if (!isVisible(btn)) continue;

                        let cur = btn;
                        let isInDialog = false;
                        for (let i = 0; i < 10 && cur; i += 1) {
                          if (dialogSet.has(cur) || isDialogLike(cur)) {
                            isInDialog = true;
                            break;
                          }
                          cur = cur.parentElement;
                        }

                        if (!isInDialog) continue;
                        if (clickLikeUser(btn)) return true;
                      }
                    }
                    return false;
                    """
                )
            )
            if clicked:
                print("[•] dismissed interstitial dialog popup (OK/Next)")
                time.sleep(0.25)
                return True
        except Exception:
            pass
        time.sleep(0.15)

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
    return re.sub(
        r"(?:gcpu|dbcu|pmooyahu)[0-9]+\.plumpos\.com",
        target,
        url,
        flags=re.I,
    )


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
    if any(
        route in lower
        for route in (
            "/mooyah01/hwposdashboard/",
            "/hwot007/hwposdashboard/",
            "/dbc/hwposdashboard/",
            "/dbc1/hwposdashboard/",
        )
    ):
        return True
    if "/appredirection" in lower:
        return True
    _host, _blob, selected_obj = extract_selected_object_hash_from_url(url)
    return bool(selected_obj)


def is_target_org_app_context(url: str, org: str) -> bool:
    if org == "mooyah":
        parsed = urlsplit(url)
        return (parsed.scheme == "https" and parsed.netloc in MOOYAH_HOSTS
                and parsed.path.startswith("/mooyah01/"))
    if not is_post_org_app_context(url):
        return False
    expected_prefix = expected_host_prefix_for_org(org)
    if expected_prefix is None:
        return True
    return host_matches_org(extract_host_from_url(url), org)


def is_wrong_org_app_context(url: str, org: str) -> bool:
    if not is_post_org_app_context(url):
        return False
    host = extract_host_from_url(url)
    return bool(host and not host_matches_org(host, org))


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
    app_root: str,
    cookie_header: str,
    user_agent: str,
    csrf_token: str,
) -> Dict[str, str]:
    headers = {
        "User-Agent": user_agent,
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json;charset=utf-8",
        "Origin": f"https://{host}",
        "Referer": f"https://{host}/{app_root}/",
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
) -> Tuple[Optional[str], str, Optional[str]]:
    payload = build_probe_payload(selected_object_hash)
    body = json.dumps(payload, separators=(",", ":"))
    cookie_header = build_cookie_header(cookie_dict)
    if not cookie_header:
        return None, "", None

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
        if host in MOOYAH_HOSTS:
            from fetch_mooyah_daily_sales import MooyahClient, SESSION_PROBE_ERRORS
            for token in tokens:
                client = MooyahClient({"host": host, "app_root": "mooyah01", "csrf": token,
                                       "selected_object_hash": selected_object_hash}, cookie_dict)
                try:
                    client.identity(selected_object_hash)
                    return host, token, "mooyah01"
                except SESSION_PROBE_ERRORS:
                    continue
                finally:
                    client.http.close()
            continue
        for app_root in app_roots_for_host(host):
            probe_path = (
                f"/{app_root}/rest/auth/ajax/"
                f"{PROBE_ACTION_ID.split('_', 1)[0]}.custAppStoreList"
            )
            url = f"https://{host}{probe_path}"
            for token in tokens:
                token_kind = "set" if token else "empty"
                print(f"[probe] host={host} csrf={token_kind} -> POST {probe_path}")
                headers = build_probe_headers(
                    host=host,
                    app_root=app_root,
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
                    return host, token, app_root
                if status not in {401, 403, 404}:
                    break
    return None, "", None


def main() -> None:
    global USER_DATA_DIR, CAPTURE_MOOYAH_CONTEXT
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
        help="prefer a supported Plum app host; probe will fallback if needed",
    )
    ap.add_argument(
        "--launch-url",
        default=None,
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
    ap.add_argument(
        "--debugger-address",
        default=None,
        help="attach to an existing Chrome debugging endpoint, e.g. 127.0.0.1:9223",
    )
    ap.add_argument(
        "--profile-lock-file",
        type=Path,
        default=None,
        help="cross-process lock used to serialize the shared Chrome profile",
    )
    ap.add_argument(
        "--profile-lock-timeout-seconds",
        type=float,
        default=_positive_float_env("PLUM_BROWSER_LOCK_TIMEOUT_SEC", 300.0),
        help="maximum time to wait for another session helper (default: 300)",
    )
    ap.add_argument(
        "--chrome-start-attempts",
        type=int,
        default=3,
        help="number of Chrome startup attempts (default: 3)",
    )
    ap.add_argument(
        "--chrome-start-retry-seconds",
        type=float,
        default=_positive_float_env("PLUM_CHROME_START_RETRY_SEC", 3.0),
        help="delay between Chrome startup attempts (default: 3)",
    )
    ap.add_argument(
        "--profile-release-wait-seconds",
        type=float,
        default=_positive_float_env("PLUM_BROWSER_RELEASE_WAIT_SEC", 15.0),
        help="time to wait for the shared profile to be released (default: 15)",
    )
    ap.add_argument(
        "--use-current-page",
        action="store_true",
        help="when attaching to Chrome, keep the currently open page instead of navigating",
    )
    ns = ap.parse_args()

    if load_dotenv is not None:
        load_dotenv(SCRIPT_DIR.parents[1] / "gcp-backend" / ".env", override=False)

    target_org = (ns.org or "").strip().lower()
    sso_url = MOOYAH_SSO_URL if target_org == "mooyah" else SSO_URL
    password_setting = "MOOYAH_PLUM_PASSWORD" if target_org == "mooyah" else "PLUM_ALTAMETRICS_PASSWORD"
    if target_org == "mooyah":
        # Separate the browser identity and cached files from the other tenants.
        USER_DATA_DIR = str(Path.home() / "chrome-profiles" / "mooyah-plum")
        CAPTURE_MOOYAH_CONTEXT = True
        os.umask(0o077)
        if not ns.profile_lock_file:
            ns.profile_lock_file = Path(USER_DATA_DIR + ".automation.lock")
        if ns.cookies_file == COOKIES_OUT:
            ns.cookies_file = DATA_DIR / "mooyah_session" / "cookies.json"
        if ns.headers_file == HEADERS_OUT:
            ns.headers_file = DATA_DIR / "mooyah_session" / "headers.json"
    elif not ns.profile_lock_file:
        ns.profile_lock_file = Path(os.getenv("PLUM_BROWSER_LOCK_FILE", PROFILE_LOCK_FILE))
    pinned_host = normalize_gcpu_host(ns.host)
    if ns.host and not pinned_host:
        raise SystemExit("--host must be a supported Plum host")
    if pinned_host and not host_matches_org(pinned_host, target_org):
        print(
            "[WARN] ignoring stale host from a different Plum organization; "
            f"org={target_org or '<unspecified>'} host={pinned_host}"
        )
        pinned_host = None

    lock_path = ns.profile_lock_file.expanduser()
    lock_handle = acquire_browser_profile_lock(
        lock_path,
        max(0.1, float(ns.profile_lock_timeout_seconds)),
    )
    drv: webdriver.Chrome | None = None
    driver_log_path: Path | None = None
    session_completed = False
    try:
        debugger_address = (ns.debugger_address or "").strip() or None
        drv, driver_log_path = start_driver_with_retries(
            headful=ns.headful,
            window_width=max(ns.window_width, 1200),
            window_height=max(ns.window_height, 800),
            debugger_address=debugger_address,
            attempts=max(1, int(ns.chrome_start_attempts)),
            retry_seconds=max(0.1, float(ns.chrome_start_retry_seconds)),
            profile_release_wait_seconds=max(
                0.0, float(ns.profile_release_wait_seconds)
            ),
        )
        start_url = (ns.launch_url or sso_url).strip() or sso_url
        active_launch_url = (
            start_url if target_org == "mooyah" or "/launch-app" in start_url.lower() else DEFAULT_LAUNCH_URL
        )
        if pinned_host:
            start_url = force_gcpu_host(start_url, pinned_host)
            active_launch_url = force_gcpu_host(active_launch_url, pinned_host)

        plumpos_hits = 0
        if ns.use_current_page:
            print(f"[•] attaching to current page: {_summarize_browser_url(drv.current_url)}")
        else:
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
        next_login_submit_at = 0.0
        login_submit_attempted = False
        recovered_wrong_org = False
        # An unattended helper shares the report queue with the other brands.
        # Bound browser selection itself, including repeated unchanged login pages.
        selection_deadline = time.monotonic() + _positive_float_env(
            "PLUM_ORG_SELECTION_TIMEOUT_SEC", 120.0
        )

        for _ in range(180):
            switch_to_latest_window(drv)
            pre_cur = (drv.current_url or "").strip()
            login_failure = detect_sso_auth_failure(drv)
            if login_failure:
                raise SystemExit(
                    f"SSO authentication failed: {login_failure}. "
                    f"Unlock the account or update {password_setting} before retrying."
                )
            if not is_wrong_org_app_context(pre_cur, target_org):
                if is_on_org_chooser_page(drv):
                    if org_selection_done:
                        print("[•] org chooser appeared; resuming org selection")
                        next_org_click_at = 0.0
                    org_selection_done = False
                elif is_target_org_app_context(pre_cur, target_org):
                    org_selection_done = True

                _, active_launch_url, plumpos_hits = redirect_if_plumpos_home(
                    drv,
                    active_launch_url,
                    plumpos_hits,
                    pinned_host,
                    force_launch_redirect=not org_selection_done,
                )
                maybe_dismiss_interstitial_popup(drv, timeout=0.5)
                maybe_accept_resolution_warning(drv, timeout=0.6)

            switch_to_latest_window(drv)
            mid_cur = (drv.current_url or "").strip()
            if not ns.use_current_page and time.monotonic() >= selection_deadline:
                raise SystemExit(
                    f"Timed out waiting for the {target_org} Plum session "
                    f"at {_summarize_browser_url(mid_cur)}."
                )
            if is_wrong_org_app_context(mid_cur, target_org):
                wrong_host = extract_host_from_url(mid_cur) or "unknown"
                if recovered_wrong_org:
                    raise SystemExit(
                        f"Plum returned {wrong_host} again after signing in for {target_org}."
                    )
                print(f"[WARN] reached {wrong_host} while selecting {target_org}; restarting SSO")
                recovered_wrong_org = True
                drv.delete_all_cookies()
                # Start with SSO, without replaying the rejected tenant's app context.
                drv.get(sso_url)
                login_submit_attempted = False
                next_login_submit_at = 0.0
                org_click_attempts = 0
                latest_context = {}
                latest_blob = None
                latest_host_from_context = None
                org_selection_done = False
                next_org_click_at = 0.0
                last_progress_at = time.time()
                continue
            if (
                is_login_url(mid_cur)
                and not login_submit_attempted
                and time.time() >= next_login_submit_at
            ):
                login_submit_attempted = maybe_submit_sso_login(drv, timeout=0.6, org=target_org)
                next_login_submit_at = time.time() + 3.0
                switch_to_latest_window(drv)
                mid_cur = (drv.current_url or "").strip()
                login_failure = detect_sso_auth_failure(drv)
                if login_failure:
                    raise SystemExit(
                        f"SSO authentication failed: {login_failure}. "
                        f"Unlock the account or update {password_setting} before retrying."
                    )
                if is_wrong_org_app_context(mid_cur, target_org):
                    continue
            if is_on_org_chooser_page(drv):
                if org_selection_done:
                    print("[•] org chooser appeared; resuming org selection")
                    next_org_click_at = 0.0
                org_selection_done = False
            elif is_target_org_app_context(mid_cur, target_org):
                org_selection_done = True

            if not org_selection_done and not is_login_url(mid_cur) and time.time() >= next_org_click_at:
                # On first attempt, wait for org chooser page to render after login
                if org_click_attempts == 0:
                    print("[•] waiting for org chooser page to appear...")
                    wait_for_org_chooser_page(drv, timeout=10)
                    time.sleep(1.0)  # extra settle time for JS rendering

                org_selection_submitted = False
                if target_org == "rusty":
                    # Use longer timeout on early attempts since page may still be loading
                    click_timeout = 5 if org_click_attempts < 3 else 2
                    org_selection_submitted = maybe_click_rusty_org_card(
                        drv,
                        timeout=click_timeout,
                    )
                elif target_org == "dunn":
                    click_timeout = 5 if org_click_attempts < 3 else 2
                    org_selection_submitted = maybe_click_dunn_franchise_group(
                        drv,
                        timeout=click_timeout,
                    )
                elif target_org == "mooyah":
                    org_selection_submitted = maybe_click_mooyah_org_card(drv)
                else:
                    org_selection_submitted = maybe_pick_org(drv, ns.org, timeout=2)
                org_click_attempts += 1

                if org_selection_submitted:
                    print("[•] org selection submitted; waiting for session context...")
                    time.sleep(1.0)

                if org_click_attempts in {3, 10} and is_on_org_chooser_page(drv):
                    log_org_debug_state(
                        drv,
                        f"chooser-still-visible-after-attempt-{org_click_attempts}",
                    )
                    save_debug_screenshot(drv, f"org-chooser-attempt-{org_click_attempts}")

                if org_click_attempts % 10 == 0:
                    print(
                        "[•] still waiting for org/app context; "
                        f"org click retries={org_click_attempts}"
                    )
                # Keep retrying org selection while waiting for app context,
                # but throttle attempts to avoid hammering dynamic UI.
                next_org_click_at = time.time() + 1.5

            switch_to_latest_window(drv)
            cur = (drv.current_url or "").strip()
            host_from_cur, blob, selected_obj = extract_selected_object_hash_from_url(cur)
            context_matches_org = is_target_org_app_context(cur, target_org)
            if target_org == "mooyah" and context_matches_org:
                host_from_cur = urlsplit(cur).netloc
                if not all(selected_obj.get(k) for k in ("sauPK", "scuPK", "scPK", "sccPK")):
                    selected_obj = mooyah_browser_context(drv, host_from_cur) or latest_context
            if host_from_cur and context_matches_org:
                latest_host_from_context = host_from_cur
            if blob and context_matches_org:
                latest_blob = blob
            if selected_obj and context_matches_org:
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
                    f"(count={refresh_count}, url={_summarize_browser_url(cur)})"
                )
                if refresh_count == 1 and is_on_org_chooser_page(drv):
                    log_org_debug_state(drv, "chooser-stalled-before-first-refresh")
                    log_browser_console(drv, "chooser-stalled-before-first-refresh")
                    save_debug_screenshot(drv, "org-chooser-before-refresh")
                    save_debug_page_html(drv, "org-chooser-before-refresh")
                try:
                    drv.refresh()
                    time.sleep(1.0)
                except Exception as exc:
                    print(f"[WARN] refresh failed: {exc}")
                # Give org/app click routines another chance immediately after refresh.
                next_org_click_at = 0.0
                last_progress_at = time.time()
                continue

            if (
                selected_obj
                and has_jsession
                and not is_login_url(cur)
                and context_matches_org
            ):
                reached_session_context = True
                break
            time.sleep(0.5)

        switch_to_latest_window(drv)
        final_url = (drv.current_url or "").strip()
        if is_login_url(final_url):
            login_failure = detect_sso_auth_failure(drv)
            if login_failure:
                raise SystemExit(
                    f"SSO authentication failed: {login_failure}. "
                    f"Unlock the account or update {password_setting} before retrying."
                )
            print(f"[!] still on login page after flow: {_summarize_browser_url(final_url)}")
            raise SystemExit(
                "Session is not authenticated. Sign in with this Chrome profile, then rerun helper."
            )
        if not reached_session_context:
            print(
                "[org-debug] session context failure summary "
                f"attempts={org_click_attempts} refreshes={refresh_count} "
                f"url={_summarize_browser_url(final_url)}"
            )
            log_org_debug_state(drv, "session-context-failed")
            log_browser_console(drv, "session-context-failed")
            save_debug_screenshot(drv, "session-context-failed")
            save_debug_page_html(drv, "session-context-failed")
            raise SystemExit(
                "Did not reach post-org app context with decoded session data; aborting."
            )
        if not is_target_org_app_context(final_url, target_org):
            final_host = extract_host_from_url(final_url) or "unknown"
            raise SystemExit(
                f"Refusing to save {final_host} session for requested org {target_org}."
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
        hosts_to_try = [
            host
            for host in (primary_host, secondary_host)
            if host and host_matches_org(host, target_org)
        ]
        if target_org == "mooyah":
            hosts_to_try = [live_host] if live_host in MOOYAH_HOSTS else []
        elif not hosts_to_try:
            hosts_to_try = (
                ["dbcu1.plumpos.com", "dbcu2.plumpos.com"]
                if target_org == "dunn"
                else ["gcpu2.plumpos.com", "gcpu1.plumpos.com"]
            )

        print(f"[•] probe host order: {hosts_to_try}")
        validated_host, validated_token, validated_app_root = run_validation_probe(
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
        if not host_matches_org(validated_host, target_org):
            raise SystemExit(
                f"Refusing to save {validated_host} session for requested org {target_org}."
            )

        host = validated_host
        token = validated_token
        app_root = validated_app_root or app_root_for_host(host)

        ns.cookies_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        ns.headers_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        ns.cookies_file.write_text(json.dumps(jar, indent=2))
        ns.headers_file.write_text(
            json.dumps(
                {
                    "csrf": token,
                    "host": host,
                    "app_root": app_root,
                    "selected_object_hash": latest_context,
                },
                indent=2,
            )
        )
        if target_org == "mooyah":
            ns.cookies_file.chmod(0o600)
            ns.headers_file.chmod(0o600)
        print(f"✔ cookies saved to {ns.cookies_file}")
        print(f"✔ csrf present = {bool(token)}")
        print(f"✔ host  = {host}")
        print(f"✔ final_url = {_summarize_browser_url(final_url)}")
        session_completed = True
    finally:
        if drv is not None:
            if ns.debugger_address:
                try:
                    drv.service.stop()
                except Exception as exc:
                    print(f"[WARN] failed to stop attached ChromeDriver service: {exc}")
            else:
                try:
                    drv.quit()
                except Exception as exc:
                    print(f"[WARN] Chrome quit failed: {exc}")
                remaining = wait_for_profile_processes_to_exit(
                    max(0.0, float(ns.profile_release_wait_seconds))
                )
                if remaining:
                    print(
                        "[WARN] Chrome profile processes remained after quit; "
                        f"pids={[pid for pid, _ in remaining]}"
                    )
        if session_completed and driver_log_path is not None:
            try:
                driver_log_path.unlink(missing_ok=True)
            except OSError:
                pass
        elif driver_log_path is not None:
            print(f"[browser-start] retaining failed-session log={driver_log_path}")
        release_browser_profile_lock(lock_handle, lock_path)


if __name__ == "__main__":
    main()
