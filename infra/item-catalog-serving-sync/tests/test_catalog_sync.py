"""Unit tests plus opt-in real PostgreSQL transaction/concurrency verification.

The integration suite creates and removes its own isolated schema. Run it only
against the preview database with ITEM_CATALOG_TEST_DATABASE_URL set privately;
no existing serving/public tables are modified. A Python pg8000 install is needed.
"""

import datetime as dt
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import catalog_sync as sync


BRAND = "rusty_taco"
D1 = "2026-10-01"
D2 = "2026-10-02"
D3 = "2026-10-03"


def coverage(day=D1, store="536", *, checks=1, covered=1, invalid=0):
    return {"row_type": "coverage", "brand_key": BRAND, "store_id": store,
            "business_date": day, "item_id": None, "item_name": None,
            "check_count": str(checks), "item_check_count": str(covered),
            "invalid_item_count": str(invalid)}


def item(day=D1, store="536", item_id="100", name="Taco"):
    return {"row_type": "item", "brand_key": BRAND, "store_id": store,
            "business_date": day, "item_id": item_id, "item_name": name,
            "check_count": None, "item_check_count": None, "invalid_item_count": None}


class UnitTests(unittest.TestCase):
    def test_calendar_validation_rejects_non_date_and_invalid_ranges(self):
        for value in ("2026-2-1", "2026-02-30", "2026-01-01T00:00:00", dt.datetime.now()):
            with self.subTest(value=value), self.assertRaises(ValueError):
                sync._date(value)
        for pending in ({D1: 0}, {D1: True}, {D1: "1"}, []):
            with self.subTest(pending=pending), self.assertRaises(ValueError):
                sync._pending(pending)

    def test_pending_windows_are_bounded_and_not_retried_in_same_run(self):
        pending = {D1: 1, D2: 2, D3: 2, "2026-10-05": 3}
        first = sync._next_window(pending, set(), 2)
        self.assertEqual(first.revisions, {D1: 1, D2: 2})
        second = sync._next_window(pending, set(first.revisions), 2)
        self.assertEqual(second.revisions, {D3: 2})
        third = sync._next_window(pending, {D1, D2, D3}, 2)
        self.assertEqual(third.revisions, {"2026-10-05": 3})

    def test_sparse_pending_dates_share_one_bounded_query_without_claiming_holes(self):
        pending = {D1: 7, D3: 9, "2026-11-05": 10}
        window = sync._next_window(pending, set(), 35)
        self.assertEqual((window.start, window.end), (sync._date(D1), sync._date(D3)))
        self.assertEqual(window.revisions, {D1: 7, D3: 9})

    def test_coverage_fails_closed_for_missing_or_invalid_counts(self):
        self.assertTrue(sync._complete_coverage(coverage()))
        for row in (coverage(checks=0, covered=0), coverage(covered=0),
                    coverage(invalid=1), coverage(covered=2),
                    {"check_count": "1", "item_check_count": "1"},
                    coverage(checks=True), coverage(checks="1.0")):
            with self.subTest(row=row):
                self.assertFalse(sync._complete_coverage(row))

    def test_source_scope_cannot_escape_brand_registered_stores_or_dates(self):
        window = sync.Window(sync._date(D1), sync._date(D2), {D1: 1, D2: 1})
        self.assertEqual(sync._scope(item(), BRAND, {536: 12}, window), (12, sync._date(D1)))
        for values in ({"brand_key": "dunn_brothers"}, {"store_id": "999"},
                       {"store_id": "536.0"}, {"business_date": D3}):
            with self.subTest(values=values), self.assertRaises(sync.SourceDataError):
                sync._scope({**item(), **values}, BRAND, {536: 12}, window)

    def test_stage_batches_rows_and_preserves_exact_names(self):
        class Cursor:
            def __init__(self):
                self.batches = []
            def execute(self, sql, args=()):
                if "INSERT INTO catalog_stage" in sql:
                    self.batches.append(json.loads(args[0]))
            def fetchall(self):
                return [[12, sync._date(D1)]]
        cursor = Cursor()
        rows = [coverage(), *(item(item_id=str(i), name=" Taco ") for i in range(5))]
        ready, incomplete, count = sync._stage(
            cursor, iter(rows), BRAND, {536: 12},
            sync.Window(sync._date(D1), sync._date(D1), {D1: 1}), 2,
        )
        self.assertEqual([len(batch) for batch in cursor.batches], [2, 2, 1])
        self.assertEqual(cursor.batches[0][0]["exact_name"], " Taco ")
        self.assertEqual(ready, {(12, sync._date(D1))})
        self.assertFalse(incomplete)
        self.assertEqual(count, 5)

    def test_invalid_identity_or_missing_coverage_preserves_scope(self):
        class Cursor:
            def execute(self, sql, args=()):
                pass
            def fetchall(self):
                return [[12, sync._date(D1)]]
        window = sync.Window(sync._date(D1), sync._date(D1), {D1: 1})
        for rows in ([coverage(), item(item_id="bad id")], [item()],
                     [coverage(), item(name="\x00bad")]):
            ready, incomplete, _ = sync._stage(Cursor(), rows, BRAND, {536: 12}, window, 2)
            self.assertFalse(ready)
            self.assertEqual(incomplete, {(12, sync._date(D1))})

    def test_deadline_bounds_each_statement_and_lock_wait(self):
        cursor = Mock()
        bounded = sync._DeadlineCursor(cursor, lambda: 19000)
        bounded.execute("SELECT 1")
        self.assertEqual(cursor.execute.call_args_list[0].args[1], ("9000ms", "5000ms"))
        self.assertEqual(cursor.execute.call_args_list[1].args, ("SELECT 1", ()))
        cursor.reset_mock()
        with self.assertRaises(TimeoutError):
            sync._DeadlineCursor(cursor, lambda: 14000).execute("DELETE FROM target")
        cursor.execute.assert_not_called()

    def test_insufficient_time_after_staging_rolls_back_before_publication(self):
        conn, remaining = Mock(), [90000]
        def stage(*args):
            remaining[0] = 44000
            return {(12, sync._date(D1))}, set(), 1
        with patch.object(sync, "_register", return_value=({536: 12}, {D1: 1})), \
                patch.object(sync, "build_catalog_sync_query", return_value="SELECT 1"), \
                patch.object(sync, "_stage", side_effect=stage), \
                patch.object(sync, "_publish") as publish, \
                patch.object(sync, "_record_error", return_value={D1: 1}):
            result = sync.sync_catalog(lambda: conn, lambda *args: iter(()), BRAND, D1, D1, D1,
                                       remaining_ms_callable=lambda: remaining[0])
        publish.assert_not_called()
        conn.commit.assert_not_called()
        conn.rollback.assert_called_once()
        self.assertEqual(result["pending_dates"], 1)

    def test_insufficient_time_after_publication_rolls_back_before_commit(self):
        conn, remaining = Mock(), [90000]
        def publish(*args):
            remaining[0] = 14000
            return {"pending": {}, "published_scopes": 1}
        with patch.object(sync, "_register", return_value=({536: 12}, {D1: 1})), \
                patch.object(sync, "build_catalog_sync_query", return_value="SELECT 1"), \
                patch.object(sync, "_stage", return_value=(set(), set(), 0)), \
                patch.object(sync, "_publish", side_effect=publish), \
                patch.object(sync, "_record_error") as error:
            result = sync.sync_catalog(lambda: conn, lambda *args: iter(()), BRAND, D1, D1, D1,
                                       remaining_ms_callable=lambda: remaining[0])
        conn.commit.assert_not_called()
        conn.rollback.assert_called_once()
        error.assert_not_called()
        self.assertTrue(result["deferred"])
        self.assertEqual(result["pending_dates"], 1)

    def test_broken_socket_cleanup_does_not_mask_failure_or_skip_retry_record(self):
        conn = Mock()
        original = TimeoutError("private connection detail must not be logged")
        conn.rollback.side_effect = OSError("cannot read from timed out object")
        conn.close.side_effect = OSError("private cleanup detail")
        def record_error(*args):
            conn.close.assert_called_once()
            return {D1: 1}
        with patch.object(sync, "_register", return_value=({536: 12}, {D1: 1})), \
                patch.object(sync, "build_catalog_sync_query", return_value="SELECT 1"), \
                patch.object(sync, "_stage", side_effect=original), \
                patch.object(sync, "_publish") as publish, \
                patch.object(sync, "_record_error", side_effect=record_error) as record, \
                patch("builtins.print") as logged:
            result = sync.sync_catalog(lambda: conn, lambda *args: iter(()), BRAND, D1, D1, D1,
                                       remaining_ms_callable=lambda: 90000)
        publish.assert_not_called()
        conn.commit.assert_not_called()
        record.assert_called_once()
        self.assertIs(record.call_args.args[3], original)
        self.assertEqual(result["failed_windows"], 1)
        self.assertEqual(result["pending_dates"], 1)
        self.assertFalse(result["ok"])
        messages = [json.loads(call.args[0]) for call in logged.call_args_list]
        self.assertEqual(messages[0]["errorType"], "TimeoutError")
        self.assertEqual([m.get("operation") for m in messages[1:]], ["rollback", "close"])
        self.assertNotIn("private", json.dumps(messages))

    def test_registration_failure_survives_broken_rollback_and_close(self):
        conn = Mock()
        original = TimeoutError("initial failure")
        conn.rollback.side_effect = OSError("cleanup failure")
        conn.close.side_effect = OSError("cleanup failure")
        with patch.object(sync, "_registered_stores", side_effect=original), \
                patch("builtins.print"), self.assertRaises(TimeoutError) as caught:
            sync._register(lambda: conn, BRAND, sync._date(D1), sync._date(D1), True,
                           lambda: 90000)
        self.assertIs(caught.exception, original)
        conn.commit.assert_not_called()

    def test_successful_publication_remains_successful_when_close_fails(self):
        conn = Mock()
        conn.close.side_effect = OSError("cleanup failure")
        with patch.object(sync, "_register", return_value=({536: 12}, {D1: 1})), \
                patch.object(sync, "build_catalog_sync_query", return_value="SELECT 1"), \
                patch.object(sync, "_stage", return_value=(set(), set(), 0)), \
                patch.object(sync, "_publish", return_value={"pending": {}, "completed_dates": 1}), \
                patch("builtins.print"):
            result = sync.sync_catalog(lambda: conn, lambda *args: iter(()), BRAND, D1, D1, D1,
                                       remaining_ms_callable=lambda: 90000)
        conn.commit.assert_called_once()
        conn.rollback.assert_not_called()
        self.assertTrue(result["ok"])
        self.assertTrue(result["complete"])


