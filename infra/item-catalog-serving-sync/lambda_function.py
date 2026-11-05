import os
import re
import json
import time
import datetime as dt
from typing import Dict, List, Any, Tuple

import boto3
import pg8000

import ssl
from urllib.parse import urlparse, parse_qs, unquote


# ---------- Config ----------
BRAND_KEY = os.getenv("RUSTY_BRAND_KEY", "rusty_taco")
ATHENA_TABLE = os.getenv(
    "RUSTY_ATHENA_TABLE",
    "gcp_bronze.rusty_checks_combined_latest_with_revcenter",
)
ATHENA_DATABASE = os.getenv("ATHENA_DATABASE", "gcp_bronze")
ATHENA_WORKGROUP = os.getenv("ATHENA_WORKGROUP", "primary")
ATHENA_OUTPUT = os.getenv("ATHENA_OUTPUT_LOCATION", "")
ATHENA_USE_MANAGED = os.getenv("ATHENA_USE_MANAGED_RESULTS", "true").lower() == "true"

DEFAULT_START_DATE = os.getenv("RUSTY_SERVING_START_DATE", "2024-01-01")
DEFAULT_DAYS_BACK = int(os.getenv("RUSTY_SERVING_DAYS_BACK", "7"))
CHUNK_SIZE = int(os.getenv("RUSTY_SERVING_CHUNK_SIZE", "5000"))
RUN_ANALYZE = os.getenv("RUSTY_RUN_ANALYZE", "false").lower() == "true"

ATHENA_TIMEOUT_SECONDS = int(os.getenv("ATHENA_TIMEOUT_SECONDS", "600"))
ATHENA_POLL_SECONDS = float(os.getenv("ATHENA_POLL_SECONDS", "1.0"))
ATHENA_PROGRESS_LOG_EVERY_SECONDS = float(
    os.getenv("ATHENA_PROGRESS_LOG_EVERY_SECONDS", "5")
)

DATABASE_URL = os.environ["DATABASE_URL"]  # required


# ---------- Helpers ----------


def connect_pg8000_from_url(url: str):
    u = urlparse(url)
    if u.scheme not in ("postgres", "postgresql"):
        raise ValueError("DATABASE_URL must start with postgres:// or postgresql://")

    qs = parse_qs(u.query)
    sslmode = (
        qs.get("sslmode", [os.getenv("PGSSLMODE", "require")])[0] or "require"
    ).lower()
    ssl_ctx = (
        ssl.create_default_context()
        if sslmode in ("require", "verify-ca", "verify-full")
        else None
    )

    return pg8000.connect(
        user=unquote(u.username or ""),
        password=unquote(u.password or ""),
        host=u.hostname or "",
        port=u.port or 5432,
        database=(u.path or "/")[1:],
        ssl_context=ssl_ctx,
    )


def is_ymd(s: str) -> bool:
    return bool(re.match(r"^\d{4}-\d{2}-\d{2}$", s))


def to_ymd(d: dt.date) -> str:
    return d.strftime("%Y-%m-%d")


def add_days(d: dt.date, n: int) -> dt.date:
    return d + dt.timedelta(days=n)


def yyyymm_range(start_date: str, end_date: str) -> List[str]:
    s = dt.datetime.strptime(start_date, "%Y-%m-%d").date()
    e = dt.datetime.strptime(end_date, "%Y-%m-%d").date()
    y, m = s.year, s.month
    out = []
    while (y < e.year) or (y == e.year and m <= e.month):
        out.append(f"{y}-{m:02d}")
        m += 1
        if m > 12:
            m = 1
            y += 1
    return out


def month_in_clause(start_date: str, end_date: str) -> str:
    return ",".join([f"'{m}'" for m in yyyymm_range(start_date, end_date)])


def to_int(v: Any) -> int:
    if v is None or v == "":
        return 0
    try:
        return int(float(v))
    except Exception:
        return 0


def bytes_to_mb(b: int) -> float:
    return round((b or 0) / (1024 * 1024), 2)


def chunk(arr: List[Dict[str, Any]], size: int):
    for i in range(0, len(arr), size):
        yield arr[i : i + size]


