"""Bounded, resumable catalogue publication inside the existing serving Lambda.

The injected Athena iterator must yield the single-statement snapshot produced by
``build_catalog_sync_query``. No receipt data is persisted. A completed source
store/day replaces its observations atomically; incomplete scopes retain their
old observations and gain confidently selected valid source names. Missing
source never deletes observations. Date revisions prevent overlapping invocations
from publishing stale extraction results or acknowledging somebody else's work.
"""

from __future__ import annotations

import datetime as dt
import json
import re
from dataclasses import dataclass
from typing import Callable, Iterable, Mapping

from catalog_queries import build_catalog_sync_query


BRANDS = frozenset(("dunn_brothers", "rusty_taco"))
ITEM_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}\Z", re.ASCII)
MIN_REMAINING_MS = 45_000
COMMIT_MARGIN_MS = 15_000


def _cleanup_connection(conn, operation, brand_key):
    """A broken socket must not hide the failure or prevent durable retry state."""
    try:
        getattr(conn, operation)()
    except Exception as error:
        print(json.dumps({"event": "item_catalog_cleanup_failed", "brand": brand_key,
                          "operation": operation, "errorType": type(error).__name__}))


def _require_time(remaining_ms, minimum):
    if remaining_ms is not None and remaining_ms() < minimum:
        raise TimeoutError("Catalogue transaction stopped before the Lambda deadline")


class _DeadlineCursor:
    """Bound each statement/lock wait and recheck the invocation deadline.

    SET LOCAL applies only to this transaction, including on pooled Neon
    connections. The remaining margin covers rollback/recording durable retry
    state. The connection factory separately needs a bounded socket timeout.
    """
    def __init__(self, cursor, remaining_ms):
        self.cursor, self.remaining_ms = cursor, remaining_ms

    def execute(self, sql, args=()):
        remaining = self.remaining_ms() if self.remaining_ms is not None else 600_000
        if remaining < COMMIT_MARGIN_MS:
            raise TimeoutError("Catalogue transaction stopped before the Lambda deadline")
        statement_ms = min(20_000, remaining - 10_000)
        self.cursor.execute(
            "SELECT set_config('statement_timeout',%s,true),set_config('lock_timeout',%s,true)",
            (str(statement_ms) + "ms", str(min(5000, statement_ms)) + "ms"),
        )
        return self.cursor.execute(sql, args)

    def __getattr__(self, name):
        return getattr(self.cursor, name)


class SourceDataError(ValueError):
    """A source row violated the bounded extraction contract."""


@dataclass(frozen=True)
class Window:
    start: dt.date
    end: dt.date
    revisions: dict[str, int]


def _date(value) -> dt.date:
    if isinstance(value, dt.datetime):
        raise ValueError("A business date must not include a time")
    if isinstance(value, dt.date):
        return value
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Dates must use YYYY-MM-DD")
    return dt.date.fromisoformat(value)


def _dates(start: dt.date, end: dt.date):
    for offset in range((end - start).days + 1):
        yield start + dt.timedelta(days=offset)


def _pending(value) -> dict[str, int]:
    value = json.loads(value) if isinstance(value, str) else value
    if not isinstance(value, dict):
        raise ValueError("Invalid pending catalogue state")
    result = {}
    for date, revision in value.items():
        _date(date)
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            raise ValueError("Invalid pending catalogue revision")
        result[date] = revision
    return result


def _next_window(pending: Mapping[str, int], attempted: set[str], max_days: int):
    dates = sorted(_date(day) for day in pending if day not in attempted)
    if not dates:
        return None
    start = end = dates[0]
    selected = {start.isoformat(): pending[start.isoformat()]}
    for day in dates[1:]:
        if (day - start).days >= max_days:
            break
        selected[day.isoformat()] = pending[day.isoformat()]
        end = day
    return Window(start, end, selected)


def _read_state(cursor, brand_key, *, lock=False):
    cursor.execute(
        "SELECT revision,pending_dates,window_start,window_end,last_success_at "
        "FROM serving.item_catalog_sync_state WHERE brand_key=%s"
        + (" FOR UPDATE" if lock else ""),
        (brand_key,),
    )
    row = cursor.fetchone()
    if row is None:
        raise RuntimeError("Catalogue migration has not been applied")
    return {
        "revision": row[0], "pending": _pending(row[1]),
        "window_start": row[2], "window_end": row[3], "last_success_at": row[4],
    }


