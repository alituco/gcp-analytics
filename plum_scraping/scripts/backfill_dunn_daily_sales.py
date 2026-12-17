#!/usr/bin/env python3
"""Backfill Dunn Brothers daily Plum sales totals into Neon.

The Plum weekly cash report returns a seven-day rollup for one Plum site. This
script uses that report as the authoritative source, falls back to the POS
dashboard when needed, archives each response as gzip JSON, reconciles old/new
Plum site IDs, writes QA artifacts, and optionally upserts the resolved
store-days into ``public.plum_daily_store_sales``.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import os
import re
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Iterable
from zoneinfo import ZoneInfo

import psycopg2
from dotenv import load_dotenv
from psycopg2.extras import execute_values
import requests


REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_RUN_DIR = REPO_ROOT / "scratch/dunn_daily_backfill"
DEFAULT_INVENTORY = REPO_ROOT / "plum_scraping/data/dunn_sspk_inventory.csv"
DEFAULT_COOKIES = DEFAULT_RUN_DIR / "session/cookies.json"
DEFAULT_HEADERS = DEFAULT_RUN_DIR / "session/headers.json"
BRAND_KEY = "dunn_brothers"
WEEKLY_ACTION_ID = "EOSiteCSGroup_weeklyCashReportData"
DASHBOARD_ACTION_ID = "EOSiteMain_posDashBoard"
STORE_NUMBER_RE = re.compile(r"#0*(\d+)")
MONEY_QUANTUM = Decimal("0.01")
THREAD_LOCAL = threading.local()


@dataclass(frozen=True)
class SiteVariant:
    logical_store_key: str
    sspk: int
    inventory_store_id: str
    store_name: str
    is_old: bool


@dataclass(frozen=True)
class Candidate:
    logical_store_key: str
    sspk: int
    inventory_store_id: str
    store_name: str
    business_date: date
    net_sales: Decimal
    gross_sales: Decimal
    tax: Decimal
    trans_count: int
    is_old: bool
    window_end: date
    report_mode: str
    is_no_data: bool = False

    @property
    def metrics(self) -> tuple[Decimal, Decimal, Decimal, int]:
        return (self.net_sales, self.gross_sales, self.tax, self.trans_count)

    @property
    def has_activity(self) -> bool:
        return any(
            (
                self.net_sales != 0,
                self.gross_sales != 0,
                self.tax != 0,
                self.trans_count != 0,
            )
        )


def parse_iso_date(raw: str) -> date:
    return datetime.strptime(raw, "%Y-%m-%d").date()


def parse_plum_date(raw: Any) -> date | None:
    text = str(raw or "").strip()[:10]
    for pattern in ("%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    return None


def as_bool(raw: Any) -> bool:
    return str(raw or "").strip().lower() in {"1", "true", "yes", "y"}


def cents_to_dollars(raw: Any) -> Decimal:
    try:
        cents = Decimal(str(raw or 0))
    except Exception:
        cents = Decimal(0)
    return (cents / Decimal(100)).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)


def count_value(raw: Any) -> int:
    try:
        return max(0, int(Decimal(str(raw or 0)).quantize(Decimal("1"))))
    except Exception:
        return 0


def first_money_value(row: dict[str, Any], keys: tuple[str, ...]) -> Decimal:
    for key in keys:
        if key in row:
            try:
                return Decimal(str(row[key] or 0))
            except Exception:
                return Decimal(0)
    return Decimal(0)


def source_metrics(
    row: dict[str, Any],
) -> tuple[Decimal, Decimal, Decimal, int]:
    tax_cents = first_money_value(
        row,
        ("taxes", "tax", "revTax", "taxAmount", "totalTax"),
    )
    return (
        cents_to_dollars(row.get("sales", row.get("netSales"))),
        cents_to_dollars(row.get("grossSales")),
        cents_to_dollars(tax_cents),
        count_value(row.get("transCount", row.get("qnt"))),
    )


def revenue_center_metrics(
    rows: Any,
) -> tuple[Decimal, Decimal, Decimal, int]:
    if not isinstance(rows, list):
        return (Decimal(0), Decimal(0), Decimal(0), 0)

    net_sales = Decimal(0)
    gross_sales = Decimal(0)
    tax = Decimal(0)
    trans_count = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        net_sales += cents_to_dollars(row.get("netSales", row.get("sales")))
        gross_sales += cents_to_dollars(row.get("grossSales"))
        if "exclusiveTaxs" in row or "inclusiveTaxs" in row:
            tax_cents = first_money_value(row, ("exclusiveTaxs",))
            tax_cents += first_money_value(row, ("inclusiveTaxs",))
        else:
            tax_cents = first_money_value(
                row,
                ("taxes", "tax", "revTax", "taxAmount", "totalTax"),
            )
        tax += cents_to_dollars(tax_cents)
        trans_count += count_value(row.get("transCount", row.get("qnt")))
    return (net_sales, gross_sales, tax, trans_count)


def write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, indent=2, default=str) + "\n", encoding="utf-8")
    os.replace(temp, path)


def write_csv(path: Path, rows: list[dict[str, Any]], columns: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def load_json(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"expected a JSON object in {path}")
    return value


def cookie_header(cookies: dict[str, Any]) -> str:
    return "; ".join(
        f"{key}={value}" for key, value in cookies.items() if value is not None
    )


def database_url() -> str:
    load_dotenv(REPO_ROOT / "gcp-backend/.env", override=False)
    value = str(os.getenv("DATABASE_URL") or "").strip()
    if not value:
        raise RuntimeError("DATABASE_URL is missing from gcp-backend/.env")
    return value


def load_neon_stores(connection_url: str) -> dict[str, int]:
    with psycopg2.connect(connection_url) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT store_key, id
                FROM public.stores
                WHERE brand_key = %s
                  AND is_active = true
                ORDER BY store_key
                """,
                (BRAND_KEY,),
            )
            return {str(key): int(store_id) for key, store_id in cursor.fetchall()}