def resolve_range(event: Dict[str, Any]) -> Tuple[str, str]:
    start_date = event.get("startDate")
    end_date = event.get("endDate")
    full_backfill = bool(event.get("fullBackfill"))
    days_back = int(event.get("daysBack", DEFAULT_DAYS_BACK))

    if start_date and end_date:
        if not is_ymd(start_date) or not is_ymd(end_date):
            raise ValueError("startDate/endDate must be YYYY-MM-DD")
        return start_date, end_date

    if full_backfill:
        end = (
            end_date
            if end_date and is_ymd(end_date)
            else to_ymd(dt.datetime.utcnow().date())
        )
        start = start_date if start_date and is_ymd(start_date) else DEFAULT_START_DATE
        return start, end

    end = dt.datetime.utcnow().date()
    start = add_days(end, -(max(1, days_back) - 1))
    return to_ymd(start), to_ymd(end)


# ---------- Athena ----------


def run_athena_query(sql: str, label: str) -> Dict[str, Any]:
    athena = boto3.client("athena", region_name=os.getenv("AWS_REGION", "us-east-1"))

    start_args: Dict[str, Any] = {
        "QueryString": sql,
        "QueryExecutionContext": {"Database": ATHENA_DATABASE},
        "WorkGroup": ATHENA_WORKGROUP,
    }
    if not ATHENA_USE_MANAGED:
        if not ATHENA_OUTPUT:
            raise ValueError(
                "ATHENA_OUTPUT_LOCATION is required when ATHENA_USE_MANAGED_RESULTS=false"
            )
        start_args["ResultConfiguration"] = {"OutputLocation": ATHENA_OUTPUT}

    qid = athena.start_query_execution(**start_args)["QueryExecutionId"]

    deadline = time.time() + ATHENA_TIMEOUT_SECONDS
    state = None
    last_exec = None
    started = time.time()
    last_progress_log = 0.0

    while time.time() < deadline:
        time.sleep(ATHENA_POLL_SECONDS)
        q = athena.get_query_execution(QueryExecutionId=qid)
        last_exec = q
        qe = q.get("QueryExecution", {})
        state = qe.get("Status", {}).get("State")
        stats = qe.get("Statistics", {}) or {}

        now = time.time()
        if now - last_progress_log >= ATHENA_PROGRESS_LOG_EVERY_SECONDS:
            scanned = int(stats.get("DataScannedInBytes", 0) or 0)
            print(
                f"[athena:{label}] state={state} scanned_bytes={scanned} "
                f"scanned_mb={bytes_to_mb(scanned)} elapsed_ms={int((now - started) * 1000)}"
            )
            last_progress_log = now

        if state == "SUCCEEDED":
            break
        if state in ("FAILED", "CANCELLED"):
            reason = qe.get("Status", {}).get("StateChangeReason", "unknown")
            raise RuntimeError(f"Athena query {label} {state}: {reason}")

    if state != "SUCCEEDED":
        raise TimeoutError(
            f"Athena query {label} timed out after {ATHENA_TIMEOUT_SECONDS}s"
        )

    rows: List[Dict[str, str]] = []
    next_token = None
    is_first_page = True

    while True:
        kwargs: Dict[str, Any] = {"QueryExecutionId": qid}
        if next_token:
            kwargs["NextToken"] = next_token
        page = athena.get_query_results(**kwargs)

        result_set = page.get("ResultSet", {})
        cols = [
            c.get("Name", "")
            for c in result_set.get("ResultSetMetadata", {}).get("ColumnInfo", [])
        ]
        data_rows = result_set.get("Rows", [])

        start_idx = 1 if is_first_page else 0  # skip header row once
        for r in data_rows[start_idx:]:
            cells = r.get("Data", [])
            obj: Dict[str, Any] = {}
            for i, col in enumerate(cols):
                obj[col] = cells[i].get("VarCharValue") if i < len(cells) else None
            rows.append(obj)

        is_first_page = False
        next_token = page.get("NextToken")
        if not next_token:
            break

    final_stats = (last_exec or {}).get("QueryExecution", {}).get("Statistics", {}) or {}
    out_stats = {
        "queryExecutionId": qid,
        "dataScannedBytes": int(final_stats.get("DataScannedInBytes", 0) or 0),
        "engineExecutionTimeMs": int(
            final_stats.get("EngineExecutionTimeInMillis", 0) or 0
        ),
        "totalExecutionTimeMs": int(
            final_stats.get("TotalExecutionTimeInMillis", 0) or 0
        ),
        "queryQueueTimeMs": int(final_stats.get("QueryQueueTimeInMillis", 0) or 0),
        "serviceProcessingTimeMs": int(
            final_stats.get("ServiceProcessingTimeInMillis", 0) or 0
        ),
    }

    print(
        f"[athena:{label}] done rows={len(rows)} "
        f"scanned_mb={bytes_to_mb(out_stats['dataScannedBytes'])} "
        f"total_exec_ms={out_stats['totalExecutionTimeMs']}"
    )

    return {"rows": rows, "stats": out_stats}