def _registered_stores(cursor, brand_key):
    cursor.execute(
        "SELECT id,store_key FROM public.stores WHERE brand_key=%s ORDER BY id",
        (brand_key,),
    )
    stores = {}
    for internal_id, store_key in cursor.fetchall():
        if not re.fullmatch(r"[0-9]+", str(store_key)):
            continue
        number = int(store_key)
        if number in stores and stores[number] != internal_id:
            raise RuntimeError("Ambiguous numeric store keys for catalogue")
        stores[number] = int(internal_id)
    if not stores:
        raise RuntimeError("No registered numeric stores for catalogue brand")
    return stores


def _register(conn_factory, brand_key, start, end, register_request, remaining_ms):
    _require_time(remaining_ms, COMMIT_MARGIN_MS)
    conn = conn_factory()
    try:
        cursor = _DeadlineCursor(conn.cursor(), remaining_ms)
        stores = _registered_stores(cursor, brand_key)
        state = _read_state(cursor, brand_key, lock=True)
        revision = state["revision"] + int(register_request)
        pending = state["pending"]
        if register_request:
            pending.update((day.isoformat(), revision) for day in _dates(start, end))
        # Before first publication these bounds describe the entire bootstrap.
        # Afterwards they describe successful coverage, not requested work.
        window_start, window_end = state["window_start"], state["window_end"]
        if state["last_success_at"] is None and register_request:
            window_start = min(start, window_start or start)
            window_end = max(end, window_end or end)
        cursor.execute(
            "UPDATE serving.item_catalog_sync_state SET revision=%s,pending_dates=%s::jsonb,"
            "window_start=%s,window_end=%s,last_attempt_at=clock_timestamp(),updated_at=clock_timestamp() "
            "WHERE brand_key=%s",
            (revision, json.dumps(pending), window_start, window_end, brand_key),
        )
        _require_time(remaining_ms, COMMIT_MARGIN_MS)
        conn.commit()
        return stores, pending
    except Exception:
        _cleanup_connection(conn, "rollback", brand_key)
        raise
    finally:
        _cleanup_connection(conn, "close", brand_key)


def _scope(row, brand_key, stores, window):
    if row.get("brand_key") != brand_key:
        raise SourceDataError("Unexpected brand in catalogue source")
    try:
        raw_store = str(row["store_id"])
        if not re.fullmatch(r"[0-9]+", raw_store):
            raise ValueError()
        store_id = stores[int(raw_store)]
        day = _date(row["business_date"])
    except (KeyError, TypeError, ValueError) as exc:
        raise SourceDataError("Unexpected store or business date in catalogue source") from exc
    if not window.start <= day <= window.end:
        raise SourceDataError("Catalogue source escaped its requested window")
    return store_id, day


def _complete_coverage(row):
    try:
        counts = [row[name] for name in ("check_count", "item_check_count", "invalid_item_count")]
        if any(isinstance(value, bool) or not re.fullmatch(r"[0-9]+", str(value)) for value in counts):
            return False
        checks, covered, invalid = map(int, counts)
        return checks > 0 and checks == covered and invalid == 0
    except (KeyError, TypeError, ValueError):
        return False


def _insert_batch(cursor, batch):
    if not batch:
        return
    cursor.execute(
        "INSERT INTO catalog_stage(store_id,business_date,pos_item_id,exact_name) "
        "SELECT store_id,business_date,pos_item_id,exact_name "
        "FROM jsonb_to_recordset(%s::jsonb) AS x("
        "store_id bigint,business_date date,pos_item_id text,exact_name text) "
        "ON CONFLICT DO NOTHING",
        (json.dumps(batch, ensure_ascii=False),),
    )


def _stage(cursor, rows, brand_key, stores, window, batch_size):
    cursor.execute(
        "CREATE TEMP TABLE catalog_stage("
        "store_id bigint NOT NULL,business_date date NOT NULL,pos_item_id text COLLATE \"C\" NOT NULL,"
        "exact_name text COLLATE \"C\" NOT NULL,"
        "PRIMARY KEY(store_id,business_date,pos_item_id,exact_name)) ON COMMIT DROP"
    )
    coverage, invalid_scopes, batch = {}, set(), []
    row_count = 0
    for row in rows:
        scope = _scope(row, brand_key, stores, window)
        if row.get("row_type") == "coverage":
            if scope in coverage:
                raise SourceDataError("Duplicate source readiness scope")
            coverage[scope] = _complete_coverage(row)
        elif row.get("row_type") == "item":
            item_id, name = row.get("item_id"), row.get("item_name")
            if (not isinstance(item_id, str) or not ITEM_ID.fullmatch(item_id)
                    or not isinstance(name, str) or not 1 <= len(name) <= 300
                    or not name.strip() or "\x00" in name):
                invalid_scopes.add(scope)
                continue
            batch.append({
                "store_id": scope[0], "business_date": scope[1].isoformat(),
                "pos_item_id": item_id, "exact_name": name,
            })
            row_count += 1
            if len(batch) >= batch_size:
                _insert_batch(cursor, batch)
                batch.clear()
        else:
            raise SourceDataError("Unknown catalogue source row type")
    _insert_batch(cursor, batch)
    cursor.execute("SELECT DISTINCT store_id,business_date FROM catalog_stage")
    item_scopes = {tuple(row) for row in cursor.fetchall()}
    invalid_scopes.update(item_scopes.difference(coverage))
    complete = {scope for scope, ready in coverage.items() if ready}.difference(invalid_scopes)
    incomplete = (set(coverage) | item_scopes | invalid_scopes).difference(complete)
    return complete, incomplete, row_count