def logical_store_key(
    inventory_store_id: str,
    store_name: str,
    neon_store_keys: set[str],
) -> str | None:
    raw = inventory_store_id.strip()
    if raw.isdigit():
        normalized = str(int(raw))
        if normalized in neon_store_keys:
            return normalized

    match = STORE_NUMBER_RE.search(store_name)
    if match:
        from_name = str(int(match.group(1)))
        if from_name in neon_store_keys:
            return from_name
    return None


def load_site_variants(
    path: Path,
    neon_store_keys: set[str],
) -> dict[str, list[SiteVariant]]:
    variants: dict[str, list[SiteVariant]] = defaultdict(list)
    with path.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if as_bool(row.get("is_dummy_site")):
                continue
            if not as_bool(row.get("has_pos_dashboard")):
                continue
            try:
                sspk = int(str(row.get("ssPK") or "").strip())
            except ValueError:
                continue
            inventory_store_id = str(row.get("store_id") or "").strip()
            store_name = str(row.get("store_name") or "").strip()
            logical_key = logical_store_key(
                inventory_store_id,
                store_name,
                neon_store_keys,
            )
            if not logical_key:
                continue
            variants[logical_key].append(
                SiteVariant(
                    logical_store_key=logical_key,
                    sspk=sspk,
                    inventory_store_id=inventory_store_id,
                    store_name=store_name,
                    is_old="old" in store_name.lower(),
                )
            )

    for store_key, rows in variants.items():
        unique = {row.sspk: row for row in rows}
        variants[store_key] = sorted(unique.values(), key=lambda row: row.sspk)
    return dict(variants)


def calendar_week_start(value: date) -> date:
    return value - timedelta(days=value.weekday())


def window_ends(start: date, end: date) -> list[date]:
    current = min(
        start + timedelta(days=6 - start.weekday()),
        end,
    )
    values: list[date] = []
    while current <= end:
        values.append(current)
        current += timedelta(days=7)
    if values[-1] != end:
        values.append(end)
    return values


