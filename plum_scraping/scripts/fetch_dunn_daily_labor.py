#!/usr/bin/env python3
"""Fetch Dunn Brothers daily and hourly labor from the Plum dashboard.

One dashboard response contains a seven-day daily summary and the requested
business date's hourly buckets. Full responses are retained as gzip JSON while
the normalized output is consumed by the backend ingestion executor.
"""

from __future__ import annotations

import argparse
import csv
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

from backfill_dunn_daily_sales import (
    DASHBOARD_ACTION_ID,
    STORE_NUMBER_RE,
    DunnDashboardClient,
    SiteVariant,
    as_bool,
    extract_candidates,
    has_valid_dashboard_data,
    load_site_variants,
    parse_iso_date,
    parse_plum_date,
    raw_path,
    read_raw,
    reconcile_candidates,
    write_json_atomic,
    write_raw,
)


MONEY_QUANTUM = Decimal("0.01")
HOURS_QUANTUM = Decimal("0.0001")
METRIC_QUANTUM = Decimal("0.0001")


def decimal_value(raw: Any, default: Decimal = Decimal(0)) -> Decimal:
    if raw is None or isinstance(raw, bool):
        return default
    try:
        value = Decimal(str(raw).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return default
    return value if value.is_finite() else default


def nonnegative_int(raw: Any) -> int:
    return max(0, int(decimal_value(raw).quantize(Decimal("1"))))


def is_daily_labor_no_data(raw_row: dict[str, Any] | None) -> bool:
    """Only an absent source row is no-data; returned zeroes need review."""
    return raw_row is None


def decimal_text(value: Decimal, quantum: Decimal) -> str:
    return str(value.quantize(quantum, rounding=ROUND_HALF_UP))


def dashboard_data(payload: dict[str, Any]) -> dict[str, Any]:
    value = (
        payload.get("responseResult", {})
        .get("result", {})
        .get("data", {})
    )
    return value if isinstance(value, dict) else {}


def dashboard_day_rows(payload: dict[str, Any]) -> dict[date, dict[str, Any]]:
    data = dashboard_data(payload)
    rows = data.get("dayDetailArray")
    result: dict[date, dict[str, Any]] = {}
    if isinstance(rows, list):
        for row in rows:
            if not isinstance(row, dict):
                continue
            business_date = parse_plum_date(row.get("busiDate"))
            if business_date:
                result[business_date] = row
    root_business_date = parse_plum_date(data.get("busiDate"))
    if root_business_date:
        result.setdefault(root_business_date, data)
    return result


def fetch_dashboard_job(
    client: DunnDashboardClient,
    raw_dir: Path,
    variant: SiteVariant,
    business_date: date,
    force_refetch: bool,
) -> tuple[SiteVariant, dict[str, Any], bool]:
    path = raw_path(raw_dir, "dashboard", variant.sspk, business_date)
    if path.exists() and not force_refetch:
        payload = read_raw(path)
        from_cache = True
    else:
        payload = client.fetch(variant.sspk, business_date, DASHBOARD_ACTION_ID)
        write_raw(path, payload)
        from_cache = False
    if not has_valid_dashboard_data(payload):
        raise RuntimeError("Plum response has invalid dashboard data")
    return variant, payload, from_cache


def daily_labor_row(
    *,
    variant: SiteVariant,
    business_date: date,
    raw_row: dict[str, Any] | None,
    host: str,
    url: str,
) -> dict[str, Any]:
    row = raw_row or {}
    labor_minutes = max(Decimal(0), decimal_value(row.get("laborMints")))
    labor_hours = labor_minutes / Decimal(60)
    labor_cost = max(Decimal(0), decimal_value(row.get("laborDlrs")))
    sales_cents = max(Decimal(0), decimal_value(row.get("sales")))
    net_sales = sales_cents / Decimal(100)
    trans_count = nonnegative_int(row.get("transCount"))
    guest_count = nonnegative_int(row.get("guestCount"))
    # A returned row is source evidence even when both labor values are zero.
    # Reliability evaluates that zero against operating-day sales and either
    # flags it for review or accepts a bounded verified-zero attestation.
    no_data = is_daily_labor_no_data(raw_row)

    labor_pct = (
        (labor_cost / net_sales) * Decimal(100)
        if not no_data and net_sales > 0
        else None
    )
    guest_per_hour = (
        Decimal(guest_count) / labor_hours
        if not no_data and labor_hours > 0
        else None
    )
    orders_per_hour = (
        Decimal(trans_count) / labor_hours
        if not no_data and labor_hours > 0
        else None
    )

    return {
        "ssPK": str(variant.sspk),
        "store_id": variant.logical_store_key,
        "org": "dunn",
        "busiDate": business_date.isoformat(),
        "status_code": "no_data" if no_data else "200",
        "host_used": host,
        "action_used": DASHBOARD_ACTION_ID,
        "url_used": url,
        "net_sales": decimal_text(net_sales, MONEY_QUANTUM),
        "gross_sales": decimal_text(
            max(Decimal(0), decimal_value(row.get("grossSales"))) / Decimal(100),
            MONEY_QUANTUM,
        ),
        "trans_count": str(trans_count),
        "labor_hours": decimal_text(labor_hours, HOURS_QUANTUM),
        "labor_cost": decimal_text(labor_cost, MONEY_QUANTUM),
        "labor_pct_net_sales": (
            decimal_text(labor_pct, METRIC_QUANTUM)
            if labor_pct is not None
            else ""
        ),
        "guest_per_labor_hour": (
            decimal_text(guest_per_hour, METRIC_QUANTUM)
            if guest_per_hour is not None
            else ""
        ),
        "orders_per_labor_hour": (
            decimal_text(orders_per_hour, METRIC_QUANTUM)
            if orders_per_hour is not None
            else ""
        ),
        "labor_source_field": "dayDetailArray.laborMints/60;dayDetailArray.laborDlrs",
        "no_data": no_data,
        "raw_plum_dsr": (
            json.dumps(row, separators=(",", ":")) if raw_row is not None else ""
        ),
    }


def hourly_labor_rows(
    *,
    variant: SiteVariant,
    business_date: date,
    payload: dict[str, Any],
    no_data: bool,
) -> tuple[list[dict[str, Any]], str | None]:
    raw_hours = dashboard_data(payload).get("hrlDetailArray")
    if not isinstance(raw_hours, list):
        return [], "hourly_array_missing"

    by_hour: dict[int, dict[str, Any]] = {}
    for row in raw_hours:
        if not isinstance(row, dict):
            continue
        hour_index = nonnegative_int(row.get("index"))
        if 0 <= hour_index <= 23:
            by_hour[hour_index] = row

    if len(by_hour) != 24:
        return [], f"hourly_bucket_count_{len(by_hour)}"

    rows: list[dict[str, Any]] = []
    for hour_index in range(24):
        row = by_hour[hour_index]
        labor_minutes = max(Decimal(0), decimal_value(row.get("laborMints")))
        ideal_minutes = max(Decimal(0), decimal_value(row.get("idealMints")))
        rows.append(
            {
                "ssPK": str(variant.sspk),
                "store_id": variant.logical_store_key,
                "busiDate": business_date.isoformat(),
                "hour_index": hour_index,
                "labor_minutes": decimal_text(labor_minutes, MONEY_QUANTUM),
                "labor_hours": decimal_text(
                    labor_minutes / Decimal(60), HOURS_QUANTUM
                ),
                "labor_cost": decimal_text(
                    max(Decimal(0), decimal_value(row.get("laborDlrs"))),
                    MONEY_QUANTUM,
                ),
                "sales_cents": nonnegative_int(row.get("sales")),
                "gross_sales_cents": nonnegative_int(row.get("grossSales")),
                "trans_count": nonnegative_int(row.get("transCount")),
                "guest_count": nonnegative_int(row.get("guestCount")),
                "item_count": nonnegative_int(row.get("itemCount")),
                "check_avg_cents": decimal_text(
                    max(Decimal(0), decimal_value(row.get("checkAvg"))),
                    MONEY_QUANTUM,
                ),
                "ideal_minutes": decimal_text(ideal_minutes, MONEY_QUANTUM),
                "ideal_hours": decimal_text(
                    ideal_minutes / Decimal(60), HOURS_QUANTUM
                ),
                "splh": decimal_text(
                    max(Decimal(0), decimal_value(row.get("splh"))),
                    METRIC_QUANTUM,
                ),
                "no_data": no_data,
                "raw_plum_dsr": json.dumps(row, separators=(",", ":")),
            }
        )
    return rows, None


def inventory_store_keys(path: Path) -> set[str]:
    values: set[str] = set()
    with path.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if as_bool(row.get("is_dummy_site")):
                continue
            if not as_bool(row.get("has_pos_dashboard")):
                continue
            raw = str(row.get("store_id") or "").strip()
            if raw.isdigit():
                values.add(str(int(raw)))
                continue
            match = STORE_NUMBER_RE.search(str(row.get("store_name") or ""))
            if match:
                values.add(str(int(match.group(1))))
    return values


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--inventory", type=Path, required=True)
    parser.add_argument("--cookies-file", type=Path, required=True)
    parser.add_argument("--headers-file", type=Path, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--stores", default="")
    parser.add_argument("--force-refetch", action="store_true")
    parser.add_argument("--output-json", type=Path, required=True)
    args = parser.parse_args()

    start_date = parse_iso_date(args.start)
    end_date = parse_iso_date(args.end)
    if end_date < start_date:
        raise SystemExit("--end must be on or after --start")

    requested_stores = {
        str(int(value.strip()))
        for value in args.stores.split(",")
        if value.strip()
    }
    if not requested_stores:
        requested_stores = inventory_store_keys(args.inventory)
    variants = load_site_variants(args.inventory, requested_stores)
    missing_mappings = sorted(requested_stores - set(variants), key=int)
    if missing_mappings:
        raise SystemExit(f"missing Plum site mappings for Dunn stores: {missing_mappings}")

    client = DunnDashboardClient(args.cookies_file, args.headers_file, args.retries)
    raw_dir = args.run_dir / "raw"
    payload_by_sspk: dict[int, dict[str, Any]] = {}
    errors: list[dict[str, Any]] = []
    cache_hits = 0
    jobs = [
        variant
        for store_key in sorted(variants, key=int)
        for variant in variants[store_key]
    ]

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        pending = {
            executor.submit(
                fetch_dashboard_job,
                client,
                raw_dir,
                variant,
                end_date,
                args.force_refetch,
            ): variant
            for variant in jobs
        }
        for future in as_completed(pending):
            variant = pending[future]
            try:
                _, payload, from_cache = future.result()
                payload_by_sspk[variant.sspk] = payload
                cache_hits += int(from_cache)
            except Exception as exc:
                errors.append(
                    {
                        "store_key": variant.logical_store_key,
                        "sspk": variant.sspk,
                        "error": f"{type(exc).__name__}: {exc}",
                    }
                )

    candidates = []
    for store_variants in variants.values():
        for variant in store_variants:
            payload = payload_by_sspk.get(variant.sspk)
            if payload is None:
                continue
            candidates.extend(
                extract_candidates(
                    variant,
                    end_date,
                    payload,
                    start_date,
                    end_date,
                    "dashboard",
                )
            )
    resolved, site_conflicts, window_conflicts = reconcile_candidates(candidates)
    selected = {
        (row.logical_store_key, row.business_date): row for row in resolved
    }

    daily_rows: list[dict[str, Any]] = []
    hourly_rows: list[dict[str, Any]] = []
    failed_stores: list[dict[str, str]] = []
    current = start_date
    while current <= end_date:
        for store_key in sorted(requested_stores, key=int):
            choice = selected.get((store_key, current))
            if choice is None:
                successful_variants = [
                    variant
                    for variant in variants[store_key]
                    if variant.sspk in payload_by_sspk
                ]
                if not successful_variants:
                    failed_stores.append(
                        {"storeKey": store_key, "reason": f"{current}:request_failed"}
                    )
                    continue
                variant = max(successful_variants, key=lambda value: value.sspk)
                raw_row = dashboard_day_rows(
                    payload_by_sspk[variant.sspk]
                ).get(current)
            else:
                variant = next(
                    value
                    for value in variants[store_key]
                    if value.sspk == choice.sspk
                )
                payload = payload_by_sspk[variant.sspk]
                raw_row = dashboard_day_rows(payload).get(current)

            if raw_row is None:
                failed_stores.append(
                    {
                        "storeKey": store_key,
                        "reason": f"{current}:daily_row_missing",
                    }
                )

            daily = daily_labor_row(
                variant=variant,
                business_date=current,
                raw_row=raw_row,
                host=client.host,
                url=client.url(DASHBOARD_ACTION_ID),
            )
            daily_rows.append(daily)

            if current == end_date:
                payload = payload_by_sspk.get(variant.sspk)
                if payload is None:
                    continue
                normalized_hours, hourly_error = hourly_labor_rows(
                    variant=variant,
                    business_date=current,
                    payload=payload,
                    no_data=bool(daily["no_data"]),
                )
                if hourly_error:
                    failed_stores.append(
                        {
                            "storeKey": store_key,
                            "reason": f"{current}:{hourly_error}",
                        }
                    )
                else:
                    hourly_rows.extend(normalized_hours)
        current += timedelta(days=1)

    failed_keys = {row["storeKey"] for row in failed_stores}
    for error in errors:
        store_key = str(error["store_key"])
        if store_key in failed_keys:
            failed_stores.append(
                {
                    "storeKey": store_key,
                    "reason": f"sspk={error['sspk']};{error['error']}",
                }
            )

    output = {
        "busiDate": end_date.strftime("%m/%d/%Y"),
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "reportType": "dunn_daily_labor",
        "windowStart": start_date.isoformat(),
        "windowEnd": end_date.isoformat(),
        "expectedStoreKeys": sorted(requested_stores, key=int),
        "stores": daily_rows,
        "hourlyLabor": hourly_rows,
        "failedStores": failed_stores,
        "siteConflicts": site_conflicts,
        "windowConflicts": window_conflicts,
        "rawArchivePath": str(raw_dir),
        "summary": {
            "requested_stores": len(requested_stores),
            "site_variants": len(jobs),
            "request_errors": len(errors),
            "cache_hits": cache_hits,
            "daily_rows": len(daily_rows),
            "daily_rows_with_labor": sum(not row["no_data"] for row in daily_rows),
            "hourly_rows": len(hourly_rows),
            "failed_rows": len(failed_stores),
        },
    }
    write_json_atomic(args.output_json, output)

    if not daily_rows:
        raise SystemExit("Dunn labor scrape returned no daily rows")


if __name__ == "__main__":
    main()
