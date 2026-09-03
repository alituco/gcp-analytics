#!/usr/bin/env python3
"""Backfill Dunn labor in Neon from archived Plum dashboard responses.

The Dunn dashboard response contains seven daily labor summaries and the
requested business date's 24 hourly buckets. This loader reuses those retained
gzip responses, applies the same old/new-site selection used by the Dunn sales
backfill, and upserts only the Dunn labor tables.

The command is a dry run unless --apply is provided.
"""

from __future__ import annotations

import argparse
import gzip
import json
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Iterable

import psycopg2
from psycopg2.extensions import make_dsn
from psycopg2.extras import execute_values

from backfill_dunn_daily_sales import (
    Candidate,
    SiteVariant,
    extract_candidates,
    has_valid_dashboard_data,
    load_site_variants,
    reconcile_candidates,
)
from fetch_dunn_daily_labor import (
    dashboard_day_rows,
    hourly_labor_rows,
    is_daily_labor_no_data,
)


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_INVENTORY = REPO_ROOT / "plum_scraping" / "data" / "dunn_sspk_inventory.csv"
DEFAULT_RAW_ROOTS = (
    REPO_ROOT / "scratch" / "dunn_daily_backfill" / "raw",
    REPO_ROOT / "plum_scraping" / "data" / "dunn_daily_runs",
    REPO_ROOT / "plum_scraping" / "data" / "dunn_labor_backfill",
)
BRAND_KEY = "dunn_brothers"
ARCHIVE_DATE_RE = re.compile(
    r"(?:window_end|request_date)=(\d{4}-\d{2}-\d{2})(?:\.json)?\.gz$"
)
SSPK_RE = re.compile(r"(?:^|/)sspk=(\d+)(?:/|$)")


@dataclass(frozen=True)
class ArchivedPayload:
    variant: SiteVariant
    request_date: date
    path: Path
    payload: dict[str, Any]


@dataclass(frozen=True)
class DailyLaborValue:
    store_key: str
    store_id: int
    business_date: date
    labor_hours: Decimal
    labor_cost: Decimal
    labor_pct: Decimal | None
    guest_per_hour: Decimal | None
    orders_per_hour: Decimal | None
    no_data: bool
    raw_payload: str


def parse_date(raw: str) -> date:
    return datetime.strptime(raw, "%Y-%m-%d").date()