class DunnDashboardClient:
    def __init__(self, cookies_file: Path, headers_file: Path, retries: int) -> None:
        cookies = load_json(cookies_file)
        metadata = load_json(headers_file)
        self.host = str(metadata.get("host") or "").strip()
        self.app_root = str(metadata.get("app_root") or "").strip()
        self.selected = metadata.get("selected_object_hash")
        self.cookies = cookie_header(cookies)
        self.retries = retries
        if not self.host or not self.app_root:
            raise RuntimeError("Dunn session metadata is missing host/app_root")
        if not isinstance(self.selected, dict) or not self.selected:
            raise RuntimeError("Dunn session metadata is missing selected_object_hash")

    def url(self, action_id: str) -> str:
        return (
            f"https://{self.host}/{self.app_root}/rest/auth/ajax/"
            f"{action_id}"
        )

    def _session(self) -> requests.Session:
        session = getattr(THREAD_LOCAL, "session", None)
        if session is None:
            session = requests.Session()
            THREAD_LOCAL.session = session
        return session

    def payload(
        self,
        sspk: int,
        business_date: date,
        action_id: str,
    ) -> dict[str, Any]:
        selected = dict(self.selected)
        selected.update(
            {
                "ssPK": sspk,
                "sccPK": int(selected.get("sccPK") or 12003),
                "scaPK": 12606,
                "saPK": 17,
                "scPK": int(selected.get("scPK") or 12003),
                "scuPK": int(selected.get("scuPK") or 44552),
                "sauPK": int(selected.get("sauPK") or 43802),
                "wIndex": 0,
                "mid": (
                    "Menu_ZipPosRpt_WeeklySalesRpt"
                    if action_id == WEEKLY_ACTION_ID
                    else "Menu_ZipPosRpt_Dashboard"
                ),
                "frnchGrpPk": int(selected.get("frnchGrpPk") or 25801),
                "frnchUserPk": int(selected.get("frnchUserPk") or 15328),
                "isSSOMultipleOrgExists": True,
            }
        )
        object_hash: dict[str, Any] = {
            "busiDate": business_date.strftime("%m/%d/%Y"),
        }
        if action_id == DASHBOARD_ACTION_ID:
            object_hash["isRefresh"] = True
        return {
            "queryParamHash": {"langId": "en", "actionID": action_id},
            "objectHash": object_hash,
            "selectedObjectHash": selected,
        }

    def request_headers(self) -> dict[str, str]:
        return {
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:154.0) "
                "Gecko/20100101 Firefox/154.0"
            ),
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "en-US,en;q=0.9",
            "Content-Type": "application/json",
            "Origin": f"https://{self.host}",
            "Referer": f"https://{self.host}/{self.app_root}/hwPOSDashBoard/",
            "Connection": "keep-alive",
            "Cookie": self.cookies,
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "X-Requested-With": "XMLHttpRequest",
        }

    def fetch(
        self,
        sspk: int,
        business_date: date,
        action_id: str,
    ) -> dict[str, Any]:
        headers = self.request_headers()
        last_error = "request failed"
        for attempt in range(self.retries + 1):
            try:
                response = self._session().post(
                    self.url(action_id),
                    headers=headers,
                    json=self.payload(sspk, business_date, action_id),
                    timeout=(15, 60),
                )
                if response.status_code in {401, 403}:
                    raise RuntimeError(
                        f"Dunn Plum session expired (HTTP {response.status_code})"
                    )
                response.raise_for_status()
                payload = response.json()
                if payload.get("doLogOut"):
                    raise RuntimeError("Dunn Plum session requested logout")
                response_msg = payload.get("responseMsg") or {}
                if response_msg.get("isError"):
                    raise RuntimeError(f"Plum API error: {response_msg}")
                return payload
            except (requests.RequestException, ValueError, RuntimeError) as exc:
                last_error = f"{type(exc).__name__}: {exc}"
                if "session" in str(exc).lower() and (
                    "expired" in str(exc).lower() or "logout" in str(exc).lower()
                ):
                    break
                if attempt < self.retries:
                    time.sleep(min(2**attempt, 8))
        raise RuntimeError(last_error)


def raw_path(
    raw_dir: Path,
    report_mode: str,
    sspk: int,
    request_date: date,
) -> Path:
    return (
        raw_dir
        / f"report={report_mode}"
        / f"sspk={sspk}"
        / f"request_date={request_date.isoformat()}.json.gz"
    )


def read_raw(path: Path) -> dict[str, Any]:
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        value = json.load(handle)
    if not isinstance(value, dict):
        raise ValueError(f"invalid cached payload in {path}")
    return value


