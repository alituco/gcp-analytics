"""Fetch daily sales for the reviewed Mooyah stores visible to the signed-in user."""

from __future__ import annotations

import argparse
import json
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
        return {**selected, "saPK": POS_DASHBOARD, "scaPK": customer_app}, roster["sitesForCustApp"]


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
        result[day] = {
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
    for day in sorted(days):
        if day in rows:
            continue
        try:
            rows.update(read_report(client, store, context, DASHBOARD, day, days - rows.keys()))
        except REPORT_ERRORS as exc:
            errors[day] = str(exc)
    failures = [
        {
            "storeKey": store["store_key"],
            "reason": f"{day}: {errors.get(day, 'missing or invalid daily sales')}",
        }
        for day in sorted(days - rows.keys())
    ]
    return list(rows.values()), failures


def scrape(client, stores, end, lookback):
    start = end - timedelta(days=lookback - 1)
    days = {start + timedelta(days=n) for n in range(lookback)}
    groups = defaultdict(list)
    for store in stores:
        groups[store["franchise_id"]].append(store)
    identity = client.identity(client.selected)
    users = {
        u["eoFranchisePK"]: u["primaryKey"]
        for u in identity["eoFranchiseUserArray"]
        if u.get("isActive")
    }
    results, failures = [], []
    for group, members in groups.items():
        try:
            if group not in users:
                raise ValueError("Franchise unavailable to this login")
            context, roster = client.dashboard_roster(group, users[group])
        except REPORT_ERRORS as exc:
            failures.extend({"storeKey": s["store_key"], "reason": str(exc)} for s in members)
            continue
        for store in members:
            allowed = [
                r
                for r in roster
                if r.get("primaryKey") == store["site_id"]
                and str(r.get("id")) == store["store_code"]
                and r.get("franchisePK") == group
                and not r.get("isDummySite")
            ]
            if len(allowed) != 1:
                failures.append(
                    {
                        "storeKey": store["store_key"],
                        "reason": "Store identity absent from franchise POS dashboard",
                    }
                )
                continue
            rows, missing = fetch_store(client, store, context, days)
            results.extend(rows)
            failures.extend(missing)
    return {
        "busiDate": end.strftime("%m/%d/%Y"),
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "reportType": "mooyah_daily_sales",
        "windowStart": start.isoformat(),
        "windowEnd": end.isoformat(),
        "expectedStoreKeys": [s["store_key"] for s in stores],
        "stores": results,
        "failedStores": failures,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("mapping", "cookies", "headers", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--end", type=date.fromisoformat, required=True)
    parser.add_argument("--lookback", type=int, choices=range(1, 36), required=True)
    parser.add_argument("--stores", nargs="+", type=int, required=True)
    args = parser.parse_args()
    stores = json.loads(args.mapping.read_text())
    requested = set(args.stores)
    stores = [s for s in stores if int(s["store_key"]) in requested]
    if {int(s["store_key"]) for s in stores} != requested:
        raise ValueError("Unknown Mooyah store requested")
    try:
        client = MooyahClient(json.loads(args.headers.read_text()), json.loads(args.cookies.read_text()))
        try:
            payload = scrape(client, stores, args.end, args.lookback)
        finally:
            client.http.close()
    except SessionExpired:
        payload = {"sessionExpired": True}
    args.output.write_text(json.dumps(payload))


if __name__ == "__main__":
    main()
