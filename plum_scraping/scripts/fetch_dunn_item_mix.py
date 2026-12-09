"""Read the daily chain-wide Dunn Brothers product mix from the Plum BI module."""

from __future__ import annotations

import argparse
import json
import math
import re
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

BI_HOST = "dunnbrothersbi.altametrics.com"
BI_ORIGIN = f"https://{BI_HOST}"
DUNN_PLUM_HOSTS = {"dbcu1.plumpos.com", "dbcu2.plumpos.com"}
XFORMITY_DATE_EPOCH = date(1984, 1, 20)


def parse_daily_rows(content: bytes, business_date: date, store=None) -> list[dict]:
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise ValueError("xFormity did not return a PMix XML report") from exc
    ident, stype, label = (574, 91, "Dunn Brothers Coffee") if store is None else (
        store[1], 9, store[0]
    )
    totals = root.findall(".//Total")
    if len(totals) != 1 or any(totals[0].get(k) != str(v) for k, v in
            (("ident", ident), ("stype", stype), ("hierarchy", 4), ("rootTxt", label))):
        raise ValueError("The xFormity report location differs from the requested location")
    total = totals[0]
    date_label = " ".join(total.get("date", "").split())
    if date_label != f"{business_date:%b} {business_date.day} {business_date.year}":
        raise ValueError("The xFormity report date differs from the requested business date")
    categories = total.findall("./Category[@ds='All Products']")
    if len(categories) != 1:
        raise ValueError("xFormity did not return one All Products category")
    rows = []
    seen_codes = set()
    for product in categories[0].iter("Product"):
        code = product.get("ProductReferenceCd", "").strip()
        name = product.get("Product", "").strip()
        if not re.fullmatch(r"[0-9]{1,60}", code) or not name or code in seen_codes:
            raise ValueError("xFormity returned a missing or duplicate product identity")
        quantity, net = (product.get(k, "").strip() for k in ("SalesQty", "SalesAmt"))
        if not all(re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", v) for v in (quantity, net)):
            raise ValueError(f"xFormity returned an invalid sales value for {code}")
        seen_codes.add(code)
        rows.append({"code": code, "name": name, "quantity": quantity, "netSales": net})
    return rows


def parse_report(content: bytes, business_date: date) -> dict:
    rows = parse_daily_rows(content, business_date)
    for r in rows:
        for field in ("quantity", "netSales"):
            r[field] = float(r[field])
            if not math.isfinite(r[field]):
                raise ValueError("Invalid numeric value in chain PMix")
    return {"brandKey": "dunn_brothers", "startDate": business_date.isoformat(),
            "endDate": business_date.isoformat(), "rows": rows}


class BiHandoffTimeout(RuntimeError):
    """The Plum dashboard did not open the BI reporting tab."""


class BiSignInPending(RuntimeError):
    """The BI tab is open, but its handoff from Plum is still in progress."""


def request_report_xml(session, business_date: date, ident=574, stype=91) -> bytes:
    day = (business_date - XFORMITY_DATE_EPOCH).days
    response = session.post(
        f"{BI_ORIGIN}/interface.aspx",
        params={"id": "ProductMixDataOnly", "dir": 2, "isd": 1, "d0": day,
                "d1": day, "stype": stype, "ident": ident, "hier": 4, "vw": 1},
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
    return response.content


def request_report(session, business_date: date) -> dict:
    return parse_report(request_report_xml(session, business_date), business_date)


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
    raise BiHandoffTimeout("Timed out opening BI-Reporting from Dunn Brothers in Plum")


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


def store_hierarchy(driver):
    # This is the signed-in BI location picker. A POS store number and its BI
    # node identifier are different values; use the picker association.
    from selenium.webdriver.support.ui import WebDriverWait

    def read_picker():
        return driver.execute_script("""
          const items = [...document.querySelectorAll('#pfhULc li')];
          const root = items.find(el => el.dataset.st === '91' && el.dataset.ident === '574');
          return {
            root: root?.textContent.trim() || '',
            leaves: items.filter(el => el.dataset.st === '9').map(el =>
              [el.textContent.trim(), el.dataset.ident])
          };
        """)

    def complete_picker(_driver):
        picker = read_picker()
        count = re.fullmatch(r"Dunn Brothers Coffee \(([0-9]+)\)", picker["root"])
        if not count or int(count.group(1)) == 0 or int(count.group(1)) != len(picker["leaves"]):
            return False
        stores = []
        for number, ident in picker["leaves"]:
            if not all(re.fullmatch(r"[0-9]+", v or "") and int(v) > 0 for v in (number, ident)):
                raise ValueError("Invalid store in the Dunn BI location picker")
            stores.append((number, int(ident)))
        if (len({int(k) for k, _ in stores}) != len(stores)
                or len({i for _, i in stores}) != len(stores)):
            raise ValueError("Duplicate store in the Dunn BI location picker")
        return stores

    return WebDriverWait(driver, 20).until(complete_picker)


def read_store_days(driver, session, today: date):
    stores = store_hierarchy(driver)
    snapshots, failures = [], []
    for day in (today - timedelta(days=1), today):
        for label, ident in stores:
            scope = {"storeId": int(label), "businessDate": day.isoformat()}
            fetched_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
            try:
                raw = request_report_xml(session, day, ident, 9)
                rows = parse_daily_rows(raw, day, (label, ident))
            except BiSignInPending:
                raise
            except Exception as exc:
                failures.append({**scope, "error": type(exc).__name__})
                continue
            snapshots.append({**scope, "fetchedAt": fetched_at, "items": rows})
    return {"brandKey": "dunn_brothers", "storeIds": [int(label) for label, _ in stores],
            "throughDate": today.isoformat(), "snapshots": snapshots, "failures": failures}


def _fetch_once(business_date: date, run_directory: Path, store_days: bool) -> dict:
    import requests
    import plumpos_get_session_chrome as auth

    with tempfile.TemporaryDirectory(prefix="dunn-bi-chrome-", dir=run_directory) as profile:
        driver = auth.start_driver(headful=False, window_width=1500, window_height=1000,
                                   user_data_dir=profile)
        try:
            driver.set_page_load_timeout(45)
            open_dunn_bi(driver)
            with requests.Session() as session:
                auth_day = business_date - timedelta(days=1) if store_days else business_date
                report = read_signed_in_report(driver, session, auth_day)
                return read_store_days(driver, session, business_date) if store_days else report
        finally:
            driver.quit()


def fetch_report(business_date: date, run_directory: Path, store_days: bool = False) -> dict:
    try:
        return _fetch_once(business_date, run_directory, store_days)
    except (BiHandoffTimeout, BiSignInPending):
        if not store_days:
            raise
        print("[dunn-bi-refresh] Retrying BI handoff in a fresh browser", flush=True)
        return _fetch_once(business_date, run_directory, store_days)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", required=True, type=date.fromisoformat)
    parser.add_argument("--store-days", action="store_true", help="Fetch all BI stores for this date and the preceding date")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    args.output.write_text(json.dumps(fetch_report(args.date, args.output.parent, args.store_days)), encoding="utf-8")