def _replace_scopes(cursor, brand_key, scopes, replacement_scopes):
    """Replacement plus aggregates occur in the caller's single transaction."""
    cursor.execute(
        "CREATE TEMP TABLE catalog_publish_scopes("
        "store_id bigint NOT NULL,business_date date NOT NULL,replace_existing boolean NOT NULL,"
        "PRIMARY KEY(store_id,business_date)) ON COMMIT DROP"
    )
    cursor.execute(
        "INSERT INTO catalog_publish_scopes SELECT store_id,business_date,replace_existing "
        "FROM jsonb_to_recordset(%s::jsonb) AS x(store_id bigint,business_date date,replace_existing boolean)",
        (json.dumps([{"store_id": store, "business_date": day.isoformat(),
                      "replace_existing": (store, day) in replacement_scopes} for store, day in sorted(scopes)]),),
    )
    cursor.execute("CREATE TEMP TABLE catalog_affected(catalog_id bigint PRIMARY KEY) ON COMMIT DROP")
    cursor.execute(
        "INSERT INTO catalog_affected SELECT DISTINCT c.id "
        "FROM serving.item_catalog c JOIN serving.item_catalog_observations o ON o.catalog_id=c.id "
        "JOIN catalog_publish_scopes p ON p.store_id=c.store_id AND p.business_date=o.business_date "
        "WHERE c.brand_key=%s AND p.replace_existing",
        (brand_key,),
    )
    cursor.execute(
        "INSERT INTO serving.item_catalog(brand_key,store_id,pos_item_id,exact_name) "
        "SELECT DISTINCT %s,s.store_id,s.pos_item_id,s.exact_name FROM catalog_stage s "
        "JOIN catalog_publish_scopes p USING(store_id,business_date) "
        "ON CONFLICT(brand_key,store_id,pos_item_id,exact_name) DO NOTHING",
        (brand_key,),
    )
    cursor.execute(
        "INSERT INTO catalog_affected SELECT DISTINCT c.id FROM serving.item_catalog c "
        "JOIN catalog_stage s ON c.store_id=s.store_id AND c.pos_item_id=s.pos_item_id AND c.exact_name=s.exact_name "
        "JOIN catalog_publish_scopes p ON p.store_id=s.store_id AND p.business_date=s.business_date "
        "WHERE c.brand_key=%s ON CONFLICT DO NOTHING",
        (brand_key,),
    )
    cursor.execute(
        "DELETE FROM serving.item_catalog_observations o USING serving.item_catalog c,catalog_publish_scopes p "
        "WHERE o.catalog_id=c.id AND c.brand_key=%s AND p.store_id=c.store_id AND p.business_date=o.business_date "
        "AND p.replace_existing",
        (brand_key,),
    )
    cursor.execute(
        "INSERT INTO serving.item_catalog_observations(catalog_id,business_date) "
        "SELECT c.id,s.business_date FROM catalog_stage s "
        "JOIN serving.item_catalog c ON c.brand_key=%s AND c.store_id=s.store_id "
        "AND c.pos_item_id=s.pos_item_id AND c.exact_name=s.exact_name "
        "JOIN catalog_publish_scopes p ON p.store_id=s.store_id AND p.business_date=s.business_date "
        "ON CONFLICT DO NOTHING",
        (brand_key,),
    )
    cursor.execute(
        "UPDATE serving.item_catalog c SET first_seen=a.first_seen,last_seen=a.last_seen,"
        "observed_days=a.observed_days,updated_at=clock_timestamp() FROM ("
        "SELECT x.catalog_id,min(o.business_date) AS first_seen,max(o.business_date) AS last_seen,"
        "count(o.business_date)::integer AS observed_days FROM catalog_affected x "
        "LEFT JOIN serving.item_catalog_observations o ON o.catalog_id=x.catalog_id GROUP BY x.catalog_id"
        ") a WHERE c.id=a.catalog_id"
    )