# ---------- SQL builders ----------


def daily_sql(start_date: str, end_date: str) -> str:
    months = month_in_clause(start_date, end_date)
    return f"""
SELECT
  store_id_num,
  busi_date,
  COUNT(*)                           AS check_count,
  COALESCE(SUM(guest_count), 0)      AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)  AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)      AS taxes_cents,
  COALESCE(SUM(total_cents), 0)      AS total_cents,
  COALESCE(SUM(tips_cents), 0)       AS tips_cents,
  COALESCE(SUM(discounts_cents), 0)  AS discounts_cents
FROM {ATHENA_TABLE}
WHERE restaurant = '{BRAND_KEY}'
  AND yyyymm IN ({months})
  AND busi_date BETWEEN DATE '{start_date}' AND DATE '{end_date}'
GROUP BY store_id_num, busi_date
""".strip()


def channel_sql(start_date: str, end_date: str) -> str:
    months = month_in_clause(start_date, end_date)
    return f"""
SELECT
  store_id_num,
  busi_date,
  COALESCE(NULLIF(TRIM(order_type), ''), 'Unknown')    AS order_type,
  COALESCE(NULLIF(TRIM(rev_center_id), ''), 'Unknown') AS rev_center_id,
  COUNT(*)                           AS check_count,
  COALESCE(SUM(guest_count), 0)      AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)  AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)      AS taxes_cents,
  COALESCE(SUM(total_cents), 0)      AS total_cents,
  COALESCE(SUM(tips_cents), 0)       AS tips_cents,
  COALESCE(SUM(discounts_cents), 0)  AS discounts_cents
FROM {ATHENA_TABLE}
WHERE restaurant = '{BRAND_KEY}'
  AND yyyymm IN ({months})
  AND busi_date BETWEEN DATE '{start_date}' AND DATE '{end_date}'
GROUP BY
  store_id_num,
  busi_date,
  COALESCE(NULLIF(TRIM(order_type), ''), 'Unknown'),
  COALESCE(NULLIF(TRIM(rev_center_id), ''), 'Unknown')
""".strip()


def hourly_sql(start_date: str, end_date: str) -> str:
    months = month_in_clause(start_date, end_date)
    return f"""
SELECT
  store_id_num,
  busi_date,
  CAST(EXTRACT(HOUR FROM check_ts) AS integer) AS hour_of_day,
  COUNT(*)                           AS check_count,
  COALESCE(SUM(guest_count), 0)      AS guest_count,
  COALESCE(SUM(net_sales_cents), 0)  AS net_sales_cents,
  COALESCE(SUM(gross_sales_cents),0) AS gross_sales_cents,
  COALESCE(SUM(taxes_cents), 0)      AS taxes_cents,
  COALESCE(SUM(total_cents), 0)      AS total_cents,
  COALESCE(SUM(tips_cents), 0)       AS tips_cents,
  COALESCE(SUM(discounts_cents), 0)  AS discounts_cents
FROM {ATHENA_TABLE}
WHERE restaurant = '{BRAND_KEY}'
  AND yyyymm IN ({months})
  AND busi_date BETWEEN DATE '{start_date}' AND DATE '{end_date}'
  AND check_ts IS NOT NULL
GROUP BY store_id_num, busi_date, CAST(EXTRACT(HOUR FROM check_ts) AS integer)
""".strip()