def decimal_value(raw: Any) -> Decimal:
    if raw is None or isinstance(raw, bool):
        return Decimal(0)
    try:
        value = Decimal(str(raw).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return Decimal(0)
    return value if value.is_finite() else Decimal(0)


def load_database_url(env_file: Path) -> str:
    """Build a connection string only from the explicitly selected env file."""
    if not env_file.is_file():
        raise RuntimeError(f"database env file does not exist: {env_file}")

    values: dict[str, str] = {}
    for raw_line in env_file.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, raw_value = line.split("=", 1)
        values[key.strip()] = raw_value.strip().strip("'").strip('"')

    database_url = values.get("DATABASE_URL", "").strip()
    if database_url:
        return database_url

    required_keys = ("PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD")
    missing = [key for key in required_keys if not values.get(key, "").strip()]
    if missing:
        raise RuntimeError(
            "database env file is missing DATABASE_URL or required PG settings: "
            + ", ".join(missing)
        )

    return make_dsn(
        host=values["PGHOST"],
        dbname=values["PGDATABASE"],
        user=values["PGUSER"],
        password=values["PGPASSWORD"],
        port=values.get("PGPORT", "5432"),
        sslmode=values.get("PGSSLMODE", "require"),
    )


def load_enabled_stores(connection_url: str) -> dict[str, int]:
    query = """
      SELECT s.id, s.store_key
      FROM public.stores s
      JOIN public.plum_ingestion_store_configs config
        ON config.brand_key = s.brand_key
       AND config.store_id = s.id
      WHERE s.brand_key = %s
        AND config.enabled = true
      ORDER BY s.store_key::integer
    """
    with psycopg2.connect(connection_url) as connection:
        with connection.cursor() as cursor:
            cursor.execute(query, (BRAND_KEY,))
            return {str(int(store_key)): int(store_id) for store_id, store_key in cursor}


def archive_key(path: Path) -> tuple[int, date] | None:
    normalized = path.as_posix()
    sspk_match = SSPK_RE.search(normalized)
    date_match = ARCHIVE_DATE_RE.search(path.name)
    if not sspk_match or not date_match:
        return None
    return int(sspk_match.group(1)), date.fromisoformat(date_match.group(1))


def newest_archive_files(raw_roots: Iterable[Path]) -> dict[tuple[int, date], Path]:
    selected: dict[tuple[int, date], Path] = {}
    for root in raw_roots:
        if not root.exists():
            continue
        for path in root.rglob("*.json.gz"):
            if "report=weekly" in path.as_posix():
                continue
            key = archive_key(path)
            if key is None:
                continue
            current = selected.get(key)
            if current is None or path.stat().st_mtime_ns > current.stat().st_mtime_ns:
                selected[key] = path
    return selected


def read_payload(path: Path) -> dict[str, Any]:
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        value = json.load(handle)
    if not isinstance(value, dict):
        raise ValueError(f"dashboard archive is not an object: {path}")
    return value


def load_archives(
    paths: dict[tuple[int, date], Path],
    variants_by_sspk: dict[int, SiteVariant],
) -> tuple[list[ArchivedPayload], list[str]]:
    archives: list[ArchivedPayload] = []
    errors: list[str] = []
    for (sspk, request_date), path in sorted(paths.items()):
        variant = variants_by_sspk.get(sspk)
        if variant is None:
            continue
        try:
            payload = read_payload(path)
            if not has_valid_dashboard_data(payload):
                raise ValueError("responseResult.result.data is not dashboard data")
            archives.append(
                ArchivedPayload(
                    variant=variant,
                    request_date=request_date,
                    path=path,
                    payload=payload,
                )
            )
        except Exception as exc:
            errors.append(f"{path}: {type(exc).__name__}: {exc}")
    return archives, errors


def choose_daily_values(
    archives: list[ArchivedPayload],
    store_ids: dict[str, int],
    start_date: date,
    end_date: date,
) -> tuple[list[DailyLaborValue], dict[tuple[str, date], Candidate], list[dict[str, Any]]]:
    candidates: list[Candidate] = []
    payload_by_key: dict[tuple[int, date], ArchivedPayload] = {}
    archives_by_store: dict[str, list[ArchivedPayload]] = {
        store_key: [] for store_key in store_ids
    }
    for archive in archives:
        payload_by_key[(archive.variant.sspk, archive.request_date)] = archive
        archives_by_store[archive.variant.logical_store_key].append(archive)
        candidates.extend(
            extract_candidates(
                archive.variant,
                archive.request_date,
                archive.payload,
                start_date,
                end_date,
                "dashboard",
            )
        )

    existing_days = {
        (candidate.logical_store_key, candidate.business_date)
        for candidate in candidates
    }
    current = start_date
    while current <= end_date:
        for store_key, store_archives in archives_by_store.items():
            if (store_key, current) in existing_days:
                continue
            covering = [
                archive
                for archive in store_archives
                if archive.request_date - timedelta(days=6)
                <= current
                <= archive.request_date
            ]
            if not covering:
                continue
            archive = max(
                covering,
                key=lambda value: (
                    value.request_date,
                    value.variant.is_old,
                    value.variant.sspk,
                ),
            )
            candidates.append(
                Candidate(
                    logical_store_key=store_key,
                    sspk=archive.variant.sspk,
                    inventory_store_id=archive.variant.inventory_store_id,
                    store_name=archive.variant.store_name,
                    business_date=current,
                    net_sales=Decimal(0),
                    gross_sales=Decimal(0),
                    tax=Decimal(0),
                    trans_count=0,
                    is_old=archive.variant.is_old,
                    window_end=archive.request_date,
                    report_mode="dashboard",
                    is_no_data=True,
                )
            )
        current += timedelta(days=1)

    resolved, site_conflicts, _window_conflicts = reconcile_candidates(candidates)
    selected = {
        (row.logical_store_key, row.business_date): row
        for row in resolved
        if start_date <= row.business_date <= end_date
    }

    rows: list[DailyLaborValue] = []
    for (store_key, business_date), choice in sorted(
        selected.items(), key=lambda item: (int(item[0][0]), item[0][1])
    ):
        archive = payload_by_key.get((choice.sspk, choice.window_end))
        if archive is None:
            continue
        raw_row = dashboard_day_rows(archive.payload).get(business_date)

        labor_minutes = max(
            Decimal(0),
            decimal_value(raw_row.get("laborMints") if raw_row else None),
        )
        labor_hours = labor_minutes / Decimal(60)
        labor_cost = max(
            Decimal(0),
            decimal_value(raw_row.get("laborDlrs") if raw_row else None),
        )
        sales = (
            max(
                Decimal(0),
                decimal_value(raw_row.get("sales") if raw_row else None),
            )
            / Decimal(100)
        )
        transactions = max(
            Decimal(0),
            decimal_value(raw_row.get("transCount") if raw_row else None),
        )
        guests = max(
            Decimal(0),
            decimal_value(raw_row.get("guestCount") if raw_row else None),
        )
        no_data = is_daily_labor_no_data(raw_row)
        labor_pct = (
            labor_cost / sales * Decimal(100)
            if not no_data and sales > 0
            else None
        )
        guest_per_hour = (
            guests / labor_hours
            if not no_data and labor_hours > 0
            else None
        )
        orders_per_hour = (
            transactions / labor_hours
            if not no_data and labor_hours > 0
            else None
        )
        raw_payload = json.dumps(
            {
                "archive_path": str(archive.path.relative_to(REPO_ROOT)),
                "ssPK": choice.sspk,
                "window_end": choice.window_end.isoformat(),
                "plum": raw_row,
            },
            separators=(",", ":"),
            ensure_ascii=True,
        )
        rows.append(
            DailyLaborValue(
                store_key=store_key,
                store_id=store_ids[store_key],
                business_date=business_date,
                labor_hours=labor_hours,
                labor_cost=labor_cost,
                labor_pct=labor_pct,
                guest_per_hour=guest_per_hour,
                orders_per_hour=orders_per_hour,
                no_data=no_data,
                raw_payload=raw_payload,
            )
        )
    return rows, selected, site_conflicts


def build_hourly_values(
    archives: list[ArchivedPayload],
    selected: dict[tuple[str, date], Candidate],
    store_ids: dict[str, int],
    daily_by_key: dict[tuple[str, date], DailyLaborValue],
    start_date: date,
    end_date: date,
) -> list[tuple[Any, ...]]:
    rows_by_key: dict[tuple[str, date, int], tuple[Any, ...]] = {}
    scraped_at = datetime.now(timezone.utc)
    for archive in archives:
        business_date = archive.request_date
        if not (start_date <= business_date <= end_date):
            continue
        store_key = archive.variant.logical_store_key
        choice = selected.get((store_key, business_date))
        if choice is None or choice.sspk != archive.variant.sspk:
            continue
        daily = daily_by_key.get((store_key, business_date))
        if daily is None:
            continue
        normalized, error = hourly_labor_rows(
            variant=archive.variant,
            business_date=business_date,
            payload=archive.payload,
            no_data=daily.no_data,
        )
        if error:
            continue
        for row in normalized:
            raw_payload = json.dumps(
                {
                    "archive_path": str(archive.path.relative_to(REPO_ROOT)),
                    "ssPK": choice.sspk,
                    "plum": json.loads(row["raw_plum_dsr"]),
                },
                separators=(",", ":"),
                ensure_ascii=True,
            )
            key = (store_key, business_date, int(row["hour_index"]))
            rows_by_key[key] = (
                BRAND_KEY,
                store_ids[store_key],
                business_date,
                int(row["hour_index"]),
                row["labor_minutes"],
                row["labor_hours"],
                row["labor_cost"],
                int(row["sales_cents"]),
                int(row["gross_sales_cents"]),
                int(row["trans_count"]),
                int(row["guest_count"]),
                int(row["item_count"]),
                row["check_avg_cents"],
                row["ideal_minutes"],
                row["ideal_hours"],
                row["splh"],
                scraped_at,
                bool(row["no_data"]),
                "plum_pos",
                raw_payload,
            )
    return list(rows_by_key.values())


def upsert_daily(connection_url: str, rows: list[DailyLaborValue]) -> int:
    statement = """
      INSERT INTO public.plum_daily_store_labor (
        brand_key, store_id, business_date, labor_hours, labor_cost,
        labor_pct_net_sales, guest_per_labor_hour, orders_per_labor_hour,
        scraped_at, no_data, source, raw_payload
      ) VALUES %s
      ON CONFLICT (brand_key, store_id, business_date)
      DO UPDATE SET
        labor_hours = EXCLUDED.labor_hours,
        labor_cost = EXCLUDED.labor_cost,
        labor_pct_net_sales = EXCLUDED.labor_pct_net_sales,
        guest_per_labor_hour = EXCLUDED.guest_per_labor_hour,
        orders_per_labor_hour = EXCLUDED.orders_per_labor_hour,
        scraped_at = EXCLUDED.scraped_at,
        no_data = EXCLUDED.no_data,
        source = EXCLUDED.source,
        raw_payload = EXCLUDED.raw_payload,
        updated_at = now()
      WHERE public.plum_daily_store_labor.no_data = true
         OR EXCLUDED.no_data = false
    """
    scraped_at = datetime.now(timezone.utc)
    values = [
        (
            BRAND_KEY,
            row.store_id,
            row.business_date,
            row.labor_hours,
            row.labor_cost,
            row.labor_pct,
            row.guest_per_hour,
            row.orders_per_hour,
            scraped_at,
            row.no_data,
            "plum_pos",
            row.raw_payload,
        )
        for row in rows
    ]
    affected = 0
    with psycopg2.connect(connection_url) as connection:
        with connection.cursor() as cursor:
            for offset in range(0, len(values), 500):
                execute_values(
                    cursor,
                    statement,
                    values[offset : offset + 500],
                    page_size=500,
                )
                affected += max(cursor.rowcount, 0)
    return affected


def upsert_hourly(connection_url: str, rows: list[tuple[Any, ...]]) -> int:
    statement = """
      INSERT INTO public.plum_hourly_store_labor (
        brand_key, store_id, business_date, hour_index, labor_minutes,
        labor_hours, labor_cost, sales_cents, gross_sales_cents, trans_count,
        guest_count, item_count, check_avg_cents, ideal_minutes, ideal_hours,
        splh, scraped_at, no_data, source, raw_payload
      ) VALUES %s
      ON CONFLICT (brand_key, store_id, business_date, hour_index)
      DO UPDATE SET
        labor_minutes = EXCLUDED.labor_minutes,
        labor_hours = EXCLUDED.labor_hours,
        labor_cost = EXCLUDED.labor_cost,
        sales_cents = EXCLUDED.sales_cents,
        gross_sales_cents = EXCLUDED.gross_sales_cents,
        trans_count = EXCLUDED.trans_count,
        guest_count = EXCLUDED.guest_count,
        item_count = EXCLUDED.item_count,
        check_avg_cents = EXCLUDED.check_avg_cents,
        ideal_minutes = EXCLUDED.ideal_minutes,
        ideal_hours = EXCLUDED.ideal_hours,
        splh = EXCLUDED.splh,
        scraped_at = EXCLUDED.scraped_at,
        no_data = EXCLUDED.no_data,
        source = EXCLUDED.source,
        raw_payload = EXCLUDED.raw_payload,
        updated_at = now()
      WHERE public.plum_hourly_store_labor.no_data = true
         OR EXCLUDED.no_data = false
    """
    affected = 0
    with psycopg2.connect(connection_url) as connection:
        with connection.cursor() as cursor:
            for offset in range(0, len(rows), 1000):
                execute_values(
                    cursor,
                    statement,
                    rows[offset : offset + 1000],
                    page_size=1000,
                )
                affected += max(cursor.rowcount, 0)
    return affected


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", default="2026-01-01")
    parser.add_argument("--end", required=True)
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    parser.add_argument(
        "--env-file",
        type=Path,
        required=True,
        help="Explicit database env file (use gcp-backend/staging.env for staging)",
    )
    parser.add_argument("--raw-root", type=Path, action="append", default=[])
    parser.add_argument("--skip-hourly", action="store_true")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    start_date = parse_date(args.start)
    end_date = parse_date(args.end)
    if end_date < start_date:
        raise SystemExit("--end must be on or after --start")

    connection_url = load_database_url(args.env_file)
    store_ids = load_enabled_stores(connection_url)
    variants = load_site_variants(args.inventory, set(store_ids))
    variants_by_sspk = {
        variant.sspk: variant
        for store_variants in variants.values()
        for variant in store_variants
    }
    missing_mappings = sorted(set(store_ids) - set(variants), key=int)
    if missing_mappings:
        raise SystemExit(f"missing Dunn site mappings: {missing_mappings}")

    raw_roots = args.raw_root or list(DEFAULT_RAW_ROOTS)
    archive_paths = newest_archive_files(raw_roots)
    archives, archive_errors = load_archives(archive_paths, variants_by_sspk)
    daily_rows, selected, site_conflicts = choose_daily_values(
        archives,
        store_ids,
        start_date,
        end_date,
    )
    daily_by_key = {
        (row.store_key, row.business_date): row for row in daily_rows
    }
    hourly_rows = (
        []
        if args.skip_hourly
        else build_hourly_values(
            archives,
            selected,
            store_ids,
            daily_by_key,
            start_date,
            end_date,
        )
    )

    dates = {row.business_date for row in daily_rows}
    stores_with_labor = {row.store_key for row in daily_rows if not row.no_data}
    monthly: dict[str, dict[str, Any]] = defaultdict(
        lambda: {
            "rows": 0,
            "rows_with_labor": 0,
            "labor_hours": Decimal(0),
            "labor_cost": Decimal(0),
        }
    )
    for row in daily_rows:
        bucket = monthly[row.business_date.strftime("%Y-%m")]
        bucket["rows"] += 1
        bucket["rows_with_labor"] += int(not row.no_data)
        bucket["labor_hours"] += row.labor_hours
        bucket["labor_cost"] += row.labor_cost
    monthly_summary = {
        month: {
            "rows": values["rows"],
            "rows_with_labor": values["rows_with_labor"],
            "labor_hours": str(values["labor_hours"].quantize(Decimal("0.01"))),
            "labor_cost": str(values["labor_cost"].quantize(Decimal("0.01"))),
        }
        for month, values in sorted(monthly.items())
    }
    print(
        json.dumps(
            {
                "mode": "apply" if args.apply else "dry_run",
                "range": [args.start, args.end],
                "configured_stores": len(store_ids),
                "mapped_site_variants": len(variants_by_sspk),
                "archive_files": len(archive_paths),
                "valid_archives": len(archives),
                "archive_errors": len(archive_errors),
                "daily_rows": len(daily_rows),
                "daily_date_range": (
                    [min(dates).isoformat(), max(dates).isoformat()]
                    if dates
                    else []
                ),
                "daily_rows_with_labor": sum(not row.no_data for row in daily_rows),
                "stores_with_labor": len(stores_with_labor),
                "cached_hourly_rows": len(hourly_rows),
                "cached_hourly_store_days": len(
                    {(row[1], row[2]) for row in hourly_rows}
                ),
                "site_conflicts_resolved": len(site_conflicts),
                "monthly": monthly_summary,
            },
            indent=2,
        )
    )
    for error in archive_errors[:10]:
        print(f"[archive-error] {error}")

    if not args.apply:
        print("[dry-run] no Neon rows were written; rerun with --apply")
        return

    daily_affected = upsert_daily(connection_url, daily_rows)
    hourly_affected = upsert_hourly(connection_url, hourly_rows)
    print(
        f"[applied] daily_rows_affected={daily_affected} "
        f"hourly_rows_affected={hourly_affected}"
    )


if __name__ == "__main__":
    main()