def _publish(cursor, brand_key, window, complete, incomplete):
    state = _read_state(cursor, brand_key, lock=True)
    pending = state["pending"]
    matching = {day for day, revision in window.revisions.items() if pending.get(day) == revision}
    if not matching:
        return {"pending": pending, "published_scopes": 0, "completed_dates": 0, "superseded_dates": len(window.revisions)}
    cursor.execute(
        "SELECT DISTINCT c.store_id,o.business_date FROM serving.item_catalog c "
        "JOIN serving.item_catalog_observations o ON o.catalog_id=c.id "
        "WHERE c.brand_key=%s AND o.business_date BETWEEN %s AND %s",
        (brand_key, window.start, window.end),
    )
    existing = {tuple(row) for row in cursor.fetchall()}
    # Missing source for an already published scope is unknown, never a delete.
    incomplete = incomplete | existing.difference(complete)
    replacement_scopes = {scope for scope in complete if scope[1].isoformat() in matching}
    cursor.execute("SELECT DISTINCT store_id,business_date FROM catalog_stage")
    staged_scopes = {tuple(row) for row in cursor.fetchall()}
    additive_scopes = {scope for scope in staged_scopes.difference(complete) if scope[1].isoformat() in matching}
    publish_scopes = replacement_scopes | additive_scopes
    incomplete_dates = {day.isoformat() for _, day in incomplete} & matching
    warning_scopes = {scope for scope in incomplete if scope[1].isoformat() in matching}
    # An extracted date has been processed even when the underlying POS feed
    # is partial. Keeping those historical dates pending forever would rescan
    # the same incomplete history each day and starve fresh catalogue updates.
    # Only complete scopes can remove observations; partial scopes add safely
    # selected names. Source adapters must omit ambiguous/blocked item rows.
    completed_dates = matching
    if publish_scopes:
        _replace_scopes(cursor, brand_key, publish_scopes, replacement_scopes)
    for day in completed_dates:
        del pending[day]
    window_start, window_end = state["window_start"], state["window_end"]
    if completed_dates and state["last_success_at"] is not None:
        window_start = min(window_start, _date(min(completed_dates)))
        window_end = max(window_end, _date(max(completed_dates)))
    initialized = state["last_success_at"] is not None
    record_success = (initialized and bool(publish_scopes or completed_dates)) or not pending
    cursor.execute(
        "UPDATE serving.item_catalog_sync_state SET pending_dates=%s::jsonb,window_start=%s,window_end=%s,"
        "last_success_at=CASE WHEN %s THEN clock_timestamp() ELSE last_success_at END,"
        "last_error=CASE WHEN %s THEN NULL ELSE last_error END,"
        "updated_at=clock_timestamp() WHERE brand_key=%s",
        (json.dumps(pending), window_start, window_end, record_success, not pending, brand_key),
    )
    return {
        "pending": pending, "published_scopes": len(publish_scopes),
        "completed_dates": len(completed_dates), "incomplete_dates": len(incomplete_dates),
        "coverage_warning_scopes": len(warning_scopes), "additive_scopes": len(additive_scopes),
        "superseded_dates": len(window.revisions) - len(matching),
    }


def _record_error(conn_factory, brand_key, window, exc, remaining_ms):
    # SDK/driver exception messages can contain connection strings or query
    # content. Store only our controlled messages and exception class names.
    detail = str(exc) if isinstance(exc, SourceDataError) else type(exc).__name__
    message = f"Catalogue extraction/publication failed for {window.start}..{window.end}: {detail}"
    _require_time(remaining_ms, COMMIT_MARGIN_MS)
    conn = conn_factory()
    try:
        cursor = _DeadlineCursor(conn.cursor(), remaining_ms)
        state = _read_state(cursor, brand_key, lock=True)
        if any(state["pending"].get(day) == revision for day, revision in window.revisions.items()):
            cursor.execute(
                "UPDATE serving.item_catalog_sync_state SET last_error=%s,updated_at=clock_timestamp() WHERE brand_key=%s",
                (message[:500], brand_key),
            )
        _require_time(remaining_ms, COMMIT_MARGIN_MS)
        conn.commit()
        return state["pending"]
    except Exception:
        _cleanup_connection(conn, "rollback", brand_key)
        raise
    finally:
        _cleanup_connection(conn, "close", brand_key)