class _CursorProxy:
    def __init__(self, cursor, owner, connection):
        self.cursor, self.owner, self.connection = cursor, owner, connection

    def execute(self, sql, args=(), stream=None):
        if self.owner.fail_on and self.owner.fail_on in sql:
            self.owner.fail_on = None
            raise RuntimeError("Injected publication interruption")
        if "last_success_at=CASE" in sql:
            self.connection.published = True
        sql = sql.replace("serving.", self.owner.schema + ".").replace("public.stores", self.owner.schema + ".stores")
        return self.cursor.execute(sql, args, stream=stream)

    def __getattr__(self, name):
        return getattr(self.cursor, name)


class _ConnectionProxy:
    def __init__(self, connection, owner):
        self.connection, self.owner = connection, owner
        self.published = False
    def cursor(self):
        return _CursorProxy(self.connection.cursor(), self.owner, self)
    def commit(self):
        self.connection.commit()
        if self.published and self.owner.stop_after_publish:
            self.owner.remaining_ms = 0
    def __getattr__(self, name):
        return getattr(self.connection, name)


@unittest.skipUnless(os.environ.get("ITEM_CATALOG_TEST_DATABASE_URL"), "isolated PostgreSQL suite requires explicit preview URL")
class PostgreSQLPublicationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import ssl
        from urllib.parse import unquote, urlparse
        import pg8000
        url = urlparse(os.environ["ITEM_CATALOG_TEST_DATABASE_URL"])
        # The URL is intentionally never included in assertions/logging.
        cls.connect = staticmethod(lambda: pg8000.connect(
            user=unquote(url.username or ""), password=unquote(url.password or ""),
            host=url.hostname, port=url.port or 5432, database=url.path.lstrip("/"),
            ssl_context=ssl.create_default_context(),
        ))

    def setUp(self):
        self.schema = "item_catalog_test_" + uuid.uuid4().hex
        self.fail_on = None
        self.stop_after_publish = False
        self.remaining_ms = 90000
        conn = self.connect()
        try:
            cursor = conn.cursor()
            cursor.execute(f'CREATE SCHEMA "{self.schema}"')
            cursor.execute(f"CREATE TABLE {self.schema}.stores(id bigint PRIMARY KEY,brand_key text,store_key text,UNIQUE(brand_key,id))")
            cursor.execute(f"INSERT INTO {self.schema}.stores VALUES(12,'rusty_taco','0536'),(13,'rusty_taco','0537'),(14,'rusty_taco','0999')")
            # Reuse the actual migration's table constraints, excluding extension,
            # indexes and comments that are unrelated to transaction behavior.
            migration = (Path(__file__).resolve().parents[3] / "gcp-backend/src/migrations/0068_item_catalog.sql").read_text()
            for table in ("item_catalog", "item_catalog_observations", "item_catalog_sync_state"):
                begin = migration.index(f"CREATE TABLE IF NOT EXISTS serving.{table} (")
                end = migration.index("\n);", begin) + len("\n);")
                sql = migration[begin:end].replace("serving.", self.schema + ".").replace("public.stores", self.schema + ".stores")
                cursor.execute(sql)
            cursor.execute(f"INSERT INTO {self.schema}.item_catalog_sync_state(brand_key) VALUES(%s)", (BRAND,))
            conn.commit()
        finally:
            conn.close()
        self.query_patch = patch.object(sync, "build_catalog_sync_query", side_effect=lambda brand, start, end, through, stores: (start, end))
        self.query_patch.start()

    def tearDown(self):
        self.query_patch.stop()
        conn = self.connect()
        try:
            conn.cursor().execute(f'DROP SCHEMA "{self.schema}" CASCADE')
            conn.commit()
        finally:
            conn.close()

    def factory(self):
        return _ConnectionProxy(self.connect(), self)

    def run_sync(self, rows, start=D1, end=D1, **kwargs):
        stream = rows if callable(rows) else lambda sql, label: iter(rows)
        return sync.sync_catalog(self.factory, stream, BRAND, start, end, max(end, D3), **kwargs)

    def query(self, sql, args=()):
        conn = self.factory()
        try:
            cursor = conn.cursor()
            cursor.execute(sql, args)
            return [tuple(row) for row in cursor.fetchall()]
        finally:
            conn.rollback()
            conn.close()

    def catalogue(self):
        return self.query("SELECT id,store_id,pos_item_id,exact_name,first_seen,last_seen,observed_days FROM serving.item_catalog ORDER BY store_id,pos_item_id,exact_name")

    def state(self):
        result = self.query("SELECT pending_dates,last_success_at,last_error,window_start,window_end FROM serving.item_catalog_sync_state WHERE brand_key=%s", (BRAND,))[0]
        return (sync._pending(result[0]), *result[1:])

    def test_duplicate_observations_and_repeat_runs_keep_ids_and_exact_names(self):
        rows = [coverage(), item(name=" Taco "), item(name=" Taco "), item(name="taco")]
        self.assertTrue(self.run_sync(rows)["complete"])
        before = self.catalogue()
        self.assertEqual([row[3] for row in before], [" Taco ", "taco"])
        self.assertEqual([row[6] for row in before], [1, 1])
        self.assertTrue(self.run_sync(rows)["complete"])
        self.assertEqual(before, self.catalogue())

    def test_correction_removes_observation_and_recomputes_history(self):
        self.run_sync([coverage(D1), item(D1), coverage(D2), item(D2)], end=D2)
        original_id = self.catalogue()[0][0]
        self.run_sync([coverage(D1), item(D1, name="New Taco")])
        by_name = {row[3]: row for row in self.catalogue()}
        self.assertEqual(by_name["Taco"][0], original_id)
        self.assertEqual(by_name["Taco"][4:7], (sync._date(D2), sync._date(D2), 1))
        self.assertEqual(by_name["New Taco"][4:7], (sync._date(D1), sync._date(D1), 1))

    def test_explicit_empty_covered_receipt_removes_presence_without_deleting_identity(self):
        self.run_sync([coverage(), item()])
        original_id = self.catalogue()[0][0]
        self.assertTrue(self.run_sync([coverage()])["complete"])
        self.assertEqual(self.catalogue()[0], (original_id, 12, "100", "Taco", None, None, 0))

    def test_absent_source_retains_existing_data_and_acknowledges_processed_query(self):
        self.run_sync([coverage(), item()])
        before = self.catalogue()
        result = self.run_sync([])
        self.assertTrue(result["complete"])
        self.assertTrue(result["ok"])
        self.assertEqual(result["coverage_warning_scopes"], 1)
        self.assertEqual(self.catalogue(), before)
        pending, successful, error, *_ = self.state()
        self.assertFalse(pending)
        self.assertIsNotNone(successful)
        self.assertIsNone(error)

    def test_invalid_store_scope_preserved_while_complete_store_publishes(self):
        self.run_sync([coverage(), item(), coverage(store="537"), item(store="537")])
        result = self.run_sync([coverage(covered=0), coverage(store="537"), item(store="537", name="Corrected")])
        self.assertTrue(result["complete"])
        active = [(row[1], row[3]) for row in self.catalogue() if row[6]]
        self.assertEqual(active, [(12, "Taco"), (13, "Corrected")])
        self.assertEqual(result["published_scopes"], 1)

    def test_partial_scope_adds_valid_names_preserves_old_and_does_not_block_bootstrap(self):
        self.run_sync([coverage(), item()])
        result = self.run_sync([coverage(checks=2, covered=1), item(name="New valid name")])
        self.assertTrue(result["complete"])
        self.assertTrue(result["ok"])
        self.assertEqual(result["additive_scopes"], 1)
        self.assertEqual({row[3] for row in self.catalogue() if row[6]}, {"Taco", "New valid name"})
        self.assertFalse(self.state()[0])
        self.assertIsNone(self.state()[2])

    def test_initial_partial_scope_publishes_known_names_and_becomes_ready(self):
        result = self.run_sync([coverage(checks=2, covered=1), item()])
        self.assertTrue(result["complete"])
        self.assertEqual(result["coverage_warning_scopes"], 1)
        self.assertIsNotNone(self.state()[1])
        self.assertEqual(self.catalogue()[0][3], "Taco")

    def test_sparse_retry_does_not_replace_unrequested_dates_between_pending_dates(self):
        self.run_sync([coverage(D1), item(D1), coverage(D2), item(D2), coverage(D3), item(D3)], end=D3)
        conn = self.factory()
        try:
            conn.cursor().execute(
                "UPDATE serving.item_catalog_sync_state SET revision=2,pending_dates=%s::jsonb WHERE brand_key=%s",
                (json.dumps({D1: 2, D3: 2}), BRAND),
            )
            conn.commit()
        finally:
            conn.close()
        rows = [coverage(day) for day in (D1, D2, D3)] + [item(day, name="Replacement") for day in (D1, D2, D3)]
        result = self.run_sync(rows, end=D3, register_request=False)
        self.assertEqual(result["windows"], 1)
        self.assertTrue(result["complete"])
        by_name = {row[3]: row for row in self.catalogue()}
        self.assertEqual(by_name["Taco"][4:7], (sync._date(D2), sync._date(D2), 1))
        self.assertEqual(by_name["Replacement"][4:7], (sync._date(D1), sync._date(D3), 2))

    def test_stream_failure_and_mid_publish_failure_both_rollback(self):
        self.run_sync([coverage(), item()])
        before = self.catalogue()
        def broken(sql, label):
            yield coverage()
            yield item(name="Never published")
            raise RuntimeError("private connection detail must not be persisted")
        self.assertEqual(self.run_sync(broken, batch_size=1)["failed_windows"], 1)
        self.assertEqual(self.catalogue(), before)
        self.assertNotIn("private connection", self.state()[2])
        self.fail_on = "INSERT INTO serving.item_catalog_observations"
        self.assertEqual(self.run_sync([coverage(), item(name="Also not published")])["failed_windows"], 1)
        self.assertEqual(self.catalogue(), before)
        self.assertIn(D1, self.state()[0])

    def test_newer_overlapping_run_fences_stale_result(self):
        self.run_sync([coverage(), item()])
        def old_stream(sql, label):
            yield coverage()
            newer = self.run_sync([coverage(), item(name="Newest")])
            self.assertTrue(newer["complete"])
            yield item(name="Stale")
        result = self.run_sync(old_stream)
        self.assertEqual(result["superseded_dates"], 1)
        self.assertEqual([row[3] for row in self.catalogue() if row[6]], ["Newest"])
        self.assertFalse(self.state()[0])

    def test_disjoint_concurrent_registration_is_not_acknowledged_by_older_job(self):
        self.stop_after_publish = True
        def old_stream(sql, label):
            yield coverage()
            registered = self.run_sync([], start=D2, end=D2, remaining_ms_callable=lambda: 20000)
            self.assertTrue(registered["deferred"])
            yield item()
        result = self.run_sync(old_stream, remaining_ms_callable=lambda: self.remaining_ms)
        self.assertEqual(result["completed_dates"], 1)
        self.assertEqual(self.state()[0], {D2: 2})
        self.assertEqual([row[3] for row in self.catalogue() if row[6]], ["Taco"])

    def test_stale_failed_query_does_not_overwrite_newer_success_state(self):
        self.run_sync([coverage(), item()])
        def old_stream(sql, label):
            yield coverage()
            self.assertTrue(self.run_sync([coverage(), item(name="Newest")])["complete"])
            raise RuntimeError("Old query failed after newer success")
        self.assertEqual(self.run_sync(old_stream)["failed_windows"], 1)
        self.assertEqual([row[3] for row in self.catalogue() if row[6]], ["Newest"])
        pending, successful, error, *_ = self.state()
        self.assertFalse(pending)
        self.assertIsNotNone(successful)
        self.assertIsNone(error)

    def test_initial_deadline_preserves_bootstrap_unready_until_retry_drains(self):
        self.stop_after_publish = True
        def source(sql, label):
            return iter([coverage(sql[0]), item(sql[0])])
        result = self.run_sync(source, end=D2, max_window_days=1, remaining_ms_callable=lambda: self.remaining_ms)
        self.assertTrue(result["deferred"])
        self.assertEqual(result["pending_dates"], 1)
        self.assertIsNone(self.state()[1])
        self.stop_after_publish = False
        result = self.run_sync(source, start=D3, end=D3, max_window_days=1)
        self.assertTrue(result["complete"])
        self.assertIsNotNone(self.state()[1])
        self.assertEqual(self.state()[3:], (sync._date(D1), sync._date(D3)))
        self.assertEqual(self.catalogue()[0][6], 3)

    def test_never_seen_unfed_registered_stores_do_not_block_initialization(self):
        self.assertTrue(self.run_sync([coverage(), item()])["complete"])
        self.assertIsNotNone(self.state()[1])

    def test_resume_only_does_not_register_completed_bootstrap_dates_again(self):
        self.stop_after_publish = True
        requested = []
        def source(sql, label):
            requested.append(sql)
            return iter([coverage(sql[0]), item(sql[0])])
        self.run_sync(source, end=D2, max_window_days=1, remaining_ms_callable=lambda: self.remaining_ms)
        self.assertEqual(requested, [(D1, D1)])
        self.stop_after_publish = False
        result = self.run_sync(source, end=D2, max_window_days=1, register_request=False)
        self.assertTrue(result["complete"])
        self.assertEqual(requested, [(D1, D1), (D2, D2)])
        self.assertIsNotNone(self.state()[1])


if __name__ == "__main__":
    unittest.main()
