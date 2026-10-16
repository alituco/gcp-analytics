import importlib
import sys
import unittest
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


if __name__ == "__main__":
    unittest.main()
