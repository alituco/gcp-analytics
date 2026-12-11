"""Discover Mooyah restaurants in Plum POS Dashboard and fetch their daily sales."""

from __future__ import annotations

import argparse
import json
import re
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

HOSTS = ("pmooyahu1.plumpos.com", "pmooyahu2.plumpos.com")
APP_ROOT = "mooyah01"
POS_DASHBOARD = 17
WEEKLY = "EOSiteCSGroup_weeklyCashReportData"
DASHBOARD = "EOSiteMain_posDashBoard"


class SessionExpired(RuntimeError):
    pass


def decode_object(value):
    # Some legacy endpoints JSON-encode their responseResult separately.
    for _ in range(3):
        if not isinstance(value, str):
            break
        value = json.loads(value)
    if not isinstance(value, dict):
        raise TypeError("Unexpected Plum response structure")
    return value


class MooyahClient:
    def __init__(self, metadata, cookies):
        self.host = metadata.get("host")
        if self.host not in HOSTS or metadata.get("app_root") != APP_ROOT:
            raise ValueError("Expected a Mooyah Plum session")
        selected = metadata.get("selected_object_hash")
        if not isinstance(selected, dict) or not all(
            selected.get(k) for k in ("scPK", "scuPK", "sauPK", "sccPK")
        ):
            raise ValueError("Missing Mooyah login context")
        self.selected = selected
        self.origin = f"https://{self.host}"
        self.base = f"{self.origin}/{APP_ROOT}/rest/auth/ajax/"
        self.http = requests.Session()
        self.http.headers.update(
            {
                "Origin": self.origin,
                "Referer": f"{self.origin}/{APP_ROOT}/",
                "X-Requested-With": "XMLHttpRequest",
                "Accept": "application/json",
            }
        )
        if metadata.get("csrf"):
            self.http.headers["csrf"] = metadata["csrf"]
        if not any(k.upper().startswith("JSESSIONID") for k in cookies):
            raise SessionExpired("Mooyah session cookie missing")
        for name, value in cookies.items():
            self.http.cookies.set(name, str(value), domain=self.host, path=f"/{APP_ROOT}")
        retry = Retry(
            total=2, backoff_factor=0.2, allowed_methods={"POST"}, status_forcelist=(502, 503, 504)
        )
        self.http.mount(self.origin + "/", HTTPAdapter(max_retries=retry))

    def request(self, route, selected, query=None, obj=None):
        body = {
            "queryParamHash": {"langId": "en", "actionID": route.replace(".", "_"), **(query or {})},
            "selectedObjectHash": selected,
            "objectHash": obj or {},
        }
        response = self.http.post(self.base + route, json=body, timeout=(5, 25), allow_redirects=False)
        if response.status_code == 401 or response.is_redirect:
            raise SessionExpired("Mooyah session expired")
        if (
            response.status_code == 403
            and route == "RIBLoginBean.userResp"
            and selected is self.selected
        ):
            raise SessionExpired("Mooyah session expired or access denied")
        response.raise_for_status()
        envelope = decode_object(response.json())
        if envelope.get("doLogOut"):
            raise SessionExpired("Mooyah requested session renewal")
        if (envelope.get("responseMsg") or {}).get("isError"):
            raise ValueError(f"Mooyah rejected {route}")
        return decode_object(envelope.get("responseResult"))["result"]["data"]

    def identity(self, selected):
        info = self.request("RIBLoginBean.userResp", selected, {"includeSites": False})
        extra = info["extraParams"]
        if extra.get("isAuthenticated") is not True:
            raise SessionExpired("Mooyah user is not signed in")
        if extra.get("hubSchemaID") != "prod_plm_mooyah2":
            raise ValueError("Authenticated user belongs to a different Plum tenant")
        return extra

    def dashboard_roster(self, group_id, user_id):
        selected = {
            **self.selected,
            "frnchGrpPk": group_id,
            "frnchUserPk": user_id,
            "ssPK": None,
            "saPK": 0,
            "wIndex": 0,
        }
        selected.pop("scaPK", None)
        selected.pop("mid", None)
        self.request(
            "RIBLoginBean.redirectPage", selected, {"custUserPK": selected["scuPK"], "appPk": 0}
        )
        info = self.identity(selected)
        apps = [
            app
            for app in info["custApps"]
            if app["eoAppMain"]["primaryKey"] == POS_DASHBOARD
            and app.get("isActive") is True
            and app.get("isAccessAllow") is True
            and not app.get("isAppLocked")
        ]
        if len(apps) != 1:
            raise ValueError("No unique authorized Plum POS Dashboard for this franchise")
        customer_app = apps[0]["primaryKey"]
        selected["ssPK"] = info.get("ssPK")
        data = self.request(
            "EOCustUser.storeListForCustApps",
            selected,
            {"headerID": selected["scuPK"]},
            {"custAppPKs": [customer_app]},
        )
        roster = data[str(POS_DASHBOARD)]
        if roster.get("custAppPK") != customer_app or roster.get("eoAppMainPK") != POS_DASHBOARD:
            raise ValueError("Unexpected franchise dashboard roster")
        sites = roster["sitesForCustApp"]
        if not isinstance(sites, list):
            raise TypeError("Unexpected POS dashboard site list")
        return {**selected, "saPK": POS_DASHBOARD, "scaPK": customer_app}, roster