# ---------- Upserts ----------


def upsert_comp_days(cur, start_date: str, end_date: str):
    cur.execute(
        """
INSERT INTO serving.store_comp_day (
  brand_key, store_id, business_date, is_comp, source, updated_at
)
SELECT
  s.brand_key,
  s.id,
  d.calendar_date,
  s.comp,
  'lambda_rusty_serving_sync_py',
  now()
FROM public.stores s
JOIN serving.dim_calendar_day d
  ON d.calendar_date BETWEEN %s::date AND %s::date
WHERE s.brand_key = %s
  AND s.is_active = true
ON CONFLICT (brand_key, store_id, business_date)
DO UPDATE SET
  is_comp = EXCLUDED.is_comp,
  source = EXCLUDED.source,
  updated_at = now()
""",
        (start_date, end_date, BRAND_KEY),
    )


def upsert_fact_store_day(cur, rows: List[Dict[str, Any]]):
    sql = """
WITH src AS (
  SELECT *
  FROM jsonb_to_recordset(%s::jsonb) AS x(
    store_id_num bigint,
    busi_date date,
    check_count bigint,
    guest_count bigint,
    net_sales_cents bigint,
    gross_sales_cents bigint,
    taxes_cents bigint,
    total_cents bigint,
    tips_cents bigint,
    discounts_cents bigint
  )
)
INSERT INTO serving.fact_store_day (
  brand_key, business_date, store_id, check_count, guest_count,
  net_sales_cents, gross_sales_cents, taxes_cents, discounts_cents, tips_cents, total_cents
)
SELECT
  %s::text,
  src.busi_date,
  s.id,
  src.check_count::int,
  src.guest_count::int,
  src.net_sales_cents,
  src.gross_sales_cents,
  src.taxes_cents,
  src.discounts_cents,
  src.tips_cents,
  src.total_cents
FROM src
JOIN public.stores s
  ON s.brand_key = %s
 AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') = src.store_id_num::text
ON CONFLICT (brand_key, business_date, store_id)
DO UPDATE SET
  check_count = EXCLUDED.check_count,
  guest_count = EXCLUDED.guest_count,
  net_sales_cents = EXCLUDED.net_sales_cents,
  gross_sales_cents = EXCLUDED.gross_sales_cents,
  taxes_cents = EXCLUDED.taxes_cents,
  discounts_cents = EXCLUDED.discounts_cents,
  tips_cents = EXCLUDED.tips_cents,
  total_cents = EXCLUDED.total_cents,
  loaded_at = now()
"""
    for b in chunk(rows, CHUNK_SIZE):
        cur.execute(sql, (json.dumps(b), BRAND_KEY, BRAND_KEY))


def upsert_fact_store_day_channel(cur, rows: List[Dict[str, Any]]):
    sql = """
WITH src AS (
  SELECT *
  FROM jsonb_to_recordset(%s::jsonb) AS x(
    store_id_num bigint,
    busi_date date,
    order_type text,
    rev_center_id text,
    check_count bigint,
    guest_count bigint,
    net_sales_cents bigint,
    gross_sales_cents bigint,
    taxes_cents bigint,
    total_cents bigint,
    tips_cents bigint,
    discounts_cents bigint
  )
)
INSERT INTO serving.fact_store_day_channel (
  brand_key, business_date, store_id, order_type, rev_center_id, check_count, guest_count,
  net_sales_cents, gross_sales_cents, taxes_cents, discounts_cents, tips_cents, total_cents
)
SELECT
  %s::text,
  src.busi_date,
  s.id,
  src.order_type,
  src.rev_center_id,
  src.check_count::int,
  src.guest_count::int,
  src.net_sales_cents,
  src.gross_sales_cents,
  src.taxes_cents,
  src.discounts_cents,
  src.tips_cents,
  src.total_cents
FROM src
JOIN public.stores s
  ON s.brand_key = %s
 AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') = src.store_id_num::text
ON CONFLICT (brand_key, business_date, store_id, order_type, rev_center_id)
DO UPDATE SET
  check_count = EXCLUDED.check_count,
  guest_count = EXCLUDED.guest_count,
  net_sales_cents = EXCLUDED.net_sales_cents,
  gross_sales_cents = EXCLUDED.gross_sales_cents,
  taxes_cents = EXCLUDED.taxes_cents,
  discounts_cents = EXCLUDED.discounts_cents,
  tips_cents = EXCLUDED.tips_cents,
  total_cents = EXCLUDED.total_cents,
  loaded_at = now()
"""
    for b in chunk(rows, CHUNK_SIZE):
        cur.execute(sql, (json.dumps(b), BRAND_KEY, BRAND_KEY))


