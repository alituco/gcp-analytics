"""Read native Plum dashboard hours without fetching or publishing daily rollups."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
import math
import re
from threading import Event
import time

import requests

from fetch_daily_sales import (
    REPORT_VARIANTS, build_cookie_header, build_cookie_subset, build_payload, build_request_headers,
)
# Plum dashboards share the same native bucket format. The HTTP adapters
# use independent authenticated contexts and site mappings.
from fetch_mooyah_daily_sales import SessionExpired, decode_object, read_native_hours, report_date

DASHBOARD, DASHBOARD_PATH = REPORT_VARIANTS["dashboard"]
MAX_BATCH = 30


def parse_requests(body: dict) -> list[dict]:
    pairs = body.get("requests")
    if set(body) != {"requests"} or not isinstance(pairs, list) or not 1 <= len(pairs) <= MAX_BATCH:
        raise ValueError("Expected 1 to 30 hourly requests")
    seen = set()
    for pair in pairs:
        if not isinstance(pair, dict) or set(pair) != {"storeKey", "businessDate"}:
            raise ValueError("Each request needs a storeKey and businessDate")
        key, day = pair["storeKey"], pair["businessDate"]
        if not isinstance(key, str) or not re.fullmatch(r"[1-9][0-9]{0,8}", key):
            raise ValueError("Expected a normalized restaurant number")
        if not isinstance(day, str) or date.fromisoformat(day).isoformat() != day:
            raise ValueError("Expected a YYYY-MM-DD business date")
        if (key, day) in seen:
            raise ValueError("Duplicate hourly request")
        seen.add((key, day))
    return pairs


def reconcile_native_hours(data, *, match_checks=True):
    """Plum sometimes pads a day with every hour since 1970, indexed below 0.

    Only remove a contiguous prefix with no sales or checks. Require the
    remaining complete day to tie to Plum's own totals before normal validation.
    Dunn may omit checks from its bins, so only require the sales tie there.
    """
    hours = data["hrlDetailArray"]
    if not hours or not isinstance(hours[0], dict):
        return data
    first = hours[0].get("index")
    if type(first) is not int:
        return data
    # Some historical reports contain binary floating-point noise in their
    # cents, e.g. 237732.00000000003. Only accept an adjacent representable
    # float and only when every cent and check ties to the integer day header.
    if first >= 0:
        if not any(isinstance(h, dict) and type(h.get("sales")) is float for h in hours):
            return data
        normalized = []
        for h in hours:
            value = h.get("sales") if isinstance(h, dict) else None
            if type(value) is float and math.isfinite(value) and abs(value) < 2**40:
                cents = round(value)
                if abs(cents-value) <= math.ulp(value):
                    h = {**h, "sales": cents}
            if not isinstance(h, dict) or type(h.get("sales")) is not int or type(h.get("transCount")) is not int:
                raise ValueError("Invalid Plum fractional cents")
            normalized.append(h)
        if (type(data.get("sales")) is not int or type(data.get("transCount")) is not int
                or sum(h["sales"] for h in normalized) != data["sales"]
                or (match_checks and sum(h["transCount"] for h in normalized) != data["transCount"])):
            raise ValueError("Plum fractional cents do not reconcile")
        return {**data, "hrlDetailArray": normalized}
    if (len(hours) + first < 24
            or type(data.get("sales")) is not int or type(data.get("transCount")) is not int):
        raise ValueError("Incomplete Plum hourly report")
    net = checks = 0
    for index, hour in enumerate(hours, start=first):
        if (not isinstance(hour, dict) or type(hour.get("index")) is not int or hour["index"] != index
                or type(hour.get("sales")) is not int or type(hour.get("transCount")) is not int):
            raise ValueError("Invalid padded Plum report")
        if index < 0 and (hour["sales"] or hour["transCount"]):
            raise ValueError("Unexpected activity before business day")
        net += hour["sales"]
        checks += hour["transCount"]
    if net != data["sales"] or (match_checks and checks != data["transCount"]):
        raise ValueError("Padded Plum report does not reconcile")
    return {**data, "hrlDetailArray": hours[-first:]}


class RustyHourlyClient:
    """A single persistent connection, scoped to a validated Rusty session."""

    def __init__(self, http, metadata, cookies, *, full_cookie_jar, send_csrf_headers):
        host = metadata.get("host")
        context = metadata.get("selected_object_hash")
        if (
            host not in ("gcpu1.plumpos.com", "gcpu2.plumpos.com")
            or metadata.get("app_root") != "hwot007"
            or not isinstance(context, dict) or not context.get("scuPK")
            or not any(k.upper().startswith("JSESSIONID") and v for k, v in cookies.items())
        ):
            raise SessionExpired("Rusty Plum session unavailable")
        self.context = context
        self.url = f"https://{host}{DASHBOARD_PATH}"
        self.http = http
        csrf = metadata.get("csrf") or ""
        jar = dict(cookies) if full_cookie_jar else build_cookie_subset(cookies)
        if csrf and full_cookie_jar:
            jar.setdefault("csrf", csrf)
        http.headers.update(build_request_headers(host, csrf, send_csrf_headers, build_cookie_header(jar)))

    def request(self, route, selected, *, obj):
        if route != DASHBOARD:
            raise ValueError("Expected the POS Dashboard")
        payload = build_payload(
            busi_date=obj["busiDate"], store_id=selected["ssPK"], meta=self.context,
            action_id=DASHBOARD, is_refresh=True, w_index=None, mid=selected["mid"],
            is_sso_multiple_org_exists=None, validated_context=self.context,
        )
        response = self.http.post(self.url, json=payload, timeout=(5, 20), allow_redirects=False)
        if response.is_redirect:
            raise SessionExpired("Rusty Plum session expired")
        response.raise_for_status()
        envelope = decode_object(response.json())
        if envelope.get("doLogOut"):
            raise SessionExpired("Rusty Plum session expired")
        message = envelope.get("responseMsg") or {}
        if not isinstance(message, dict) or message.get("isError"):
            raise ValueError("Plum rejected hourly report")
        result = decode_object(envelope["responseResult"])["result"]
        # Rusty also returns a successful but empty result on holidays and
        # inactive sites. It carries no dated hours, so never publish a zero.
        if message.get("isError") is False and (
            result in (None, {}) or
            (isinstance(result, dict) and "data" in result and result["data"] in (None, {}, []))
        ):
            return {}
        data = result["data"]
        if (not isinstance(data, dict) or not isinstance(data.get("hrlDetailArray"), list)
                or report_date(data.get("busiDate")) != report_date(obj["busiDate"])
                or any(data.get(k) is not None and str(data[k]) != str(selected["ssPK"])
                       for k in ("ssPK", "eoSiteMainPK"))):
            raise ValueError("Unexpected hourly dashboard response")
        return reconcile_native_hours(data)


def fetch_batch(pairs, mapping, make_client, *, timeout_sec=90, fresh_session=False):
    def read_site(client, site, pair):
        return read_native_hours(
            client, {"store_key": pair["storeKey"], "site_id": site}, client.context,
            date.fromisoformat(pair["businessDate"]),
        )

    return _collect(pairs, mapping, make_client, read_site, "rusty_hourly_sales", timeout_sec, fresh_session)


def _collect(pairs, mapping, make_client, read_site, report_type, timeout_sec, fresh_session):
    """Read explicit store-days only. The host owns authentication and retries."""
    stop = Event()
    deadline = time.monotonic() + timeout_sec

    def worker(chunk):
        results = []
        denied = set()
        authenticated = False
        with requests.Session() as http:
            client = make_client(http)
            for pair in chunk:
                key = pair["storeKey"]
                site = mapping.get(int(key))
                reason = "request_failed"
                if not site:
                    reason = "unmapped"
                elif site not in denied and not stop.is_set() and time.monotonic() < deadline:
                    try:
                        report = read_site(client, site, pair)
                        authenticated = True
                        if report is not None:
                            results.append(report)
                            continue
                        reason = "no_data"
                    except SessionExpired:
                        stop.set()
                        raise
                    except requests.RequestException as exc:
                        status = exc.response.status_code if exc.response is not None else None
                        if status == 429:
                            stop.set()
                        if status == 401 or (status == 403 and report_type == "dunn_hourly_sales"):
                            # A single location can lose access while the rest
                            # of the roster still works. Skip its other dates.
                            denied.add(site)
                            if not fresh_session and (single_site or (not authenticated and len(denied) >= 2)):
                                stop.set()
                                raise SessionExpired("Plum session expired") from None
                    except (TypeError, ValueError, KeyError):
                        reason = "invalid_report"
                results.append({**pair, "reason": reason})
        # The helper validates a new session against Plum before returning.
        # Repeated denials on that session are retryable site errors; otherwise a
        # closed historical store could strand every subsequent batch.
        if denied and not authenticated and not fresh_session:
            raise SessionExpired("Plum session expired")
        return results

    # Keep separate connections and avoid concurrent store changes on one
    # login. Parallelize only same-site history, never different restaurants.
    single_site = len({p["storeKey"] for p in pairs}) == 1
    # A migrated Dunn location can require probing two site identities per day.
    # Serialize those lookups even when the logical restaurant key is constant.
    has_variants = any(isinstance(site, tuple) and len(site) > 1 for site in mapping.values())
    workers = min(3, len(pairs)) if single_site and not has_variants else 1
    if workers == 1:
        results = worker(pairs)
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            chunks = pool.map(worker, [pairs[i::workers] for i in range(workers)])
            results = [result for chunk in chunks for result in chunk]
    return {
        "reportType": report_type,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "hourlyReports": [r for r in results if "hours" in r],
        "hourlyErrors": [r for r in results if "reason" in r],
    }


class DunnHourlyClient:
    """Use Dunn's daily dashboard context, with the hourly transport limits."""

    def __init__(self, http, dashboard):
        if (dashboard.host not in {"dbcu1.plumpos.com", "dbcu2.plumpos.com"}
                or dashboard.app_root not in {"dbc", "dbc1"}
                or not dashboard.cookies):
            raise SessionExpired("Dunn Plum session unavailable")
        self.dashboard = dashboard
        self.http = http
        self.http.headers.update(dashboard.request_headers())

    def request(self, route, selected, *, obj):
        from backfill_dunn_daily_sales import DASHBOARD_ACTION_ID

        if route != DASHBOARD_ACTION_ID:
            raise ValueError("Expected the POS Dashboard")
        day, site = report_date(obj["busiDate"]), selected["ssPK"]
        response = self.http.post(
            self.dashboard.url(route),
            json=self.dashboard.payload(site, day, route),
            timeout=(5, 20), allow_redirects=False,
        )
        if response.is_redirect:
            raise SessionExpired("Dunn Plum session expired")
        response.raise_for_status()
        envelope = decode_object(response.json())
        if envelope.get("doLogOut"):
            raise SessionExpired("Dunn Plum session expired")
        message = envelope.get("responseMsg") or {}
        if not isinstance(message, dict) or message.get("isError"):
            raise ValueError("Plum rejected hourly report")
        result = decode_object(envelope["responseResult"])["result"]
        if message.get("isError") is False and result in (None, {}):
            return {}
        data = result["data"]
        if data in (None, {}, []):
            return {}
        if (not isinstance(data, dict) or report_date(data.get("busiDate")) != day
                or any(data.get(k) is not None and str(data[k]) != str(site)
                       for k in ("ssPK", "eoSiteMainPK"))
                or not isinstance(data.get("hrlDetailArray"), list)):
            raise ValueError("Unexpected Dunn dashboard response")
        if not data["hrlDetailArray"] and (data.get("sales") or data.get("transCount")):
            raise ValueError("Missing active Dunn report hours")
        self.header = data
        return reconcile_native_hours(data, match_checks=False)