def sync_catalog(
    conn_factory: Callable,
    stream_query_rows: Callable[[str, str], Iterable[dict]],
    brand_key: str,
    start_date,
    end_date,
    source_through_date,
    remaining_ms_callable: Callable[[], int] | None = None,
    *,
    max_window_days: int = 35,
    batch_size: int = 500,
    register_request: bool = True,
):
    """Register requested dates and attempt each pending date once per invocation.

    Pass the full desired initial range on the first call. Subsequent calls may
    register just the normal lookback, or pass register_request=False to resume
    only previously registered work. Unfinished bootstrap windows remain in
    PostgreSQL. A context deadline stops launching new queries; the injected
    Athena runner must independently honor that same deadline and cancel timed
    out queries. Extraction exceptions retain work for the next scheduled run.
    """
    if brand_key not in BRANDS:
        raise ValueError("Unsupported catalogue brand")
    start, end, through = map(_date, (start_date, end_date, source_through_date))
    if start > end or through < end:
        raise ValueError("Invalid catalogue date range/source cutoff")
    if not 1 <= max_window_days <= 35 or not 1 <= batch_size <= 2000:
        raise ValueError("Catalogue windows/batches exceed bounded limits")
    if not isinstance(register_request, bool):
        raise ValueError("register_request must be boolean")
    stores, pending = _register(conn_factory, brand_key, start, end, register_request, remaining_ms_callable)
    attempted = set()
    stats = {"brand": brand_key, "windows": 0, "source_rows": 0, "published_scopes": 0,
             "completed_dates": 0, "incomplete_dates": 0, "superseded_dates": 0,
             "coverage_warning_scopes": 0, "additive_scopes": 0,
             "failed_windows": 0, "deferred": False}
    while window := _next_window(pending, attempted, max_window_days):
        if remaining_ms_callable is not None and remaining_ms_callable() < MIN_REMAINING_MS:
            stats["deferred"] = True
            break
        attempted.update(window.revisions)
        stats["windows"] += 1
        conn = None
        try:
            sql = build_catalog_sync_query(
                brand_key, window.start.isoformat(), window.end.isoformat(),
                max(through, window.end).isoformat(), sorted(stores),
            )
            rows = stream_query_rows(sql, f"catalog:{brand_key}:{window.start}:{window.end}")
            conn = conn_factory()
            cursor = _DeadlineCursor(conn.cursor(), remaining_ms_callable)
            complete, incomplete, row_count = _stage(cursor, rows, brand_key, stores, window, batch_size)
            _require_time(remaining_ms_callable, MIN_REMAINING_MS)
            outcome = _publish(cursor, brand_key, window, complete, incomplete)
            _require_time(remaining_ms_callable, COMMIT_MARGIN_MS)
            conn.commit()
            if outcome.get("coverage_warning_scopes"):
                print(json.dumps({"event": "item_catalog_coverage_warning", "brand": brand_key,
                                  "startDate": window.start.isoformat(), "endDate": window.end.isoformat(),
                                  "scopeCount": outcome["coverage_warning_scopes"], "dateCount": outcome["incomplete_dates"],
                                  "oldObservationsRetained": True, "addedScopes": outcome["additive_scopes"]}))
            pending = outcome.pop("pending")
            stats["source_rows"] += row_count
            for key, count in outcome.items():
                stats[key] += count
        except Exception as exc:
            print(json.dumps({"event": "item_catalog_window_failed", "brand": brand_key,
                              "startDate": window.start.isoformat(), "endDate": window.end.isoformat(),
                              "errorType": type(exc).__name__}))
            if conn is not None:
                _cleanup_connection(conn, "rollback", brand_key)
                # Release the failed session before opening the independent
                # error-recording transaction, including any state-row lock.
                _cleanup_connection(conn, "close", brand_key)
                conn = None
            stats["failed_windows"] += 1
            if remaining_ms_callable is not None and remaining_ms_callable() < COMMIT_MARGIN_MS:
                # Registration committed before extraction. Even if there is
                # no time for an error annotation, its pending work is durable.
                stats["deferred"] = True
                break
            pending = _record_error(conn_factory, brand_key, window, exc, remaining_ms_callable)
        finally:
            if conn is not None:
                _cleanup_connection(conn, "close", brand_key)
    stats["pending_dates"] = len(pending)
    stats["complete"] = not pending
    stats["ok"] = not stats["failed_windows"]
    return stats