def upsert_fact_store_hour(cur, rows: List[Dict[str, Any]]):
    sql = """
WITH src AS (
  SELECT *
  FROM jsonb_to_recordset(%s::jsonb) AS x(
    store_id_num bigint,
    busi_date date,
    hour_of_day smallint,
    check_count bigint,
    guest_count bigint,
    net_sales_cents bigint,
    gross_sales_cents bigint,
    taxes_cents bigint,
    total_cents bigint,
    tips_cents bigint,
    discounts_cents bigint
  )
)
INSERT INTO serving.fact_store_hour (
  brand_key, business_date, store_id, hour_of_day, check_count, guest_count,
  net_sales_cents, gross_sales_cents, taxes_cents, discounts_cents, tips_cents, total_cents
)
SELECT
  %s::text,
  src.busi_date,
  s.id,
  src.hour_of_day,
  src.check_count::int,
  src.guest_count::int,
  src.net_sales_cents,
  src.gross_sales_cents,
  src.taxes_cents,
  src.discounts_cents,
  src.tips_cents,
  src.total_cents
FROM src
JOIN public.stores s
  ON s.brand_key = %s
 AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0') = src.store_id_num::text
WHERE src.hour_of_day BETWEEN 0 AND 23
ON CONFLICT (brand_key, business_date, store_id, hour_of_day)
DO UPDATE SET
  check_count = EXCLUDED.check_count,
  guest_count = EXCLUDED.guest_count,
  net_sales_cents = EXCLUDED.net_sales_cents,
  gross_sales_cents = EXCLUDED.gross_sales_cents,
  taxes_cents = EXCLUDED.taxes_cents,
  discounts_cents = EXCLUDED.discounts_cents,
  tips_cents = EXCLUDED.tips_cents,
  total_cents = EXCLUDED.total_cents,
  loaded_at = now()
"""
    for b in chunk(rows, CHUNK_SIZE):
        cur.execute(sql, (json.dumps(b), BRAND_KEY, BRAND_KEY))


def parse_rows(raw: List[Dict[str, Any]], mode: str) -> List[Dict[str, Any]]:
    out = []
    for r in raw:
        base = {
            "store_id_num": to_int(r.get("store_id_num")),
            "busi_date": r.get("busi_date"),
            "check_count": to_int(r.get("check_count")),
            "guest_count": to_int(r.get("guest_count")),
            "net_sales_cents": to_int(r.get("net_sales_cents")),
            "gross_sales_cents": to_int(r.get("gross_sales_cents")),
            "taxes_cents": to_int(r.get("taxes_cents")),
            "total_cents": to_int(r.get("total_cents")),
            "tips_cents": to_int(r.get("tips_cents")),
            "discounts_cents": to_int(r.get("discounts_cents")),
        }
        if mode == "channel":
            order_type = str(r.get("order_type") or "").strip()
            rev_center_id = str(r.get("rev_center_id") or "").strip()
            base["order_type"] = order_type or "Unknown"
            base["rev_center_id"] = rev_center_id or "Unknown"
        if mode == "hour":
            base["hour_of_day"] = to_int(r.get("hour_of_day"))
        out.append(base)
    return out


