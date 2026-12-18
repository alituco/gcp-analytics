#!/usr/bin/env python3
"""Fetch Toast restaurant metrics with a browser-authenticated web session.

The browser is used only to establish a fresh Toast session and capture the
short-lived bearer token already issued to the logged-in web application. The
token is kept in memory and is never included in logs or output files.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, TextIO
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

import requests
from selenium.common.exceptions import (
    StaleElementReferenceException,
    TimeoutException,
    WebDriverException,
)
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover
    load_dotenv = None


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
LOCAL_TOAST_ENV = REPO_ROOT / "scratch" / "toast" / "login" / ".env"
# Only a known store can select a credential namespace or browser profile.
LEGACY_TOAST_STORE = "3959"
TOAST_STORES = (LEGACY_TOAST_STORE, "3973")

TOAST_HOME_URL = "https://www.toasttab.com/restaurants/admin/home"
TOAST_GRAPHQL_URL = (
    "https://www.toasttab.com/api/service/restaurant-admin-graphql/v1/graphql"
)
TOAST_SALES_SUMMARY_URL = (
    "https://www.toasttab.com/restaurants/admin/reports/sales/sales-summary"
)
TOAST_REPORT_REQUEST_URL = "https://www.toasttab.com/api/service/report-generator/v1/reportRequest"
TOAST_REPORT_RESULT_RE = re.compile(
    r"https://www\.toasttab\.com/api/service/report-generator/v1/"
    r"reportRequest/([0-9a-f-]+)/results",
    re.IGNORECASE,
)
OPERATION_NAME = "GetRestaurantMetrics"
PERSISTED_QUERY_HASH = "838dec8dad0dc805467790953bf7c861016bfb37"
APOLLO_CLIENT_NAME = "restaurant-home-page-layout"
DEFAULT_APOLLO_CLIENT_VERSION = "289"
JWT_RE = re.compile(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")


class ToastBrowserError(RuntimeError):
    code = "toast_browser_failed"
    public_detail = "Toast report could not be retrieved."


class ToastSecurityVerificationRequired(ToastBrowserError):
    code = "toast_security_verification_required"
    public_detail = "Complete verification in this store's Toast browser."


class ToastAuthenticationRequired(ToastBrowserError):
    code = "toast_authentication_required"
    public_detail = "Check this store's Toast sign-in and reporting access."


class ToastCredentialsMissing(ToastAuthenticationRequired):
    code = "toast_credentials_missing"
    public_detail = "Toast credentials are missing for this store."


class ToastScopeMismatch(ToastBrowserError):
    code = "toast_scope_mismatch"
    public_detail = "The Toast store, profile or report selection did not match."


class ToastBrowserUnavailable(ToastBrowserError):
    code = "toast_browser_unavailable"
    public_detail = "The Toast browser or report is unavailable."


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def toast_store_key(value: Any) -> str:
    if not isinstance(value, str) or value not in TOAST_STORES:
        raise ValueError("Invalid or unsupported Toast store_key")
    return value


def load_credentials(store_key: str) -> tuple[str, str]:
    store_key = toast_store_key(store_key)
    if load_dotenv is not None and LOCAL_TOAST_ENV.is_file():
        load_dotenv(LOCAL_TOAST_ENV, override=False)

    if store_key == LEGACY_TOAST_STORE:
        email = (os.getenv("TOAST_EMAIL") or os.getenv("toast_email") or "").strip()
        password = os.getenv("TOAST_PASSWORD") or os.getenv("toast_password") or ""
    else:
        email = os.getenv(f"TOAST_{store_key}_EMAIL", "").strip()
        password = os.getenv(f"TOAST_{store_key}_PASSWORD", "")
    if not email or not password:
        raise ToastCredentialsMissing(ToastCredentialsMissing.public_detail)
    return email, password


def acquire_profile_lock(profile_dir: Path, timeout_seconds: float) -> TextIO:
    lock_path = profile_dir.parent / f"{profile_dir.name}.automation.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    handle = lock_path.open("a+", encoding="utf-8")
    deadline = time.monotonic() + max(1.0, timeout_seconds)
    while True:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            if time.monotonic() >= deadline:
                handle.close()
                raise TimeoutError(
                    f"timed out waiting for Toast Chrome profile lock: {lock_path}"
                )
            time.sleep(0.25)
    return handle


def release_profile_lock(handle: TextIO) -> None:
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    finally:
        handle.close()


def _install_request_capture(driver: Any) -> None:
    driver.execute_cdp_cmd("Network.enable", {})
    driver.execute_cdp_cmd(
        "Page.addScriptToEvaluateOnNewDocument",
        {
            "source": r"""
              (() => {
                const capture = (headers) => {
                  if (!headers) return;
                  try {
                    const entries = headers instanceof Headers
                      ? Array.from(headers.entries())
                      : Array.isArray(headers)
                        ? headers
                        : Object.entries(headers);
                    for (const [key, value] of entries) {
                      if (String(key).toLowerCase() !== 'authorization') continue;
                      const text = String(value || '');
                      if (text.toLowerCase().startsWith('bearer ')) {
                        window.__toastCapturedAuthorization = text;
                      }
                    }
                  } catch (_) {}
                };

                const originalFetch = window.fetch;
                window.fetch = function(input, init) {
                  capture(init && init.headers);
                  if (input && input.headers) capture(input.headers);
                  return originalFetch.apply(this, arguments);
                };

                const originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
                XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
                  capture({ [name]: value });
                  return originalSetRequestHeader.apply(this, arguments);
                };
              })();
            """
        },
    )


def build_driver(profile_dir: Path, *, headful: bool) -> Any:
    if not headful:
        raise ToastBrowserUnavailable(
            "Toast UC mode requires a visible browser; set TOAST_SESSION_HEADFUL=true"
        )

    from seleniumbase import Driver

    profile_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    driver = Driver(
        browser="chrome",
        uc=True,
        headed=True,
        log_cdp_events=True,
        user_data_dir=str(profile_dir),
        window_size="1400,900",
    )
    _install_request_capture(driver)
    return driver


def _open_toast_home(driver: Any) -> None:
    uc_open = getattr(driver, "uc_open_with_reconnect", None)
    if callable(uc_open):
        uc_open(TOAST_HOME_URL, reconnect_time=4)
        return
    driver.get(TOAST_HOME_URL)


def is_security_verification_page(driver: Any) -> bool:
    try:
        title = (driver.title or "").strip().lower()
        body_text = driver.execute_script(
            "return String(document.body && document.body.innerText || '').slice(0, 4000);"
        )
    except Exception:
        return False

    text = f"{title}\n{str(body_text or '').lower()}"
    return any(
        marker in text
        for marker in (
            "just a moment",
            "performing security verification",
            "verifies you are not a bot",
        )
    )


def click_primary_continue(driver: Any) -> bool:
    selectors = (
        "button[type='submit']",
        "button[data-action-button-primary='true']",
        "._button-login-password",
    )
    for selector in selectors:
        for element in driver.find_elements(By.CSS_SELECTOR, selector):
            if not element.is_displayed() or not element.is_enabled():
                continue
            element.click()
            return True
    return False


def ensure_logged_in(driver: Any, email: str, password: str) -> None:
    current_url = str(getattr(driver, "current_url", "") or "").lower()
    if (
        "www.toasttab.com" not in current_url
        or "auth.toasttab.com" in current_url
        or "/login" in current_url
    ):
        _open_toast_home(driver)
    timeout_seconds = max(
        30, int(os.getenv("TOAST_LOGIN_TIMEOUT_SEC", "240"))
    )
    verification_grace_seconds = max(
        5, int(os.getenv("TOAST_SECURITY_VERIFICATION_GRACE_SEC", "30"))
    )
    deadline = time.monotonic() + timeout_seconds
    submitted_identifier = False
    submitted_password = False
    submitted_login_landing = False
    deferred_webauthn_enrollment = False
    verification_seen = False
    verification_deadline: float | None = None

    while time.monotonic() < deadline:
        if is_security_verification_page(driver):
            if not verification_seen:
                print(
                    "[toast-metrics] waiting for Toast security verification "
                    "to complete in the persistent Chrome profile",
                    flush=True,
                )
                verification_seen = True
                verification_deadline = time.monotonic() + verification_grace_seconds
            if verification_deadline is not None and time.monotonic() >= verification_deadline:
                raise ToastSecurityVerificationRequired(
                    "Toast security verification requires manual action in the "
                    "persistent browser session"
                )
            time.sleep(1)
            continue

        current_url = driver.current_url.lower()
        if (
            "mfa-webauthn-platform-enrollment" in current_url
            and not deferred_webauthn_enrollment
        ):
            deferred = False
            for element in driver.find_elements(
                By.CSS_SELECTOR, "button, a, [role='button']"
            ):
                try:
                    if not element.is_displayed() or not element.is_enabled():
                        continue
                    label = (element.text or "").strip().lower()
                    if label != "remind me later":
                        continue
                    element.click()
                    deferred = True
                    break
                except StaleElementReferenceException:
                    break
            if deferred:
                deferred_webauthn_enrollment = True
                time.sleep(2)
                continue

        if (
            "www.toasttab.com" in current_url
            and "auth.toasttab.com" not in current_url
            and "/login" not in current_url
        ):
            try:
                WebDriverWait(driver, 20).until(
                    lambda d: d.execute_script("return document.readyState")
                    in {"interactive", "complete"}
                )
            except TimeoutException:
                pass
            return

        if (
            "www.toasttab.com/login" in current_url
            and not submitted_login_landing
        ):
            clicked = False
            for element in driver.find_elements(
                By.CSS_SELECTOR, "button, a, [role='button']"
            ):
                try:
                    if not element.is_displayed() or not element.is_enabled():
                        continue
                    label = (element.text or "").strip().lower()
                    if "continue" not in label and "log in" not in label:
                        continue
                    element.click()
                    clicked = True
                    break
                except StaleElementReferenceException:
                    break
            if clicked:
                submitted_login_landing = True
                time.sleep(2)
                continue

        password_fields = driver.find_elements(By.CSS_SELECTOR, "input[type='password']")
        visible_password = next(
            (field for field in password_fields if field.is_displayed()), None
        )
        if visible_password is not None and not submitted_password:
            visible_password.clear()
            visible_password.send_keys(password)
            if not click_primary_continue(driver):
                visible_password.submit()
            submitted_password = True
            time.sleep(2)
            continue

        identifier_fields = driver.find_elements(
            By.CSS_SELECTOR,
            "input[name='username'], input[type='email'], input[autocomplete='username']",
        )
        visible_identifier = next(
            (
                field
                for field in identifier_fields
                if field.is_displayed() and not field.get_attribute("readonly")
            ),
            None,
        )
        if visible_identifier is not None and not submitted_identifier:
            visible_identifier.clear()
            visible_identifier.send_keys(email)
            if not click_primary_continue(driver):
                visible_identifier.submit()
            submitted_identifier = True
            time.sleep(2)
            continue

        time.sleep(0.5)

    if verification_seen or is_security_verification_page(driver):
        raise ToastSecurityVerificationRequired(
            "Toast security verification requires manual action in the "
            "persistent browser session"
        )
    raise ToastAuthenticationRequired("Toast login did not complete")


def find_bearer_in_storage(driver: Any) -> str | None:
    values = driver.execute_script(
        r"""
          const values = [];
          for (const storage of [window.localStorage, window.sessionStorage]) {
            try {
              for (let i = 0; i < storage.length; i++) {
                values.push(String(storage.getItem(storage.key(i)) || ''));
              }
            } catch (_) {}
          }
          return values;
        """
    )
    for value in values or []:
        match = JWT_RE.search(str(value))
        if match:
            return match.group(0)
    return None


def find_bearer_from_performance_logs(driver: Any) -> str | None:
    try:
        entries = driver.get_log("performance")
    except (AttributeError, WebDriverException):
        return None
    for entry in entries:
        try:
            message = json.loads(entry["message"])["message"]
        except (KeyError, TypeError, json.JSONDecodeError):
            continue
        if message.get("method") not in {
            "Network.requestWillBeSent",
            "Network.requestWillBeSentExtraInfo",
        }:
            continue
        params = message.get("params") or {}
        request = params.get("request") or {}
        headers = request.get("headers") or params.get("headers") or {}
        for key, value in headers.items():
            if str(key).lower() != "authorization":
                continue
            text = str(value)
            if text.lower().startswith("bearer "):
                return text.split(" ", 1)[1].strip()
    return None


def capture_bearer_token(driver: Any) -> str:
    timeout_seconds = max(
        10, int(os.getenv("TOAST_TOKEN_CAPTURE_TIMEOUT_SEC", "60"))
    )
    deadline = time.monotonic() + timeout_seconds
    refresh_at = time.monotonic() + 12
    refreshed = False
    while time.monotonic() < deadline:
        captured = driver.execute_script(
            "return window.__toastCapturedAuthorization || null;"
        )
        if isinstance(captured, str) and captured.lower().startswith("bearer "):
            return captured.split(" ", 1)[1].strip()

        from_logs = find_bearer_from_performance_logs(driver)
        if from_logs:
            return from_logs

        from_storage = find_bearer_in_storage(driver)
        if from_storage:
            return from_storage

        if not refreshed and time.monotonic() >= refresh_at:
            driver.refresh()
            refreshed = True

        time.sleep(0.5)
    raise ToastAuthenticationRequired("Toast web session did not authenticate")


def request_metrics(
    *,
    token: str,
    user_agent: str,
    business_date: str,
    restaurant_guid: str,
    management_set_guid: str,
    restaurant_set_guid: str,
    apollo_client_version: str,
) -> dict[str, Any]:
    variables = {
        "restaurantGuid": restaurant_guid,
        "businessDay": business_date,
        "compareTo": "SAME_DAY_LAST_WEEK",
        "by": "SALES_CATEGORY",
        "includeDiscountAmount": True,
        "includeNetSales": True,
        "includeNetSalesGrouped": True,
        "includeLaborCost": False,
        "includeLaborCostAsPercentageOfNetSales": False,
    }
    extensions = {
        "persistedQuery": {"version": 1, "sha256Hash": PERSISTED_QUERY_HASH}
    }
    query = urlencode(
        {
            "operationName": OPERATION_NAME,
            "variables": json.dumps(variables, separators=(",", ":")),
            "extensions": json.dumps(extensions, separators=(",", ":")),
        }
    )
    headers = {
        "Accept": "*/*",
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Referer": TOAST_HOME_URL,
        "User-Agent": user_agent,
        "apollographql-client-name": APOLLO_CLIENT_NAME,
        "apollographql-client-version": apollo_client_version,
        "toast-management-set-guid": management_set_guid,
        "toast-persistent-query-hash": PERSISTED_QUERY_HASH,
        "toast-restaurant-external-id": restaurant_guid,
        "toast-restaurant-set-guid": restaurant_set_guid,
    }
    response = requests.get(
        f"{TOAST_GRAPHQL_URL}?{query}", headers=headers, timeout=90
    )
    try:
        body: Any = response.json()
    except ValueError:
        body = {"unparsedText": response.text[:10_000]}
    return {
        "businessDate": business_date,
        "operationName": OPERATION_NAME,
        "requestVariables": variables,
        "httpStatus": response.status_code,
        "responseBody": body,
    }


def _clear_performance_logs(driver: Any) -> None:
    try:
        driver.get_log("performance")
    except (AttributeError, WebDriverException):
        pass


def _parse_report_result_url(raw_url: Any) -> tuple[str, str] | None:
    url = str(raw_url or "").strip()
    if not url:
        return None
    parsed = urlsplit(url)
    canonical_url = f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
    match = TOAST_REPORT_RESULT_RE.fullmatch(canonical_url)
    if not match:
        return None
    return canonical_url, match.group(1)


def _sales_summary_location(post_data: str, compact_date: str) -> str:
    # The location selector in the URL is opaque. Verify the single restaurant
    # and date actually submitted by the page, retaining only its location ID.
    try:
        body = json.loads(post_data)
        [[location]] = body["locations"]
        [period] = body["dateRanges"]["customDateRanges"]
        if (
            body["reportName"] != "sales/SalesSummary"
            or location["locationType"] != "RESTAURANT"
            or str(period["startDateYYYYMMDD"]) != compact_date
            or str(period["endDateYYYYMMDD"]) != compact_date
        ):
            raise ValueError
        return str(UUID(str(location["locationGuid"])))
    except (KeyError, TypeError, ValueError):
        raise ToastScopeMismatch(ToastScopeMismatch.public_detail) from None


def _report_result_url_from_logs(
    driver: Any, compact_date: str, observed_locations: set[str] | None
) -> tuple[str, str] | None:
    try:
        entries = driver.get_log("performance")
    except (AttributeError, WebDriverException):
        return None
    result = None
    for entry in entries:
        try:
            message = json.loads(entry["message"])["message"]
        except (KeyError, TypeError, json.JSONDecodeError):
            continue
        if message.get("method") != "Network.requestWillBeSent":
            continue
        request = (message.get("params") or {}).get("request") or {}
        if (
            observed_locations is not None
            and request.get("method") == "POST"
            and str(request.get("url", "")).split("?", 1)[0].rstrip("/") == TOAST_REPORT_REQUEST_URL
        ):
            if observed_locations:
                raise ToastScopeMismatch("Multiple Toast reports were requested")
            observed_locations.add(_sales_summary_location(request.get("postData"), compact_date))
        found = _parse_report_result_url(request.get("url"))
        if found:
            if observed_locations is None:
                return found
            # Polling one result repeatedly is valid. A result before the
            # scoped POST or two different result IDs cannot be attributed.
            if not observed_locations or (result is not None and result != found):
                raise ToastScopeMismatch("Ambiguous Toast report results")
            result = found
    return result


def _report_result_url_from_resource_timing(
    driver: Any,
) -> tuple[str, str] | None:
    try:
        urls = driver.execute_script(
            """
              return performance.getEntriesByType('resource')
                .map((entry) => String(entry.name || ''))
                .filter((url) => url.includes(
                  '/api/service/report-generator/v1/reportRequest/'
                ));
            """
        )
    except WebDriverException:
        return None
    for raw_url in reversed(urls or []):
        found = _parse_report_result_url(raw_url)
        if found:
            return found
    return None


def _wait_for_report_result_url(
    driver: Any,
    *,
    timeout_seconds: float,
    compact_date: str,
    observed_locations: set[str] | None,
) -> tuple[str, str] | None:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        found = _report_result_url_from_logs(driver, compact_date, observed_locations)
        if not found and observed_locations is None:
            found = _report_result_url_from_resource_timing(driver)
        if found:
            return found
        if is_security_verification_page(driver):
            raise ToastSecurityVerificationRequired(
                "Toast security verification requires manual action in the "
                "persistent browser session"
            )
        current_url = str(getattr(driver, "current_url", "") or "").lower()
        if "auth.toasttab.com" in current_url or "/login" in current_url:
            raise ToastAuthenticationRequired(
                "Toast session expired while loading Sales Summary"
            )
        time.sleep(0.25)
    return None


def check_report_selection(
    url: str, store_key: str, compact_date: str, report_location_token: str
) -> None:
    # Toast can redirect to a default restaurant. Never label a different
    # selection with the caller's store key. The original single-store view
    # can omit its location selector.
    page = urlsplit(url)
    params = parse_qs(page.query, keep_blank_values=True)
    if (
        f"{page.scheme}://{page.netloc}{page.path.rstrip('/')}" != TOAST_SALES_SUMMARY_URL
        or any(params.get(key) != [compact_date] for key in ("startDate", "endDate"))
        or (
            (store_key != LEGACY_TOAST_STORE or "locations" in params)
            and params.get("locations") != [report_location_token]
        )
    ):
        raise ToastScopeMismatch(ToastScopeMismatch.public_detail)


def request_sales_summary_report(
    *,
    driver: Any,
    store_key: str,
    token: str,
    user_agent: str,
    business_date: str,
    restaurant_guid: str,
    management_set_guid: str,
    restaurant_set_guid: str,
    report_group_id: str,
    report_location_token: str,
) -> dict[str, Any]:
    compact_date = business_date.replace("-", "")
    if not re.fullmatch(r"\d{8}", compact_date):
        raise ValueError(f"invalid Toast report business date: {business_date}")
    report_page_url = (
        f"{TOAST_SALES_SUMMARY_URL}?"
        + urlencode(
            {
                "startDate": compact_date,
                "endDate": compact_date,
                "locations": report_location_token,
            }
        )
    )
    result_request: tuple[str, str] | None = None
    capture_timeout = max(
        15, int(os.getenv("TOAST_REPORT_CAPTURE_TIMEOUT_SEC", "90"))
    )
    for attempt in range(2):
        if attempt > 0:
            _open_toast_home(driver)
            time.sleep(2)
        # The legacy store can use resource timing alone. New stores require
        # the Sales Summary request from this exact navigation.
        observed_locations = None if store_key == LEGACY_TOAST_STORE else set()
        _clear_performance_logs(driver)
        driver.get(f"{report_page_url}&gcpAttempt={attempt + 1}")
        result_request = _wait_for_report_result_url(
            driver,
            timeout_seconds=capture_timeout,
            compact_date=compact_date,
            observed_locations=observed_locations,
        )
        if result_request:
            break
    if not result_request:
        raise ToastBrowserUnavailable(
            f"Toast Sales Summary did not create a report for {business_date}"
        )

    check_report_selection(
        driver.current_url, store_key, compact_date, report_location_token
    )
    result_url, report_request_id = result_request
    request_variables = {
        "businessDate": business_date,
        "reportGroupId": report_group_id,
        "reportLocationToken": report_location_token,
        "reportRequestId": report_request_id,
    }
    if observed_locations is not None:
        if observed_locations != {restaurant_guid.lower()}:
            raise ToastScopeMismatch(ToastScopeMismatch.public_detail)
        request_variables["verifiedLocationGuid"] = next(iter(observed_locations))
    headers = {
        "Accept": "*/*",
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Referer": report_page_url,
        "User-Agent": user_agent,
        "toast-management-set-guid": management_set_guid,
        "toast-restaurant-external-id": restaurant_guid,
        "toast-restaurant-set-guid": restaurant_set_guid,
    }
    poll_timeout = max(
        15, int(os.getenv("TOAST_REPORT_RESULT_TIMEOUT_SEC", "90"))
    )
    deadline = time.monotonic() + poll_timeout
    response: requests.Response | None = None
    body: Any = None
    while time.monotonic() < deadline:
        response = requests.post(result_url, headers=headers, json={}, timeout=90)
        try:
            body = response.json()
        except ValueError:
            body = {"unparsedText": response.text[:10_000]}
        if response.status_code == 200 and isinstance(body, dict):
            break
        if response.status_code in {401, 403}:
            break
        time.sleep(1)
    if response is None:
        raise ToastBrowserUnavailable("Toast Sales Summary returned no response")
    return {
        "businessDate": business_date,
        "operationName": "SalesSummaryReport",
        "requestVariables": request_variables,
        "httpStatus": response.status_code,
        "responseBody": body,
    }


class ToastBrowserWorker:
    """Own one visible Toast browser and reuse its authenticated session."""

    def __init__(
        self, profile_dir: Path, *, headful: bool, store_key: str = LEGACY_TOAST_STORE
    ) -> None:
        self.store_key = toast_store_key(store_key)
        self.profile_dir = profile_dir.expanduser().resolve()
        if store_key != LEGACY_TOAST_STORE:
            self.profile_dir = self.profile_dir.with_name(
                f"{self.profile_dir.name}-{store_key}"
            )
        self.headful = headful
        self._operation_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._profile_lock: TextIO | None = None
        self._driver: Any | None = None
        self._token: str | None = None
        self._user_agent: str | None = None
        self._state = "not_started"
        self._started_at: str | None = None
        self._last_success_at: str | None = None
        self._last_error_at: str | None = None
        self._last_error: str | None = None

    def _set_state(self, state: str, *, error: str | None = None) -> None:
        with self._state_lock:
            self._state = state
            if error is not None:
                self._last_error = error[:1_000]
                self._last_error_at = utc_now_iso()

    def health_snapshot(self) -> dict[str, Any]:
        with self._state_lock:
            return {
                "state": self._state,
                "browserStarted": self._driver is not None,
                "headful": self.headful,
                "storeKey": self.store_key,
                "startedAt": self._started_at,
                "lastSuccessAt": self._last_success_at,
                "lastErrorAt": self._last_error_at,
                "lastError": self._last_error,
            }

    def _driver_is_alive(self) -> bool:
        if self._driver is None:
            return False
        try:
            return self._driver.execute_script("return 1") == 1
        except WebDriverException:
            return False

    def _close_browser(self, *, final_state: str | None = None) -> None:
        driver = self._driver
        self._driver = None
        self._token = None
        self._user_agent = None
        if driver is not None:
            try:
                driver.quit()
            except Exception:
                pass
        if self._profile_lock is not None:
            try:
                release_profile_lock(self._profile_lock)
            finally:
                self._profile_lock = None
        if final_state is not None:
            self._set_state(final_state)

    def _start_browser(self) -> None:
        if self.profile_dir.resolve() != self.profile_dir:
            raise ToastScopeMismatch("Toast profile must not alias another directory")
        self._set_state("starting")
        timeout_seconds = max(
            1, int(os.getenv("TOAST_PROFILE_LOCK_TIMEOUT_SEC", "30"))
        )
        self._profile_lock = acquire_profile_lock(
            self.profile_dir, timeout_seconds=timeout_seconds
        )
        try:
            self._driver = build_driver(self.profile_dir, headful=self.headful)
        except Exception:
            release_profile_lock(self._profile_lock)
            self._profile_lock = None
            raise
        self._started_at = utc_now_iso()

    def _ensure_browser(self) -> None:
        if self._driver_is_alive():
            return
        self._close_browser()
        self._start_browser()

    def _refresh_authentication(self, email: str, password: str) -> None:
        if self._driver is None:
            raise ToastBrowserUnavailable("Toast browser is not running")
        ensure_logged_in(self._driver, email, password)
        if not str(self._driver.current_url or "").startswith(TOAST_HOME_URL):
            _open_toast_home(self._driver)
        else:
            self._driver.refresh()
        self._token = capture_bearer_token(self._driver)
        self._user_agent = str(
            self._driver.execute_script("return navigator.userAgent")
        )

    def _fetch_once(
        self,
        *,
        business_dates: list[str],
        store_key: str,
        restaurant_guid: str,
        management_set_guid: str,
        restaurant_set_guid: str,
        report_group_id: str,
        report_location_token: str,
    ) -> dict[str, Any]:
        if store_key != self.store_key:
            raise ToastScopeMismatch("Toast worker belongs to a different store")
        credentials = load_credentials(self.store_key)
        self._ensure_browser()
        if not self._token or not self._user_agent:
            self._refresh_authentication(*credentials)

        def fetch_all() -> list[dict[str, Any]]:
            if not self._token or not self._user_agent:
                raise ToastAuthenticationRequired("Toast bearer token is unavailable")
            return [
                request_sales_summary_report(
                    driver=self._driver,
                    store_key=self.store_key,
                    token=self._token,
                    user_agent=self._user_agent,
                    business_date=business_date,
                    restaurant_guid=restaurant_guid,
                    management_set_guid=management_set_guid,
                    restaurant_set_guid=restaurant_set_guid,
                    report_group_id=report_group_id,
                    report_location_token=report_location_token,
                )
                for business_date in business_dates
            ]

        results = fetch_all()
        if any(result.get("httpStatus") in {401, 403} for result in results):
            self._token = None
            self._refresh_authentication(*credentials)
            results = fetch_all()
        if any(result.get("httpStatus") in {401, 403} for result in results):
            raise ToastAuthenticationRequired(
                "Toast rejected the refreshed browser session"
            )

        self._last_success_at = utc_now_iso()
        self._last_error = None
        self._last_error_at = None
        self._set_state("ready")
        return {
            "generatedAt": self._last_success_at,
            "reportType": "toast_daily_metrics",
            "storeKey": store_key,
            "results": results,
            "browserSession": {
                "persistent": True,
                "mode": "seleniumbase_uc",
                "startedAt": self._started_at,
            },
        }

    def fetch_metrics(
        self,
        *,
        business_dates: list[str],
        store_key: str,
        restaurant_guid: str,
        management_set_guid: str,
        restaurant_set_guid: str,
        report_group_id: str,
        report_location_token: str,
    ) -> dict[str, Any]:
        with self._operation_lock:
            for attempt in range(2):
                try:
                    return self._fetch_once(
                        business_dates=business_dates,
                        store_key=store_key,
                        restaurant_guid=restaurant_guid,
                        management_set_guid=management_set_guid,
                        restaurant_set_guid=restaurant_set_guid,
                        report_group_id=report_group_id,
                        report_location_token=report_location_token,
                    )
                except (
                    ToastSecurityVerificationRequired,
                    ToastAuthenticationRequired,
                ) as exc:
                    # A redirect can interrupt report loading before an HTTP
                    # 401/403. Keep this browser open for verification and
                    # refresh only this store's session on its next request.
                    self._token = None
                    self._user_agent = None
                    self._set_state("auth_required", error=exc.code)
                    raise
                except WebDriverException:
                    self._set_state("failed", error=ToastBrowserUnavailable.code)
                    self._close_browser()
                    if attempt == 0:
                        continue
                    raise ToastBrowserUnavailable(
                        "Toast browser crashed after one controlled restart"
                    ) from None
                except ToastBrowserError as exc:
                    self._set_state("failed", error=exc.code)
                    raise
                except Exception:
                    self._set_state("failed", error=ToastBrowserError.code)
                    raise ToastBrowserError(ToastBrowserError.public_detail) from None
            raise ToastBrowserUnavailable("Toast browser request failed")

    def stop(self) -> None:
        with self._operation_lock:
            self._close_browser(final_state="stopped")


def write_persisted_query_diagnostic(
    driver: Any,
    output_path: Path,
) -> None:
    resource_urls = driver.execute_script(
        """
          return performance.getEntriesByType('resource')
            .map((entry) => String(entry.name || ''))
            .filter((url) => url.includes('.js'));
        """
    )
    user_agent = str(driver.execute_script("return navigator.userAgent"))
    needles = (
        PERSISTED_QUERY_HASH,
        OPERATION_NAME,
        "includeGrossSales",
        "includeOrderCount",
        "includeTax",
        "transactionCount",
    )
    matches: list[dict[str, Any]] = []
    for raw_url in dict.fromkeys(resource_urls or []):
        url = str(raw_url)
        try:
            response = requests.get(
                url,
                headers={"User-Agent": user_agent, "Referer": TOAST_HOME_URL},
                timeout=30,
            )
        except requests.RequestException:
            continue
        if response.status_code != 200:
            continue
        text = response.text
        found = next(
            ((needle, text.find(needle)) for needle in needles if needle in text),
            None,
        )
        if found is None:
            continue
        needle, index = found
        start = max(0, index - 12_000)
        end = min(len(text), index + 12_000)
        matches.append(
            {
                "url": url,
                "matched": needle,
                "snippet": text[start:end],
            }
        )

    graphql_requests: list[dict[str, Any]] = []
    for raw_url in driver.execute_script(
        """
          return performance.getEntriesByType('resource')
            .map((entry) => String(entry.name || ''))
            .filter((url) => url.includes('/graphql'));
        """
    ) or []:
        parsed = urlsplit(str(raw_url))
        params = parse_qs(parsed.query)
        variables: Any = params.get("variables", [None])[0]
        if isinstance(variables, str):
            try:
                variables = json.loads(variables)
            except json.JSONDecodeError:
                variables = None
        graphql_requests.append(
            {
                "path": parsed.path,
                "operationName": params.get("operationName", [None])[0],
                "variables": variables,
            }
        )

    output_path.write_text(
        json.dumps(
            {"matches": matches, "graphqlRequests": graphql_requests},
            ensure_ascii=True,
        ),
        encoding="utf-8",
    )
    print(
        "[toast-metrics] diagnostic "
        f"bundles_matched={len(matches)} graphql_requests={len(graphql_requests)}"
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--business-date", action="append", required=True)
    parser.add_argument("--store-key", choices=TOAST_STORES, default=LEGACY_TOAST_STORE)
    parser.add_argument("--restaurant-guid", required=True)
    parser.add_argument("--management-set-guid", required=True)
    parser.add_argument("--restaurant-set-guid", required=True)
    parser.add_argument("--report-group-id", required=True)
    parser.add_argument("--report-location-token", required=True)
    parser.add_argument(
        "--profile-dir",
        help="Base Chrome profile. Other stores use a sibling suffixed with -<store-key>.",
        default=os.getenv(
            "TOAST_CHROME_PROFILE_DIR",
            str(Path.home() / "chrome-profiles" / "toast"),
        ),
    )
    parser.add_argument("--headful", action="store_true")
    parser.add_argument("--output", required=True)
    parser.add_argument("--diagnostic-bundle-output")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    profile_dir = Path(args.profile_dir).expanduser().resolve()
    worker = ToastBrowserWorker(profile_dir, headful=args.headful, store_key=args.store_key)
    try:
        output = worker.fetch_metrics(
            business_dates=args.business_date,
            store_key=args.store_key,
            restaurant_guid=args.restaurant_guid,
            management_set_guid=args.management_set_guid,
            restaurant_set_guid=args.restaurant_set_guid,
            report_group_id=args.report_group_id,
            report_location_token=args.report_location_token,
        )
        if args.diagnostic_bundle_output:
            if worker._driver is None:
                raise ToastBrowserUnavailable("Toast browser is not running")
            write_persisted_query_diagnostic(
                worker._driver, Path(args.diagnostic_bundle_output)
            )
        Path(args.output).write_text(
            json.dumps(output, ensure_ascii=True), encoding="utf-8"
        )
        print(
            f"[toast-metrics] fetched store={args.store_key} "
            f"dates={len(output['results'])}"
        )
    finally:
        worker.stop()


if __name__ == "__main__":
    main()
