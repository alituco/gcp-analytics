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
# Both Plum dashboards have the same native bucket format. The HTTP adapter
# supplies Rusty's authenticated context; no MOOYAH client or mapping is used.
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


def reconcile_native_hours(data):
    """Plum sometimes pads a day with every hour since 1970, indexed below 0.

    Only remove a contiguous prefix with no sales or checks. Require the
    remaining complete day to tie to Plum's own totals before normal validation.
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
                or sum(h["transCount"] for h in normalized) != data["transCount"]):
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
    if net != data["sales"] or checks != data["transCount"]:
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
    """Read explicit store-days only. The caller owns authentication and retries."""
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
                        report = read_native_hours(
                            client, {"store_key": key, "site_id": site}, client.context,
                            date.fromisoformat(pair["businessDate"]),
                        )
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
                        if status == 401:
                            # A single location can lose access while the rest
                            # of the roster still works. Skip its other dates.
                            denied.add(site)
                            if not fresh_session and (single_site or (not authenticated and len(denied) >= 2)):
                                stop.set()
                                raise SessionExpired("Rusty Plum session expired") from None
                    except (TypeError, ValueError, KeyError):
                        reason = "invalid_report"
                results.append({**pair, "reason": reason})
        # The helper validates a new session against Plum before returning.
        # Repeated 401s on that session are retryable site errors; otherwise a
        # closed historical store could strand every subsequent batch.
        if denied and not authenticated and not fresh_session:
            raise SessionExpired("Rusty Plum session expired")
        return results

    # Keep separate connections and avoid concurrent store changes on one
    # login. Parallelize only same-site history, never different restaurants.
    single_site = len({p["storeKey"] for p in pairs}) == 1
    workers = min(3, len(pairs)) if single_site else 1
    if workers == 1:
        results = worker(pairs)
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            chunks = pool.map(worker, [pairs[i::workers] for i in range(workers)])
            results = [result for chunk in chunks for result in chunk]
    return {
        "reportType": "rusty_hourly_sales",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "hourlyReports": [r for r in results if "hours" in r],
        "hourlyErrors": [r for r in results if "reason" in r],
    }