def write_raw(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    with gzip.open(temp, "wt", encoding="utf-8", compresslevel=6) as handle:
        json.dump(payload, handle, separators=(",", ":"))
    os.replace(temp, path)


def fetch_job(
    client: DunnDashboardClient,
    raw_dir: Path,
    variant: SiteVariant,
    window_end: date,
    force_refetch: bool,
) -> tuple[SiteVariant, date, dict[str, Any], bool, str]:
    weekly_date = calendar_week_start(window_end)
    weekly_path = raw_path(raw_dir, "weekly", variant.sspk, weekly_date)
    weekly_error = "unknown weekly failure"
    try:
        if weekly_path.exists() and not force_refetch:
            weekly_payload = read_raw(weekly_path)
            from_cache = True
        else:
            weekly_payload = client.fetch(
                variant.sspk,
                weekly_date,
                WEEKLY_ACTION_ID,
            )
            write_raw(weekly_path, weekly_payload)
            from_cache = False
        if has_valid_weekly_data(weekly_payload):
            return variant, window_end, weekly_payload, from_cache, "weekly"
        weekly_error = "Plum response has invalid weekly cash data"
    except Exception as exc:
        weekly_error = f"{type(exc).__name__}: {exc}"

    dashboard_path = raw_path(
        raw_dir,
        "dashboard",
        variant.sspk,
        window_end,
    )
    try:
        if dashboard_path.exists() and not force_refetch:
            dashboard_payload = read_raw(dashboard_path)
            from_cache = True
        else:
            dashboard_payload = client.fetch(
                variant.sspk,
                window_end,
                DASHBOARD_ACTION_ID,
            )
            write_raw(dashboard_path, dashboard_payload)
            from_cache = False
        if not has_valid_dashboard_data(dashboard_payload):
            raise RuntimeError("Plum response has invalid dashboard data")
        return variant, window_end, dashboard_payload, from_cache, "dashboard"
    except Exception as exc:
        dashboard_error = f"{type(exc).__name__}: {exc}"
        raise RuntimeError(
            f"weekly={weekly_error}; dashboard={dashboard_error}"
        ) from exc


def extract_candidates(
    variant: SiteVariant,
    end: date,
    payload: dict[str, Any],
    start_date: date,
    end_date: date,
    report_mode: str,
) -> list[Candidate]:
    data = (
        payload.get("responseResult", {})
        .get("result", {})
        .get("data", {})
    )
    if report_mode == "weekly":
        rows = data if isinstance(data, list) else None
    else:
        rows = data.get("dayDetailArray") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []

    candidates: list[Candidate] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        business_date = parse_plum_date(row.get("busiDate"))
        if not business_date or not (start_date <= business_date <= end_date):
            continue
        source_row = row
        detail_metrics = (Decimal(0), Decimal(0), Decimal(0), 0)
        if report_mode == "weekly":
            csh_main = row.get("cshMain")
            if not isinstance(csh_main, dict):
                continue
            source_row = csh_main
            detail_metrics = revenue_center_metrics(
                row.get("eoCshRevCenterDetailArray")
            )
        net_sales, gross_sales, tax, trans_count = source_metrics(source_row)
        if not any((net_sales, gross_sales, tax, trans_count)) and any(
            detail_metrics
        ):
            net_sales, gross_sales, tax, trans_count = detail_metrics
        candidates.append(
            Candidate(
                logical_store_key=variant.logical_store_key,
                sspk=variant.sspk,
                inventory_store_id=variant.inventory_store_id,
                store_name=variant.store_name,
                business_date=business_date,
                net_sales=net_sales,
                gross_sales=gross_sales,
                tax=tax,
                trans_count=trans_count,
                is_old=variant.is_old,
                window_end=end,
                report_mode=report_mode,
                is_no_data=not any(
                    (net_sales, gross_sales, tax, trans_count)
                ),
            )
        )
    return candidates


def has_valid_weekly_data(payload: dict[str, Any]) -> bool:
    response_result = payload.get("responseResult")
    if not isinstance(response_result, dict):
        return False
    result = response_result.get("result")
    if not isinstance(result, dict) or "data" not in result:
        return False
    data = result.get("data")
    return (
        isinstance(data, list)
        and bool(data)
        and all(isinstance(row, dict) for row in data)
        and any(parse_plum_date(row.get("busiDate")) for row in data)
    )


def has_valid_dashboard_data(payload: dict[str, Any]) -> bool:
    response_result = payload.get("responseResult")
    if not isinstance(response_result, dict):
        return False
    result = response_result.get("result")
    if not isinstance(result, dict) or "data" not in result:
        return False
    data = result.get("data")
    if not isinstance(data, dict):
        return False
    day_rows = data.get("dayDetailArray")
    return day_rows is None or isinstance(day_rows, list)


def synthesize_no_data_candidates(
    variants: dict[str, list[SiteVariant]],
    successful_jobs: set[tuple[str, int, date, date, date, str]],
    candidates: list[Candidate],
    start_date: date,
    end_date: date,
) -> list[Candidate]:
    existing_days = {
        (candidate.logical_store_key, candidate.business_date)
        for candidate in candidates
    }
    synthetic: list[Candidate] = []
    business_date = start_date
    while business_date <= end_date:
        for store_key, store_variants in variants.items():
            if (store_key, business_date) in existing_days:
                continue
            covering_jobs = [
                (variant, window_end, report_mode)
                for variant in store_variants
                for (
                    successful_store_key,
                    successful_sspk,
                    window_end,
                    coverage_start,
                    coverage_end,
                    report_mode,
                ) in successful_jobs
                if successful_store_key == store_key
                and successful_sspk == variant.sspk
                and coverage_start <= business_date <= coverage_end
            ]
            if not covering_jobs:
                continue
            variant, window_end, report_mode = max(
                covering_jobs,
                key=lambda value: (
                    value[2] == "weekly",
                    value[1],
                    value[0].is_old,
                    value[0].sspk,
                ),
            )
            synthetic.append(
                Candidate(
                    logical_store_key=store_key,
                    sspk=variant.sspk,
                    inventory_store_id=variant.inventory_store_id,
                    store_name=variant.store_name,
                    business_date=business_date,
                    net_sales=Decimal(0),
                    gross_sales=Decimal(0),
                    tax=Decimal(0),
                    trans_count=0,
                    is_old=variant.is_old,
                    window_end=window_end,
                    report_mode=report_mode,
                    is_no_data=True,
                )
            )
        business_date += timedelta(days=1)
    return synthetic


def reconcile_candidates(
    candidates: Iterable[Candidate],
) -> tuple[list[Candidate], list[dict[str, Any]], list[dict[str, Any]]]:
    per_site_day: dict[tuple[str, date, int], list[Candidate]] = defaultdict(list)
    for candidate in candidates:
        per_site_day[
            (candidate.logical_store_key, candidate.business_date, candidate.sspk)
        ].append(candidate)

    site_rows: list[Candidate] = []
    window_conflicts: list[dict[str, Any]] = []
    for (store_key, business_date, sspk), rows in per_site_day.items():
        metric_sets = {row.metrics for row in rows}
        if len(metric_sets) > 1:
            window_conflicts.append(
                {
                    "store_key": store_key,
                    "business_date": business_date.isoformat(),
                    "sspk": sspk,
                    "versions": len(metric_sets),
                    "metrics": " | ".join(
                        sorted(
                            f"{net}/{gross}/{tax}/{trans}"
                            for net, gross, tax, trans in metric_sets
                        )
                    ),
                }
            )
        site_rows.append(
            max(
                rows,
                key=lambda row: (
                    row.report_mode == "weekly",
                    row.window_end,
                ),
            )
        )

    logical_days: dict[tuple[str, date], list[Candidate]] = defaultdict(list)
    for row in site_rows:
        logical_days[(row.logical_store_key, row.business_date)].append(row)

    resolved: list[Candidate] = []
    site_conflicts: list[dict[str, Any]] = []
    for (store_key, business_date), rows in logical_days.items():
        active = [row for row in rows if row.has_activity]
        choices = active or rows
        metric_sets = {row.metrics for row in choices}
        old_choices = [row for row in choices if row.is_old]
        resolution = "single_active_site"
        unresolved = False
        if len(active) > 1 and len(metric_sets) > 1:
            if len(old_choices) == 1:
                resolution = "prefer_original_site_during_migration_overlap"
            else:
                resolution = "unresolved_multiple_active_sites"
                unresolved = True
            site_conflicts.append(
                {
                    "store_key": store_key,
                    "business_date": business_date.isoformat(),
                    "variants": " | ".join(
                        f"{row.sspk}:{row.net_sales}/{row.gross_sales}/"
                        f"{row.tax}/{row.trans_count}"
                        for row in sorted(active, key=lambda value: value.sspk)
                    ),
                    "resolution": resolution,
                    "unresolved": unresolved,
                }
            )
        preferred_choices = old_choices or choices
        chosen = max(
            preferred_choices,
            key=lambda row: (
                row.trans_count,
                row.net_sales,
                row.gross_sales,
                row.sspk,
            ),
        )
        if site_conflicts and (
            site_conflicts[-1]["store_key"] == store_key
            and site_conflicts[-1]["business_date"] == business_date.isoformat()
        ):
            site_conflicts[-1]["selected_sspk"] = chosen.sspk
        resolved.append(chosen)

    resolved.sort(key=lambda row: (int(row.logical_store_key), row.business_date))
    return resolved, site_conflicts, window_conflicts


def apply_to_neon(
    connection_url: str,
    neon_stores: dict[str, int],
    rows: list[Candidate],
) -> int:
    scraped_at = datetime.now(timezone.utc)
    values = [
        (
            BRAND_KEY,
            neon_stores[row.logical_store_key],
            row.business_date,
            row.trans_count,
            row.net_sales,
            row.gross_sales,
            row.tax,
            scraped_at,
            row.is_no_data,
            "plum_pos",
        )
        for row in rows
    ]
    statement = """
        INSERT INTO public.plum_daily_store_sales (
          brand_key, store_id, business_date, trans_count,
          net_sales, gross_sales, tax, scraped_at, no_data, source
        ) VALUES %s
        ON CONFLICT (brand_key, store_id, business_date)
        DO UPDATE SET
          trans_count = EXCLUDED.trans_count,
          net_sales = EXCLUDED.net_sales,
          gross_sales = EXCLUDED.gross_sales,
          tax = EXCLUDED.tax,
          scraped_at = EXCLUDED.scraped_at,
          no_data = EXCLUDED.no_data,
          source = EXCLUDED.source,
          updated_at = now()
        WHERE EXCLUDED.source = 'plum_pos'
           OR plum_daily_store_sales.source = 'altametrics'
    """
    affected = 0
    with psycopg2.connect(connection_url) as connection:
        with connection.cursor() as cursor:
            for offset in range(0, len(values), 500):
                execute_values(cursor, statement, values[offset : offset + 500])
                affected += max(cursor.rowcount, 0)
    return affected


def main() -> None:
    yesterday_la = datetime.now(ZoneInfo("America/Los_Angeles")).date() - timedelta(
        days=1
    )
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", default="2025-01-01")
    parser.add_argument("--end", default=yesterday_la.isoformat())
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    parser.add_argument("--cookies-file", type=Path, default=DEFAULT_COOKIES)
    parser.add_argument("--headers-file", type=Path, default=DEFAULT_HEADERS)
    parser.add_argument("--run-dir", type=Path, default=DEFAULT_RUN_DIR)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument(
        "--max-new-requests",
        type=int,
        default=0,
        help="cap uncached Plum requests for this invocation; cached jobs are still read",
    )
    parser.add_argument("--stores", default="", help="comma-separated Dunn store keys")
    parser.add_argument("--force-refetch", action="store_true")
    parser.add_argument(
        "--output-json",
        type=Path,
        default=None,
        help="write a normalized host-service payload for backend ingestion",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="upsert resolved rows into Neon after QA passes",
    )
    args = parser.parse_args()

    start_date = parse_iso_date(args.start)
    end_date = parse_iso_date(args.end)
    if end_date < start_date:
        raise SystemExit("--end must be on or after --start")

    connection_url = database_url()
    neon_stores = load_neon_stores(connection_url)
    requested_stores = {
        str(int(value.strip()))
        for value in args.stores.split(",")
        if value.strip()
    }
    if requested_stores:
        unknown = requested_stores - set(neon_stores)
        if unknown:
            raise SystemExit(f"unknown Dunn store keys: {sorted(unknown, key=int)}")
        neon_stores = {
            key: value for key, value in neon_stores.items() if key in requested_stores
        }

    variants = load_site_variants(args.inventory, set(neon_stores))
    missing_mappings = sorted(set(neon_stores) - set(variants), key=int)
    if missing_mappings:
        raise SystemExit(f"missing Plum site mappings for Dunn stores: {missing_mappings}")

    client = DunnDashboardClient(args.cookies_file, args.headers_file, args.retries)
    ends = window_ends(start_date, end_date)
    all_jobs = [
        (variant, window_end)
        for store_key in sorted(variants, key=int)
        for variant in variants[store_key]
        for window_end in ends
    ]
    raw_dir = args.run_dir / "raw"
    cached_jobs: list[tuple[SiteVariant, date]] = []
    missing_jobs: list[tuple[SiteVariant, date]] = []
    for job in all_jobs:
        variant, window_end = job
        weekly_date = calendar_week_start(window_end)
        if (
            raw_path(raw_dir, "weekly", variant.sspk, weekly_date).exists()
            and not args.force_refetch
        ):
            cached_jobs.append(job)
        else:
            missing_jobs.append(job)
    selected_missing_jobs = missing_jobs
    if args.max_new_requests > 0:
        selected_missing_jobs = missing_jobs[: args.max_new_requests]
    deferred_jobs = len(missing_jobs) - len(selected_missing_jobs)
    jobs = cached_jobs + selected_missing_jobs
    print(
        f"[INFO] Dunn stores={len(neon_stores)} site_variants="
        f"{sum(len(rows) for rows in variants.values())} windows={len(ends)} "
        f"jobs={len(all_jobs)} cached={len(cached_jobs)} "
        f"new_this_run={len(selected_missing_jobs)} deferred={deferred_jobs}"
    )
    print(f"[INFO] range={start_date}..{end_date} workers={max(1, args.workers)}")

    all_candidates: list[Candidate] = []
    successful_jobs: set[tuple[str, int, date, date, date, str]] = set()
    errors: list[dict[str, Any]] = []
    cache_hits = 0
    completed = 0
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        pending = {
            executor.submit(
                fetch_job,
                client,
                raw_dir,
                variant,
                window_end,
                args.force_refetch,
            ): (variant, window_end)
            for variant, window_end in jobs
        }
        for future in as_completed(pending):
            variant, window_end = pending[future]
            completed += 1
            try:
                _, _, payload, from_cache, report_mode = future.result()
                cache_hits += int(from_cache)
                if report_mode == "weekly":
                    coverage_start = calendar_week_start(window_end)
                    coverage_end = coverage_start + timedelta(days=6)
                else:
                    coverage_start = window_end - timedelta(days=6)
                    coverage_end = window_end
                successful_jobs.add(
                    (
                        variant.logical_store_key,
                        variant.sspk,
                        window_end,
                        coverage_start,
                        coverage_end,
                        report_mode,
                    )
                )
                all_candidates.extend(
                    extract_candidates(
                        variant,
                        window_end,
                        payload,
                        start_date,
                        end_date,
                        report_mode,
                    )
                )
            except Exception as exc:
                errors.append(
                    {
                        "store_key": variant.logical_store_key,
                        "sspk": variant.sspk,
                        "window_end": window_end.isoformat(),
                        "error": f"{type(exc).__name__}: {exc}",
                    }
                )
            if completed % 50 == 0 or completed == len(jobs):
                print(
                    f"[PROGRESS] {completed}/{len(jobs)} jobs "
                    f"cache={cache_hits} errors={len(errors)}"
                )

    all_candidates.extend(
        synthesize_no_data_candidates(
            variants,
            successful_jobs,
            all_candidates,
            start_date,
            end_date,
        )
    )
    resolved, site_conflicts, window_conflicts = reconcile_candidates(all_candidates)
    qa_dir = args.run_dir / "qa"
    resolved_rows = [
        {
            "store_key": row.logical_store_key,
            "store_db_id": neon_stores[row.logical_store_key],
            "business_date": row.business_date.isoformat(),
            "sspk": row.sspk,
            "inventory_store_id": row.inventory_store_id,
            "store_name": row.store_name,
            "report_mode": row.report_mode,
            "net_sales": f"{row.net_sales:.2f}",
            "gross_sales": f"{row.gross_sales:.2f}",
            "tax": f"{row.tax:.2f}",
            "trans_count": row.trans_count,
            "no_data": row.is_no_data,
        }
        for row in resolved
    ]
    write_csv(
        qa_dir / "resolved_daily.csv",
        resolved_rows,
        [
            "store_key",
            "store_db_id",
            "business_date",
            "sspk",
            "inventory_store_id",
            "store_name",
            "report_mode",
            "net_sales",
            "gross_sales",
            "tax",
            "trans_count",
            "no_data",
        ],
    )
    write_csv(
        qa_dir / "request_errors.csv",
        errors,
        ["store_key", "sspk", "window_end", "error"],
    )
    write_csv(
        qa_dir / "site_conflicts.csv",
        site_conflicts,
        [
            "store_key",
            "business_date",
            "variants",
            "resolution",
            "unresolved",
            "selected_sspk",
        ],
    )
    write_csv(
        qa_dir / "window_conflicts.csv",
        window_conflicts,
        ["store_key", "business_date", "sspk", "versions", "metrics"],
    )

    by_store: dict[str, list[Candidate]] = defaultdict(list)
    for row in resolved:
        by_store[row.logical_store_key].append(row)
    coverage_rows = []
    for store_key in sorted(neon_stores, key=int):
        rows = by_store.get(store_key, [])
        coverage_rows.append(
            {
                "store_key": store_key,
                "site_variants": ",".join(str(row.sspk) for row in variants[store_key]),
                "returned_days": len(rows),
                "positive_days": sum(row.has_activity for row in rows),
                "first_returned_date": rows[0].business_date.isoformat() if rows else "",
                "last_returned_date": rows[-1].business_date.isoformat() if rows else "",
                "net_sales": f"{sum((row.net_sales for row in rows), Decimal(0)):.2f}",
                "transactions": sum(row.trans_count for row in rows),
            }
        )
    write_csv(
        qa_dir / "coverage_by_store.csv",
        coverage_rows,
        [
            "store_key",
            "site_variants",
            "returned_days",
            "positive_days",
            "first_returned_date",
            "last_returned_date",
            "net_sales",
            "transactions",
        ],
    )

    unresolved_site_conflicts = sum(
        bool(row.get("unresolved")) for row in site_conflicts
    )
    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "start": start_date.isoformat(),
        "end": end_date.isoformat(),
        "stores": len(neon_stores),
        "site_variants": sum(len(rows) for rows in variants.values()),
        "jobs": len(all_jobs),
        "processed_jobs": len(jobs),
        "deferred_jobs": deferred_jobs,
        "cache_hits": cache_hits,
        "request_errors": len(errors),
        "resolved_store_days": len(resolved),
        "positive_store_days": sum(row.has_activity for row in resolved),
        "no_data_store_days": sum(row.is_no_data for row in resolved),
        "weekly_store_days": sum(row.report_mode == "weekly" for row in resolved),
        "dashboard_store_days": sum(
            row.report_mode == "dashboard" for row in resolved
        ),
        "site_conflicts": len(site_conflicts),
        "unresolved_site_conflicts": unresolved_site_conflicts,
        "window_conflicts": len(window_conflicts),
        "net_sales": f"{sum((row.net_sales for row in resolved), Decimal(0)):.2f}",
        "transactions": sum(row.trans_count for row in resolved),
        "applied": False,
        "affected_rows": 0,
    }

    if args.output_json:
        runtime_payload = {
            "busiDate": end_date.strftime("%m/%d/%Y"),
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "reportType": "dunn_daily_sales",
            "windowStart": start_date.isoformat(),
            "windowEnd": end_date.isoformat(),
            "expectedStoreKeys": sorted(neon_stores, key=int),
            "stores": [
                {
                    "ssPK": str(row.sspk),
                    "store_id": row.logical_store_key,
                    "org": "dunn",
                    "busiDate": row.business_date.isoformat(),
                    "status_code": "no_data" if row.is_no_data else "200",
                    "host_used": client.host,
                    "action_used": (
                        WEEKLY_ACTION_ID
                        if row.report_mode == "weekly"
                        else DASHBOARD_ACTION_ID
                    ),
                    "url_used": client.url(
                        WEEKLY_ACTION_ID
                        if row.report_mode == "weekly"
                        else DASHBOARD_ACTION_ID
                    ),
                    "net_sales": f"{row.net_sales:.2f}",
                    "gross_sales": f"{row.gross_sales:.2f}",
                    "tax": f"{row.tax:.2f}",
                    "trans_count": str(row.trans_count),
                    "net_sales_source_field": (
                        "responseResult.result.data[].cshMain.sales"
                        if row.report_mode == "weekly"
                        else "dayDetailArray.sales"
                    ),
                }
                for row in resolved
            ],
            "failedStores": [
                {
                    "storeKey": str(row.get("store_key") or "unknown"),
                    "reason": (
                        f"window_end={row.get('window_end')};"
                        f"sspk={row.get('sspk')};{row.get('error')}"
                    ),
                }
                for row in errors
            ],
            "siteConflicts": site_conflicts,
            "windowConflicts": window_conflicts,
            "summary": summary,
        }
        write_json_atomic(args.output_json, runtime_payload)

    if args.apply:
        if deferred_jobs:
            raise SystemExit(
                f"refusing Neon write because {deferred_jobs} request(s) were deferred"
            )
        if errors:
            raise SystemExit(
                f"refusing Neon write because {len(errors)} request(s) failed; see {qa_dir}"
            )
        if unresolved_site_conflicts:
            raise SystemExit(
                "refusing Neon write because "
                f"{unresolved_site_conflicts} unresolved site conflict(s) exist; "
                f"see {qa_dir / 'site_conflicts.csv'}"
            )
        affected = apply_to_neon(connection_url, neon_stores, resolved)
        summary["applied"] = True
        summary["affected_rows"] = affected
        print(f"[OK] Neon upsert affected {affected} row(s)")

    write_json_atomic(qa_dir / "summary.json", summary)
    print(json.dumps(summary, indent=2))
    print(f"[OK] QA artifacts: {qa_dir}")


if __name__ == "__main__":
    main()