def report_date(value):
    for pattern in ("%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(value)[:10], pattern).date()
        except ValueError:
            continue
    return None


def verified_metrics(row, store, day):
    """Daily sales sources use integer cents; require complete rollups before publishing."""
    for key in ("ssPK", "eoSiteMainPK"):
        if row.get(key) is not None and str(row[key]) != str(store["site_id"]):
            raise ValueError("Sales row identifies another site")
    if row.get("busiDate") is not None and report_date(row["busiDate"]) != day:
        raise ValueError("Sales row identifies another date")
    metrics = {}
    for dest, fields in (
        ("net_sales", ("sales", "netSales")),
        ("gross_sales", ("grossSales",)),
        ("tax", ("taxes", "tax", "revTax", "taxAmount", "totalTax")),
        ("trans_count", ("transCount", "qnt")),
    ):
        field = next((k for k in fields if row.get(k) is not None), None)
        if field is None:
            raise ValueError(f"Missing {dest}")
        try:
            number = Decimal(str(row[field]))
            if not number.is_finite() or number != number.to_integral_value():
                raise ValueError(f"Invalid {dest}")
        except InvalidOperation as exc:
            raise ValueError(f"Invalid {dest}") from exc
        if dest == "trans_count" and number < 0:
            raise ValueError("Invalid transaction count")
        metrics[dest] = str(int(number)) if dest == "trans_count" else f"{number / 100:.2f}"
        if dest == "net_sales":
            metrics["net_sales_source_field"] = field
    return metrics


def revenue_centers(rows):
    if not isinstance(rows, list) or not rows:
        return []
    centers = {}
    for row in rows:
        if not isinstance(row, dict):
            return []
        name = row.get("eoCustRevCenter_textDesc")
        net_cents, checks = row.get("netSales"), row.get("transCount")
        if (not isinstance(name, str) or not name.strip()
                or type(net_cents) is not int or abs(net_cents) > 2**53 - 1
                or type(checks) is not int or not 0 <= checks <= 2**31 - 1):
            return []
        label = name.strip()
        total = centers.setdefault(label, {"name": label, "netCents": 0, "checks": 0})
        total["netCents"] += net_cents
        total["checks"] += checks
    return list(centers.values())


def read_report(client, store, context, action, anchor, wanted):
    is_weekly = action == WEEKLY
    selected = {
        **context,
        "ssPK": store["site_id"],
        "mid": "Menu_ZipPosRpt_WeeklySalesRpt" if is_weekly else "Menu_ZipPosRpt_Dashboard",
    }
    obj = {"busiDate": anchor.strftime("%m/%d/%Y")}
    if not is_weekly:
        obj["isRefresh"] = True
    data = client.request(action, selected, obj=obj)
    rows = data if is_weekly else data["dayDetailArray"]
    if not isinstance(rows, list):
        raise TypeError("Unexpected cash report structure")
    result = {}
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        rollup = row.get("cshMain") if is_weekly else row
        if not isinstance(rollup, dict):
            continue
        day = report_date(row.get("busiDate") or rollup.get("busiDate"))
        if day not in wanted:
            continue
        if day in seen:
            raise ValueError(f"Duplicate cash report date {day}")
        seen.add(day)
        if any(
            row.get(key) is not None and str(row[key]) != str(store["site_id"])
            for key in ("ssPK", "eoSiteMainPK")
        ):
            continue
        try:
            metrics = verified_metrics(rollup, store, day)
        except ValueError:
            continue
        zero_activity = all(
            Decimal(metrics[k]) == 0 for k in ("net_sales", "gross_sales", "tax", "trans_count")
        )
        if is_weekly and zero_activity and row.get("eoCshRevCenterDetailArray"):
            # Some sites have a zero cshMain despite positive revenue center
            # sales. Ask the dashboard for the day before publishing that zero.
            continue
        centers = revenue_centers(row.get("eoCshRevCenterDetailArray")) if is_weekly else []
        result[day] = {
            **({"revenueCenters": centers} if centers else {}),
            **metrics,
            "busiDate": day.isoformat(),
            "store_id": store["store_key"],
            "ssPK": str(store["site_id"]),
            "org": "mooyah",
            "status_code": "no_data" if zero_activity else "200",
            "host_used": client.host,
            "url_used": client.base + action,
            "action_used": action,
        }
    return result


def read_native_hours(client, store, context, day):
    """Return Plum's own store-local bucket indices, including any extended-hours bins."""
    selected = {**context, "ssPK": store["site_id"], "mid": "Menu_ZipPosRpt_Dashboard"}
    raw = client.request(DASHBOARD, selected, obj={"busiDate": day.strftime("%m/%d/%Y"), "isRefresh": True})
    if not isinstance(raw, dict) or not raw.get("hrlDetailArray"):
        return None
    if report_date(raw.get("busiDate")) != day or not isinstance(raw["hrlDetailArray"], list):
        raise ValueError("Unexpected hourly report date or shape")
    rows = []
    seen = set()
    for item in [raw, *raw["hrlDetailArray"]]:
        if not isinstance(item, dict) or any(
            item.get(k) is not None and str(item[k]) != str(store["site_id"])
            for k in ("ssPK", "eoSiteMainPK")
        ) or (item.get("busiDate") is not None and report_date(item["busiDate"]) != day):
            raise ValueError("Unexpected hourly report site or date")
    for item in raw["hrlDetailArray"]:
        hour, net, checks = (item.get(k) for k in ("index", "sales", "transCount"))
        if any(type(v) is not int or abs(v) > 2**53 - 1 for v in (hour, net, checks)) or hour < 0 or checks < 0 or hour in seen:
            raise ValueError("Invalid or duplicate Plum hourly bucket")
        seen.add(hour)
        rows.append({"hour": hour, "netCents": net, "checks": checks})
    return {
        "storeKey": store["store_key"], "businessDate": day.isoformat(),
        "siteId": store["site_id"], "hours": sorted(rows, key=lambda r: r["hour"]),
    }


REPORT_ERRORS = (requests.RequestException, ValueError, KeyError, TypeError)
SESSION_PROBE_ERRORS = (SessionExpired,) + REPORT_ERRORS


def fetch_store(client, store, context, days):
    rows = {}
    errors = {}
    weeks = sorted({day - timedelta(days=day.weekday()) for day in days})
    for monday in weeks:
        try:
            rows.update(read_report(client, store, context, WEEKLY, monday, days - rows.keys()))
        except REPORT_ERRORS:
            # Weekly cash may be unavailable. Request explicit dashboard dates below.
            pass
    # A Monday-anchored report can omit Sunday or return cash without detail.
    # Try the missing dates as weekly report anchors before using the dashboard.
    def needs_weekly_detail(day):
        row = rows.get(day)
        return row is None or (row["status_code"] == "200" and not row.get("revenueCenters"))

    for day in sorted(days - set(weeks)):
        if not needs_weekly_detail(day):
            continue
        try:
            retry = read_report(
                client, store, context, WEEKLY, day,
                {candidate for candidate in days if needs_weekly_detail(candidate)},
            )
        except REPORT_ERRORS:
            continue
        for candidate, row in retry.items():
            original = rows.get(candidate)
            if original is None:
                rows[candidate] = row
            elif row.get("revenueCenters") and all(
                row[key] == original[key]
                for key in ("net_sales", "gross_sales", "tax", "trans_count")
            ):
                original["revenueCenters"] = row["revenueCenters"]

    for day in sorted(days):
        if day in rows:
            continue
        try:
            rows.update(read_report(client, store, context, DASHBOARD, day, days - rows.keys()))
        except REPORT_ERRORS as exc:
            errors[day] = str(exc)
    return rows, {day: errors.get(day, "missing or invalid daily sales") for day in days - rows.keys()}


NON_RESTAURANT = re.compile(r"\b(lab|laboratory|test|dummy|demo|training|sandbox)\b", re.IGNORECASE)


def restaurant_site(row):
    title = str(row.get("title") or row.get("textDescription") or "").strip()
    code = str(row.get("id") or "").strip()
    if (
        str(row.get("isDummySite")).lower() in {"true", "1", "yes"}
        or NON_RESTAURANT.search(title)
        or NON_RESTAURANT.search(code)
    ):
        return None
    title_keys = set(re.findall(r"#\s*0*(\d+)\b", title))
    numeric = re.fullmatch(r"(?:new\s+)?(\d+)", code, re.IGNORECASE)
    if len(title_keys) > 1 or not (title_keys or numeric):
        raise ValueError(f"Cannot determine restaurant number from Plum code {code!r}, title {title!r}")
    key = int(next(iter(title_keys)) if title_keys else numeric[1])
    if key <= 0 or (code.isdecimal() and int(code) != key):
        raise ValueError(f"Conflicting restaurant number in Plum code {code!r}, title {title!r}")
    site_id, franchise_id = int(row["primaryKey"]), int(row["franchisePK"])
    if site_id <= 0 or franchise_id <= 0:
        raise ValueError("Invalid Plum site or franchise identity")
    return {
        "store_key": str(key),
        "site_id": site_id,
        "franchise_id": franchise_id,
        "name": title or f"MOOYAH #{key}",
        "store_code": code,
        "address": str(row.get("addressLine1") or "").split(",")[0].strip().casefold(),
        "city": str(row.get("city") or "").strip().casefold(),
        "state": str(row.get("state") or "").strip().casefold(),
        "zip": str(row.get("zipCode") or "").strip().split("-")[0],
    }


def matching_alias_locations(sites):
    if len(sites) == 1:
        return True
    locations = {(s["city"], s["state"], s["zip"]) for s in sites}
    if len(locations) != 1 or not all(next(iter(locations))):
        return False
    addresses = {s["address"] for s in sites}
    if "" in addresses:
        return False
    if len(addresses) == 1:
        return True
    # Riverton's old dashboard site's address omits the street number and has
    # a different compass prefix. Its two reviewed site IDs both explicitly
    # name restaurant #362 in the same city and ZIP on Partridge Hill Lane.
    return (
        {(s["store_key"], s["site_id"]) for s in sites} == {("362", 522), ("362", 552)}
        and next(iter(locations)) == ("riverton", "ut", "84096")
        and all("partridge hill" in a for a in addresses)
    )


def reconcile_site_days(sites, sales_by_site, days):
    site_ids = [s["site_id"] for s in sites]
    key = sites[0]["store_key"]
    failures, sales = [], []
    if not matching_alias_locations(sites):
        return [], [
            {"storeKey": key, "reason": f"Conflicting restaurant locations for Plum sites {site_ids}"}
        ]
    for day in sorted(days):
        rows = []
        missing = []
        for site_id in site_ids:
            source_rows, source_errors = sales_by_site[site_id]
            row = source_rows.get(day)
            if row is None:
                missing.append(f"site {site_id}: {source_errors.get(day, 'missing daily sales')}")
            else:
                rows.append(row)
        if missing:
            failures.append({"storeKey": key, "reason": f"{day}: " + ", ".join(missing)})
            continue
        active = [r for r in rows if r["status_code"] == "200"]
        candidates = active or rows
        totals = {(r["net_sales"], r["gross_sales"], r["tax"], r["trans_count"]) for r in candidates}
        if len(totals) != 1:
            failures.append(
                {"storeKey": key, "reason": f"{day}: conflicting sales for Plum sites {site_ids}"}
            )
            continue
        # Each alias was read for this day. Keep the active site (or one copy
        # of identical totals). Distinct active totals never get summed.
        sales.append(candidates[0])
    return sales, failures


def read_cross_listed_sites(client, users, listings, sales_by_site, days, conflicted_keys):
    # An owner may also list the site. Read only dates still missing after
    # owner requests, re-entering each listing franchise before reporting.
    for group, sites in listings.items():
        pending = {
            pk: site
            for pk, site in sites.items()
            if site["store_key"] not in conflicted_keys and days - sales_by_site[pk][0].keys()
        }
        if not pending:
            continue
        try:
            context, roster = client.dashboard_roster(group, users[group])
            authorized = {}
            for row in roster["sitesForCustApp"]:
                if isinstance(row, dict) and row.get("primaryKey") in pending:
                    site = restaurant_site(row)
                    if site is not None:
                        authorized[site["site_id"]] = site
        except REPORT_ERRORS as exc:
            authorized = {}
            error = f"Cannot recheck dashboard roster for franchise {group}: {exc}"
        else:
            error = f"Site membership no longer confirmed in franchise {group} dashboard"
        for pk, site in pending.items():
            source_rows, source_errors = sales_by_site[pk]
            remaining = days - source_rows.keys()
            if authorized.get(pk) != site:
                source_errors.update({day: error for day in remaining})
                continue
            rows, missing = fetch_store(client, site, context, remaining)
            source_rows.update(rows)
            source_errors.update(missing)


def scrape(client, stores, end, lookback, hourly_stores=(), hourly_all_stores=False):
    start = end - timedelta(days=lookback - 1)
    days = {start + timedelta(days=n) for n in range(lookback)}
    requested = defaultdict(list)
    for store in stores or []:
        requested[store["franchise_id"]].append(store)
    identity = client.identity(client.selected)
    users = {
        u["eoFranchisePK"]: u["primaryKey"]
        for u in identity["eoFranchiseUserArray"]
        if u.get("isActive")
    }
    group_names = {g["primaryKey"]: g.get("franchiseName") for g in identity.get("eoFranchiseGrpArray", [])}
    if stores is None:
        groups = set(users) | {g["primaryKey"] for g in identity.get("eoFranchiseGrpArray", [])}
    else:
        groups = set(requested)
    sites_by_key = defaultdict(dict)
    site_keys = {}
    conflicted_keys = set()
    cross_listed = defaultdict(dict)
    sales_by_site = {}
    results, failures = [], []
    hourly_keys = {str(key) for key in hourly_stores}
    hourly_by_site = {}
    hourly_errors = []
    for group in sorted(groups):
        try:
            if group not in users:
                raise ValueError("No active franchise user in the signed-in account")
            context, report_roster = client.dashboard_roster(group, users[group])
            roster = report_roster["sitesForCustApp"]
            if int(report_roster.get("noOfSites") or 0) > len(roster):
                failures.append(
                    {
                        "storeKey": f"franchise:{group}",
                        "reason": "Plum reported more dashboard sites than it returned",
                    }
                )
        except REPORT_ERRORS as exc:
            keys = (
                [s["store_key"] for s in requested[group]]
                if stores is not None
                else [f"franchise:{group}"]
            )
            failures.extend(
                {"storeKey": key, "reason": f"Cannot read POS Dashboard roster: {exc}"} for key in keys
            )
            continue
        scoped = {s["site_id"]: s for s in requested[group]}
        found = set()
        for row in roster:
            site_id = row.get("primaryKey") if isinstance(row, dict) else None
            if stores is not None and site_id not in scoped:
                continue
            try:
                site = restaurant_site(row)
            except (KeyError, ValueError, TypeError, AttributeError) as exc:
                failures.append({"storeKey": f"site:{site_id or 'unknown'}", "reason": str(exc)})
                continue
            if site is None:
                continue
            key, site_id = site["store_key"], site["site_id"]
            if stores is not None:
                expected = scoped[site_id]
                if (expected["store_key"], expected["store_code"], group) != (
                    key,
                    site["store_code"],
                    site["franchise_id"],
                ):
                    continue
                found.add(site_id)
            if site_id in site_keys and site_keys[site_id] != key:
                conflicted_keys.update((site_keys[site_id], key))
                failures.append(
                    {
                        "storeKey": f"site:{site_id}",
                        "reason": f"Conflicting Plum store numbers {site_keys[site_id]} and {key}",
                    }
                )
                continue
            site_keys[site_id] = key
            previously_seen = sites_by_key[key].get(site_id)
            if previously_seen and previously_seen["franchise_id"] != site["franchise_id"]:
                conflicted_keys.add(key)
                failures.append(
                    {
                        "storeKey": f"site:{site_id}",
                        "reason": "Conflicting owning franchise IDs on the POS dashboard roster",
                    }
                )
                continue
            sites_by_key[key][site_id] = site
            source_rows, source_errors = sales_by_site.setdefault(site_id, ({}, {}))
            remaining = days - source_rows.keys()
            if site["franchise_id"] != group:
                cross_listed[group][site_id] = site
                continue
            if remaining:
                rows, missing = fetch_store(client, site, context, remaining)
                source_rows.update(rows)
                source_errors.update(missing)
            # A weekly cash report and the POS hourly dashboard are independent reports.
            # Fetch from the site's owning, authenticated franchise context, even when the cash report is absent.
            if (hourly_all_stores or key in hourly_keys) and site_id not in hourly_by_site:
                hours = hourly_by_site[site_id] = []
                for day in sorted(days):
                    try:
                        report = read_native_hours(client, site, context, day)
                        if report is not None:
                            hours.append(report)
                    except REPORT_ERRORS as exc:
                        hourly_errors.append({"storeKey": key, "businessDate": day.isoformat(), "reason": str(exc)})
        for site_id in scoped.keys() - found:
            failures.append(
                {
                    "storeKey": scoped[site_id]["store_key"],
                    "reason": "Store identity absent from franchise POS dashboard",
                }
            )

    read_cross_listed_sites(client, users, cross_listed, sales_by_site, days, conflicted_keys)

    discovered = []
    hourly_reports = []
    for key, by_site in sorted(sites_by_key.items(), key=lambda item: int(item[0])):
        if key in conflicted_keys:
            failures.append({"storeKey": key, "reason": "Ambiguous Plum restaurant number"})
            continue
        sites = [by_site[site_id] for site_id in sorted(by_site)]
        discovered.append(
            {
                "storeKey": key,
                "storeName": sites[0]["name"],
                "siteIds": sorted(by_site),
                "franchiseIds": sorted({s["franchise_id"] for s in sites}),
                "franchisees": [
                    {"id": group, "name": group_names[group]}
                    for group in sorted({s["franchise_id"] for s in sites})
                    if group_names.get(group)
                ],
            }
        )
        if hourly_all_stores or key in hourly_keys:
            # Distinct site histories for a single location cannot be added without alias reconciliation.
            if len(sites) == 1:
                hourly_reports.extend(hourly_by_site.get(sites[0]["site_id"], []))
            else:
                hourly_errors.append({"storeKey": key, "reason": "Multiple Plum hourly source sites"})
        rows, missing = reconcile_site_days(sites, sales_by_site, days)
        results.extend(rows)
        failures.extend(missing)
    expected = (
        [s["storeKey"] for s in discovered] if stores is None else [s["store_key"] for s in stores]
    )
    if stores is None and not expected:
        failures.append({"storeKey": "roster", "reason": "No authorized Mooyah restaurants discovered"})
    return {
        "busiDate": end.strftime("%m/%d/%Y"),
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "reportType": "mooyah_daily_sales",
        "windowStart": start.isoformat(),
        "windowEnd": end.isoformat(),
        "expectedStoreKeys": expected,
        "discoveredStores": discovered,
        "stores": results,
        "failedStores": failures,
        **({"hourlyReports": hourly_reports, "hourlyErrors": hourly_errors} if hourly_all_stores or hourly_keys else {}),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("cookies", "headers", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--end", type=date.fromisoformat, required=True)
    parser.add_argument("--lookback", type=int, choices=range(1, 36), required=True)
    parser.add_argument("--mapping", type=Path)
    parser.add_argument("--hourly-all-stores", action="store_true")
    parser.add_argument("--hourly-stores", nargs="+", type=int, default=[])
    scope = parser.add_mutually_exclusive_group(required=True)
    scope.add_argument("--stores", nargs="+", type=int)
    scope.add_argument("--all-stores", action="store_true")
    args = parser.parse_args()
    stores = None
    if args.stores:
        if not args.mapping:
            parser.error("--mapping is required with --stores")
        requested = set(args.stores)
        stores = [s for s in json.loads(args.mapping.read_text()) if int(s["store_key"]) in requested]
        if {int(s["store_key"]) for s in stores} != requested:
            raise ValueError("Unknown Mooyah store requested")
    try:
        client = MooyahClient(json.loads(args.headers.read_text()), json.loads(args.cookies.read_text()))
        try:
            payload = scrape(client, stores, args.end, args.lookback, args.hourly_stores, args.hourly_all_stores)
        finally:
            client.http.close()
    except SessionExpired:
        payload = {"sessionExpired": True}
    args.output.write_text(json.dumps(payload))


if __name__ == "__main__":
    main()
