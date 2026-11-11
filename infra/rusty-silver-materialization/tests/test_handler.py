import importlib
import sys
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))


class HandlerSafetyTests(unittest.TestCase):
    def setUp(self):
        # Lambda supplies boto3; the unit suite needs no local AWS SDK or access.
        with patch.dict(sys.modules, {"boto3": MagicMock()}):
            sys.modules.pop("handler", None)
            self.handler = importlib.import_module("handler")
        self.context = SimpleNamespace(aws_request_id="test-request")
        self.events = []

    def run_batch(self, statements, _context):
        self.events.extend(label for label, _sql in statements)
        return [{"label": label, "query_id": label} for label, _sql in statements]

    def result(self, query_id):
        fields = (
            self.handler.ITEM_PREFLIGHT_FIELDS
            if query_id == "preflight_items"
            else self.handler.AGGREGATE_VALIDATION_FIELDS
            if query_id == "validate_aggregate"
            else self.handler.ITEM_VALIDATION_FIELDS
            if query_id == "validate_items"
            else self.handler.FACT_VALIDATION_FIELDS
        )
        return dict.fromkeys(fields, "true")

    def execute(self, result=None):
        with (
            patch.object(self.handler, "_table_exists", return_value=True),
            patch.object(self.handler, "_require_item_context_schema"),
            patch.object(self.handler, "_run_batch", side_effect=self.run_batch),
            patch.object(self.handler, "_first_result_row", side_effect=result or self.result),
        ):
            return self.handler._incremental(
                self.handler._config(), "2026-10-12", "2026-10-15", self.context
            )

    def test_checks_finish_before_snapshot_preflight_and_item_reconciliation(self):
        self.execute()
        self.assertEqual(self.events, [
            "merge_checks", "preflight_items", "merge_items", "validate_checks",
            "validate_items", "merge_aggregate", "validate_aggregate",
        ])

    def test_partial_snapshot_cannot_mutate_items_or_publish_aggregate(self):
        def partial(query_id):
            row = self.result(query_id)
            if query_id == "preflight_items":
                row["snapshot_complete"] = "false"
            return row
        with self.assertRaisesRegex(RuntimeError, "preflight_items failed"):
            self.execute(partial)
        self.assertEqual(self.events, ["merge_checks", "preflight_items"])

    def test_mixed_check_snapshot_blocks_item_reconciliation(self):
        def changed(query_id):
            row = self.result(query_id)
            if query_id == "preflight_items":
                row["materialized_snapshots_match"] = "false"
            return row
        with self.assertRaisesRegex(RuntimeError, "preflight_items failed"):
            self.execute(changed)
        self.assertNotIn("merge_items", self.events)

    def test_item_amount_or_multiplicity_mismatch_cannot_publish_aggregate(self):
        for field in ("row_count_matches", "sales_matches", "target_keys_unique", "quantity_matches"):
            with self.subTest(field=field):
                self.events = []
                def mismatch(query_id):
                    row = self.result(query_id)
                    if query_id == "validate_items":
                        row[field] = "false"
                    return row
                with self.assertRaisesRegex(RuntimeError, "validate_items failed"):
                    self.execute(mismatch)
                self.assertNotIn("merge_aggregate", self.events)

    def test_failed_aggregate_validation_is_not_reported_successful(self):
        def mismatch(query_id):
            row = self.result(query_id)
            if query_id == "validate_aggregate":
                row["dispatch_tip_matches"] = "false"
            return row
        with self.assertRaisesRegex(RuntimeError, "validate_aggregate failed"):
            self.execute(mismatch)

    def test_missing_validation_result_fails_closed(self):
        with self.assertRaisesRegex(RuntimeError, "preflight_items failed"):
            self.execute(lambda _query_id: {})

    def test_failure_is_logged_and_rethrown_for_lambda_error_monitoring(self):
        with (
            patch.object(self.handler, "_incremental", side_effect=RuntimeError("collision")),
            patch.object(self.handler, "_log") as log,
        ):
            with self.assertRaisesRegex(RuntimeError, "collision"):
                self.handler.lambda_handler({
                    "mode": "backfill", "start_date": "2026-10-12", "end_date": "2026-10-15",
                }, self.context)
        failed = [call for call in log.call_args_list if call.args[0] == "materialization_failed"]
        self.assertEqual(len(failed), 1)
        self.assertEqual(failed[0].kwargs["error_type"], "RuntimeError")
        self.assertFalse(any(call.args[0] == "materialization_succeeded" for call in log.call_args_list))

    def test_enrichment_updates_only_context_between_core_fingerprints(self):
        fingerprint = {"row_count":"3", "key_count":"3", "core_checksum":"abc123"}
        with (
            patch.object(self.handler, "_table_exists", return_value=True),
            patch.object(self.handler, "_require_item_context_schema"),
            patch.object(self.handler, "_run_batch", side_effect=self.run_batch),
            patch.object(self.handler, "_first_result_row", return_value=fingerprint),
        ):
            self.handler._enrich_context(self.handler._config(), "2026-10-28", "2026-10-28", self.context)
        self.assertEqual(self.events, ["context_core_before", "enrich_item_context", "context_core_after"])

    def test_enrichment_rejects_nonunique_keys_before_any_write(self):
        with (
            patch.object(self.handler, "_table_exists", return_value=True),
            patch.object(self.handler, "_require_item_context_schema"),
            patch.object(self.handler, "_run_batch", side_effect=self.run_batch),
            patch.object(self.handler, "_first_result_row", return_value={"row_count":"3", "key_count":"2", "core_checksum":"abc"}),
        ):
            with self.assertRaisesRegex(RuntimeError, "unique-key"):
                self.handler._enrich_context(self.handler._config(), "2026-10-28", "2026-10-28", self.context)
        self.assertEqual(self.events, ["context_core_before"])

    def test_enrichment_detects_concurrent_financial_mutation(self):
        before = {"row_count":"3", "key_count":"3", "core_checksum":"before"}
        after = {**before, "core_checksum":"changed"}
        with (
            patch.object(self.handler, "_table_exists", return_value=True),
            patch.object(self.handler, "_require_item_context_schema"),
            patch.object(self.handler, "_run_batch", side_effect=self.run_batch),
            patch.object(self.handler, "_first_result_row", side_effect=[before, after]),
        ):
            with self.assertRaisesRegex(RuntimeError, "core changed"):
                self.handler._enrich_context(self.handler._config(), "2026-10-28", "2026-10-28", self.context)

    def test_enrichment_requires_explicit_bounded_dates(self):
        for event in ({}, {"start_date":"2026-10-01"}, {"start_date":"2026-09-01", "end_date":"2026-11-01"}):
            with self.subTest(event=event), self.assertRaises(ValueError):
                self.handler._date_range(event, "enrich_context")
        self.assertEqual(self.handler._date_range({"start_date":"2026-10-01", "end_date":"2026-10-07"}, "enrich_context"), ("2026-10-01", "2026-10-07"))

    def test_missing_additive_schema_fails_before_refreshing_checks(self):
        with (
            patch.object(self.handler, "_table_exists", return_value=True),
            patch.object(self.handler, "_run_batch", side_effect=self.run_batch),
            patch.object(self.handler.glue, "get_table", return_value={"Table":{"StorageDescriptor":{"Columns":[]}}}),
        ):
            with self.assertRaisesRegex(RuntimeError, "explicit item context schema migration"):
                self.handler._incremental(self.handler._config(), "2026-10-28", "2026-10-28", self.context)
        self.assertEqual(self.events, [])

    def timed_context(self, remaining=300_000):
        return SimpleNamespace(aws_request_id="test-request",
                               get_remaining_time_in_millis=lambda: remaining)

    def test_recent_enrichment_dates_follow_la_midnight_and_clamp_to_core(self):
        cases = (
            ("2026-11-11T07:59:00+00:00", "2026-10-07", "2026-11-11", ("2026-11-03", "2026-11-09")),
            ("2026-11-11T08:00:00+00:00", "2026-10-07", "2026-11-11", ("2026-11-04", "2026-11-10")),
            ("2026-03-08T08:30:00+00:00", "2026-03-05", "2026-03-09", ("2026-03-05", "2026-03-07")),
            ("2026-11-11T14:00:00+00:00", "2026-11-09", "2026-11-09", ("2026-11-09", "2026-11-09")),
            ("2026-11-11T14:00:00+00:00", "2026-11-11", "2026-11-11", None),
        )
        for now, start, end, expected in cases:
            with self.subTest(now=now, start=start, end=end):
                self.assertEqual(self.handler._recent_context_range(start, end, now=datetime.fromisoformat(now)), expected)

    def test_optional_context_wrapper_reserves_real_time_and_own_deadline(self):
        real = self.timed_context(300_000)
        with patch.object(self.handler.time, "monotonic", return_value=100):
            wrapped = self.handler._OptionalEnrichmentContext(real)
        with patch.object(self.handler.time, "monotonic", return_value=120):
            self.assertEqual(wrapped.get_remaining_time_in_millis(), 160_000)
            real.get_remaining_time_in_millis = lambda: 100_000
            self.assertEqual(wrapped.get_remaining_time_in_millis(), 40_000)
            real.get_remaining_time_in_millis = lambda: 59_000
            self.assertEqual(wrapped.get_remaining_time_in_millis(), 0)
        self.assertNotEqual(wrapped.aws_request_id, real.aws_request_id)

    def test_optional_budget_cancels_query_and_keeps_core_success(self):
        context = self.timed_context()
        def enrich(_config, _start, _end, wrapped):
            with patch.object(self.handler.time, "monotonic", return_value=wrapped._deadline - 10):
                return self.handler._wait_for_queries([{"label": "enrich_item_context", "query_id": "optional-query"}], wrapped)
        with (
            patch.object(self.handler, "_incremental", return_value=[]),
            patch.object(self.handler, "_recent_context_range", return_value=("2026-11-04", "2026-11-10")),
            patch.object(self.handler, "_enrich_context", side_effect=enrich),
            patch.object(self.handler, "_log") as log,
        ):
            response = self.handler.lambda_handler({"mode": "incremental"}, context)
        self.assertTrue(response["ok"])
        self.assertEqual(response["optional_enrichment"]["status"], "failed")
        self.assertEqual(response["optional_enrichment"]["error_type"], "TimeoutError")
        self.handler.athena.stop_query_execution.assert_called_once_with(QueryExecutionId="optional-query")
        self.assertFalse(any(call.args[0] == "materialization_failed" for call in log.call_args_list))

    def test_optional_budget_does_not_start_another_query_when_expired(self):
        wrapped = self.handler._OptionalEnrichmentContext(self.timed_context())
        with (
            patch.object(self.handler.time, "monotonic", return_value=wrapped._deadline - 10),
            patch.object(self.handler, "_start_query") as start,
        ):
            with self.assertRaisesRegex(TimeoutError, "before starting another"):
                self.handler._run_batch([("context_core_after", "SELECT 1")], wrapped)
        start.assert_not_called()

    def test_polling_error_cancels_every_pending_query_without_masking_error(self):
        polling_error = OSError("polling unavailable")
        self.handler.athena.get_query_execution.side_effect = [
            {"QueryExecution": {"Status": {"State": "SUCCEEDED"}}},
            {"QueryExecution": {"Status": {"State": "RUNNING"}}},
            polling_error,
        ]
        self.handler.athena.stop_query_execution.side_effect = [
            RuntimeError("first cancellation unavailable"), {},
        ]
        queries = [
            {"label": query_id, "query_id": query_id}
            for query_id in ("completed-query", "running-query", "unpolled-query")
        ]
        with patch.object(self.handler, "_log") as log:
            with self.assertRaises(OSError) as raised:
                self.handler._wait_for_queries(queries, self.timed_context())
        self.assertIs(raised.exception, polling_error)
        self.assertEqual(
            [call.kwargs["QueryExecutionId"] for call in self.handler.athena.stop_query_execution.call_args_list],
            ["running-query", "unpolled-query"],
        )
        cancellation_logs = {
            call.kwargs["query_id"]: call.args[0]
            for call in log.call_args_list
            if call.args[0].startswith("query_cancellation_")
        }
        self.assertEqual(cancellation_logs, {
            "running-query": "query_cancellation_failed",
            "unpolled-query": "query_cancellation_requested",
        })

    def test_optional_polling_and_cancellation_errors_preserve_core_success(self):
        def enrich(_config, _start, _end, wrapped):
            return self.handler._wait_for_queries(
                [{"label": "enrich_item_context", "query_id": "optional-query"}], wrapped
            )
        for cancellation_fails in (False, True):
            self.handler.athena.stop_query_execution.reset_mock(side_effect=True)
            self.handler.athena.get_query_execution.side_effect = OSError("polling unavailable")
            if cancellation_fails:
                self.handler.athena.stop_query_execution.side_effect = RuntimeError("cancellation unavailable")
            with (
                self.subTest(cancellation_fails=cancellation_fails),
                patch.object(self.handler, "_incremental", return_value=[]),
                patch.object(self.handler, "_recent_context_range", return_value=("2026-11-04", "2026-11-10")),
                patch.object(self.handler, "_enrich_context", side_effect=enrich),
                patch.object(self.handler, "_log") as log,
            ):
                response = self.handler.lambda_handler({"mode": "incremental"}, self.timed_context())
                self.assertTrue(response["ok"])
                optional = response["optional_enrichment"]
                self.assertEqual(optional["status"], "failed")
                self.assertEqual(optional["error_type"], "OSError")
                self.assertEqual(optional["error"], "polling unavailable")
                self.handler.athena.stop_query_execution.assert_called_once_with(QueryExecutionId="optional-query")
                events = [call.args[0] for call in log.call_args_list]
                self.assertIn("query_cancellation_failed" if cancellation_fails else "query_cancellation_requested", events)
                self.assertNotIn("materialization_failed", events)

    def test_incremental_optional_success_is_after_published_core_success(self):
        events = []
        def enrich(*args):
            events.append("enrich")
            self.assertIsInstance(args[-1], self.handler._OptionalEnrichmentContext)
            return [{"label": "enrich_item_context", "query_id": "optional-query"}]
        with (
            patch.object(self.handler, "_incremental", side_effect=lambda *_: events.append("core") or [{"label": "merge_aggregate", "query_id": "core-query"}]),
            patch.object(self.handler, "_recent_context_range", return_value=("2026-11-04", "2026-11-10")),
            patch.object(self.handler, "_enrich_context", side_effect=enrich),
            patch.object(self.handler, "_log", side_effect=lambda name, **_: events.append(name)),
        ):
            response = self.handler.lambda_handler({"mode": "incremental"}, self.timed_context(240_000))
        self.assertTrue(response["ok"])
        self.assertLess(events.index("core_materialization_succeeded"), events.index("enrich"))
        self.assertEqual(response["optional_enrichment"]["status"], "succeeded")
        self.assertEqual(response["optional_enrichment"]["budget_ms"], 180_000)
        self.assertEqual(response["queries"][0]["query_id"], "core-query")

    def test_optional_failure_or_insufficient_budget_does_not_fail_core(self):
        for remaining in (239_999, 300_000):
            with (
                self.subTest(remaining=remaining),
                patch.object(self.handler, "_incremental", return_value=[]),
                patch.object(self.handler, "_recent_context_range", return_value=("2026-11-04", "2026-11-10")),
                patch.object(self.handler, "_enrich_context", side_effect=RuntimeError("optional engine failure")) as enrich,
                patch.object(self.handler, "_log") as log,
            ):
                response = self.handler.lambda_handler({"mode": "incremental"}, self.timed_context(remaining))
                self.assertTrue(response["ok"])
                optional = response["optional_enrichment"]
                self.assertEqual(optional["status"], "skipped" if remaining < 240_000 else "failed")
                if remaining < 240_000:
                    self.assertEqual(optional["reason"], "insufficient_time")
                    enrich.assert_not_called()
                self.assertFalse(any(call.args[0] == "materialization_failed" for call in log.call_args_list))

    def test_optional_work_skips_when_core_has_no_completed_business_date(self):
        with (
            patch.object(self.handler, "_recent_context_range", return_value=None),
            patch.object(self.handler, "_enrich_context") as enrich,
            patch.object(self.handler, "_log"),
        ):
            result = self.handler._optional_recent_context(self.handler._config(), "2026-11-11", "2026-11-11", self.timed_context())
        self.assertEqual((result["status"], result["reason"]), ("skipped", "no_completed_dates"))
        enrich.assert_not_called()

    def test_core_failure_never_attempts_optional_enrichment(self):
        with (
            patch.object(self.handler, "_incremental", side_effect=RuntimeError("core validation failed")),
            patch.object(self.handler, "_optional_recent_context") as enrich,
            patch.object(self.handler, "_log") as log,
        ):
            with self.assertRaisesRegex(RuntimeError, "core validation failed"):
                self.handler.lambda_handler({"mode": "incremental"}, self.timed_context())
        enrich.assert_not_called()
        self.assertFalse(any(call.args[0] == "core_materialization_succeeded" for call in log.call_args_list))

    def test_backfill_and_manual_enrichment_do_not_attempt_optional_work(self):
        for mode in ("backfill", "enrich_context"):
            with (
                self.subTest(mode=mode),
                patch.object(self.handler, "_incremental", return_value=[]),
                patch.object(self.handler, "_enrich_context", return_value=[]),
                patch.object(self.handler, "_optional_recent_context") as optional,
                patch.object(self.handler, "_log"),
            ):
                response = self.handler.lambda_handler({"mode": mode, "start_date": "2026-11-03", "end_date": "2026-11-03"}, self.context)
                self.assertTrue(response["ok"])
                self.assertNotIn("optional_enrichment", response)
                optional.assert_not_called()


if __name__ == "__main__":
    unittest.main()