def sync_existing_sales(event, context):
    event = event or {}
    started = time.time()

    start_date, end_date = resolve_range(event)

    print(f"[rustyServingSync] start start_date={start_date} end_date={end_date}")

    day_res = run_athena_query(daily_sql(start_date, end_date), "daily")
    channel_res = run_athena_query(channel_sql(start_date, end_date), "channel")
    hour_res = run_athena_query(hourly_sql(start_date, end_date), "hourly")

    day_rows = parse_rows(day_res["rows"], "day")
    channel_rows = parse_rows(channel_res["rows"], "channel")
    hour_rows = parse_rows(hour_res["rows"], "hour")

    conn = connect_pg8000_from_url(DATABASE_URL)
    try:
        cur = conn.cursor()
        upsert_comp_days(cur, start_date, end_date)
        upsert_fact_store_day(cur, day_rows)
        upsert_fact_store_day_channel(cur, channel_rows)
        upsert_fact_store_hour(cur, hour_rows)
        if RUN_ANALYZE:
            cur.execute("ANALYZE serving.fact_store_day")
            cur.execute("ANALYZE serving.fact_store_day_channel")
            cur.execute("ANALYZE serving.fact_store_hour")
            cur.execute("ANALYZE serving.store_comp_day")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    athena_totals = {
        "dataScannedBytes": (
            day_res["stats"]["dataScannedBytes"]
            + channel_res["stats"]["dataScannedBytes"]
            + hour_res["stats"]["dataScannedBytes"]
        ),
        "totalExecutionTimeMs": (
            day_res["stats"]["totalExecutionTimeMs"]
            + channel_res["stats"]["totalExecutionTimeMs"]
            + hour_res["stats"]["totalExecutionTimeMs"]
        ),
    }

    print(
        f"[rustyServingSync] athena_total_scanned_mb={bytes_to_mb(athena_totals['dataScannedBytes'])} "
        f"athena_total_exec_ms={athena_totals['totalExecutionTimeMs']}"
    )

    result = {
        "ok": True,
        "brand": BRAND_KEY,
        "startDate": start_date,
        "endDate": end_date,
        "counts": {
            "fact_store_day": len(day_rows),
            "fact_store_day_channel": len(channel_rows),
            "fact_store_hour": len(hour_rows),
        },
        "athena": {
            "daily": day_res["stats"],
            "channel": channel_res["stats"],
            "hourly": hour_res["stats"],
            "totals": athena_totals,
        },
        "durationMs": int((time.time() - started) * 1000),
    }

    print(f"[rustyServingSync] done duration_ms={result['durationMs']}")
    return result


# The existing scheduled serving job also maintains the search catalogue.
# Keep all source sales SQL and DB writes above unchanged.
def connect_catalog_from_url(url: str):
    u = urlparse(url)
    if u.scheme not in ("postgres", "postgresql"):
        raise ValueError("DATABASE_URL must start with postgres:// or postgresql://")

    qs = parse_qs(u.query)
    sslmode = (
        qs.get("sslmode", [os.getenv("PGSSLMODE", "require")])[0] or "require"
    ).lower()
    ssl_ctx = (
        ssl.create_default_context()
        if sslmode in ("require", "verify-ca", "verify-full")
        else None
    )

    return pg8000.connect(
        user=unquote(u.username or ""),
        password=unquote(u.password or ""),
        host=u.hostname or "",
        port=u.port or 5432,
        database=(u.path or "/")[1:],
        ssl_context=ssl_ctx,
        # The server permits statements up to 20 seconds. A shorter socket
        # timeout aborts valid publication work before that server deadline,
        # leaving a timed-out socket that cannot even process ROLLBACK.
        timeout=30,
    )


def lambda_handler(event, context):
    event = event or {}
    if not isinstance(event, dict):
        raise ValueError("event must be an object")
    if not isinstance(event.get("catalogOnly", False), bool):
        raise ValueError("catalogOnly must be a boolean")
    if event.get("catalogOnly"):
        from catalog_runtime import run_catalogs
        return run_catalogs(event, context, connect_catalog_from_url, DATABASE_URL)
    result = sync_existing_sales(event, context)
    try:
        from catalog_runtime import run_catalogs
        result["itemCatalog"] = run_catalogs(event, context, connect_catalog_from_url, DATABASE_URL)
    except Exception as error:
        # Sales have already committed. Keep catalogue retries independent of sales.
        print(json.dumps({"event": "item_catalog_failed", "errorType": type(error).__name__}))
        result["itemCatalog"] = {"ok": False, "errorType": type(error).__name__}
    return result
