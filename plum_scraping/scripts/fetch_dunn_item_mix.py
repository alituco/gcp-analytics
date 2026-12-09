"""Read the daily chain-wide Dunn Brothers product mix from the Plum BI module."""

from __future__ import annotations

import argparse
import json
import math
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

BI_HOST = "dunnbrothersbi.altametrics.com"
BI_ORIGIN = f"https://{BI_HOST}"
DUNN_PLUM_HOSTS = {"dbcu1.plumpos.com", "dbcu2.plumpos.com"}
XFORMITY_DATE_EPOCH = date(1984, 1, 20)


def parse_report(content: bytes, business_date: date) -> dict:
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise ValueError("xFormity did not return a PMix XML report") from exc
    total = root.find(".//Total")
    if (total is None or total.get("rootTxt") != "Dunn Brothers Coffee"
            or total.get("ident") != "574" or total.get("hierarchy") != "4"
            or total.get("stype") != "91"):
        raise ValueError("xFormity did not return the Dunn Brothers chain report")
    date_label = " ".join(total.get("date", "").split())
    if date_label != f"{business_date:%b} {business_date.day} {business_date.year}":
        raise ValueError("The xFormity report date differs from the requested business date")

    category = total.find("./Category[@ds='All Products']")
    if category is None:
        raise ValueError("xFormity did not return the All Products category")
    rows = []
    seen_codes = set()
    for product in category.iter("Product"):
        code = product.get("ProductReferenceCd", "").strip()
        name = product.get("Product", "").strip()
        if not code or not name or code in seen_codes:
            raise ValueError("xFormity returned a missing or duplicate product identity")
        quantity = float(product.get("SalesQty", ""))
        net_sales = float(product.get("SalesAmt", ""))
        if not math.isfinite(quantity) or not math.isfinite(net_sales):
            raise ValueError(f"xFormity returned a non-finite sales value for {code}")
        seen_codes.add(code)
        rows.append({"code": code, "name": name, "quantity": quantity, "netSales": net_sales})

    return {"brandKey": "dunn_brothers", "startDate": business_date.isoformat(),
            "endDate": business_date.isoformat(), "rows": rows}


class BiSignInPending(RuntimeError):
    """The BI tab is open, but its handoff from Plum is still in progress."""


def request_report(session, business_date: date) -> dict:
    day = (business_date - XFORMITY_DATE_EPOCH).days
    response = session.post(
        f"{BI_ORIGIN}/interface.aspx",
        params={"id": "ProductMixDataOnly", "dir": 2, "isd": 1, "d0": day,
                "d1": day, "stype": 91, "ident": 574, "hier": 4, "vw": 1},
        data="<Data/>",
        headers={"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                 "X-Requested-With": "XMLHttpRequest", "Referer": f"{BI_ORIGIN}/",
                 "Origin": BI_ORIGIN},
        timeout=30,
        allow_redirects=False,
    )
    if (response.status_code in (301, 302, 303, 307, 308, 401, 403)
            or response.content.lstrip().lower().startswith((b"<!doctype html", b"<html"))):
        raise BiSignInPending("The xFormity report session is not signed in")
    if response.status_code != 200:
        raise RuntimeError(f"xFormity PMix returned HTTP {response.status_code}")
    return parse_report(response.content, business_date)


def open_dunn_bi(driver):
    import plumpos_get_session_chrome as auth
    from selenium.common.exceptions import StaleElementReferenceException
    from selenium.webdriver.common.by import By

    driver.get(auth.SSO_URL)
    if not auth.maybe_submit_sso_login(driver, timeout=12, org="dunn"):
        raise RuntimeError("Could not submit the shared Plum sign-in")
    selected_org = selected_corporate = opened_module = False
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        auth.switch_to_latest_window(driver)
        location = urlsplit(driver.current_url)
        if location.scheme == "https" and location.hostname == BI_HOST:
            return
        failure = auth.detect_sso_auth_failure(driver)
        if failure:
            raise RuntimeError(failure)
        if not selected_org and auth.is_on_org_chooser_page(driver):
            selected_org = auth.maybe_click_dunn_franchise_group(driver, timeout=14, corporate_only=True)
        elif location.scheme == "https" and location.hostname in DUNN_PLUM_HOSTS:
            try:
                if not selected_corporate:
                    for card in driver.find_elements(By.CSS_SELECTOR, '[ng-click*="changeFranchise"]'):
                        if card.is_displayed() and "Corporate" in card.text.splitlines():
                            card.click()
                            selected_corporate = True
                            break
                if not opened_module:
                    auth.maybe_dismiss_interstitial_popup(driver, timeout=.25)
                    # The similarly named "BI Reporting" tile is promotional.
                    for tile in driver.find_elements(By.XPATH, "//*[not(*) and normalize-space()='BI-Reporting']"):
                        if tile.is_displayed():
                            tile.click()
                            opened_module = True
                            break
            except StaleElementReferenceException:
                pass  # Angular re-rendered the chooser during the transition.
        time.sleep(.5)
    raise RuntimeError("Timed out opening BI-Reporting from Dunn Brothers in Plum")


def read_signed_in_report(driver, session, business_date: date) -> dict:
    # The new BI tab can appear before its redirect has issued the session cookie.
    for attempt in range(5):
        location = urlsplit(driver.current_url)
        if location.scheme == "https" and location.hostname == BI_HOST:
            session.cookies.clear()
            for cookie in driver.get_cookies():
                domain = cookie["domain"].lstrip(".")
                if domain == BI_HOST or BI_HOST.endswith(f".{domain}"):
                    session.cookies.set(cookie["name"], cookie["value"], domain=BI_HOST,
                                        path=cookie.get("path", "/"), secure=True)
            try:
                return request_report(session, business_date)
            except BiSignInPending:
                if attempt == 4:
                    raise
        time.sleep(1)
    raise BiSignInPending("The xFormity report session is not signed in")


def fetch_report(business_date: date, run_directory: Path) -> dict:
    import requests
    import plumpos_get_session_chrome as auth

    with tempfile.TemporaryDirectory(prefix="dunn-bi-chrome-", dir=run_directory) as profile:
        driver = auth.start_driver(headful=False, window_width=1500, window_height=1000,
                                   user_data_dir=profile)
        try:
            driver.set_page_load_timeout(45)
            open_dunn_bi(driver)
            with requests.Session() as session:
                return read_signed_in_report(driver, session, business_date)
        finally:
            driver.quit()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", required=True, type=date.fromisoformat)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    args.output.write_text(json.dumps(fetch_report(args.date, args.output.parent)), encoding="utf-8")