def _dunn_site_day(client, variants, pair):
    from backfill_dunn_daily_sales import Candidate, reconcile_candidates, source_metrics

    day = date.fromisoformat(pair["businessDate"])
    reports = {}
    candidates = []
    for variant in variants:
        report = read_native_hours(
            client, {"store_key": variant.logical_store_key, "site_id": variant.sspk}, {}, day,
        )
        if report is None:
            continue
        hours = report["hours"]
        if (len(hours) < 24 or any(h["hour"] != i for i, h in enumerate(hours))
                or type(client.header.get("sales")) is not int
                or sum(h["netCents"] for h in hours) != client.header["sales"]):
            raise ValueError("Incomplete Dunn hourly report")
        reports[variant.sspk] = report
        net, gross, tax, checks = source_metrics(client.header)
        candidates.append(Candidate(
            logical_store_key=variant.logical_store_key, sspk=variant.sspk,
            inventory_store_id=variant.inventory_store_id, store_name=variant.store_name,
            is_old=variant.is_old, business_date=day, window_end=day, report_mode="dashboard",
            net_sales=net, gross_sales=gross, tax=tax, trans_count=checks,
        ))
    if not candidates:
        return None
    # Reuse the daily migration-overlap rule. Equal totals can hide distinct
    # hour patterns, so don't break a remaining ambiguity by the larger ID.
    resolved, conflicts, windows = reconcile_candidates(candidates)
    if len(resolved) != 1 or windows or any(c["unresolved"] for c in conflicts):
        raise ValueError("Conflicting Dunn hourly sites")
    chosen = resolved[0]
    for other in candidates:
        if (other.sspk != chosen.sspk and other.has_activity == chosen.has_activity
                and other.is_old == chosen.is_old
                and reports[other.sspk]["hours"] != reports[chosen.sspk]["hours"]):
            raise ValueError("Conflicting Dunn hourly buckets")
    return reports[chosen.sspk]


def fetch_dunn_batch(pairs, inventory, cookies_file, headers_file, *, timeout_sec=90, fresh_session=False):
    """Resolve each store/date independently, including Dunn's historical site variants."""
    from backfill_dunn_daily_sales import DunnDashboardClient, load_site_variants

    keys = {p["storeKey"] for p in pairs}
    mapping = load_site_variants(inventory, keys)
    owners = {}
    for key, sites in mapping.items():
        for site in sites:
            if site.sspk <= 0 or owners.setdefault(site.sspk, key) != key:
                raise ValueError("Ambiguous Dunn site mapping")
    try:
        dashboard = DunnDashboardClient(cookies_file, headers_file, retries=0)
    except (ValueError, RuntimeError, OSError):
        raise SessionExpired("Dunn Plum session unavailable") from None

    def make_client(http):
        return DunnHourlyClient(http, dashboard)

    return _collect(
        pairs, {int(k): tuple(v) for k, v in mapping.items()}, make_client, _dunn_site_day,
        "dunn_hourly_sales", timeout_sec, fresh_session,
    )
