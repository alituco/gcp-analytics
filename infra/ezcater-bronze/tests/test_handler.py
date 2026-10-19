import importlib.util
import json
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import Mock

# boto3 is provided by Lambda. These tests use injected clients, no AWS access.
sys.modules.setdefault("boto3", types.ModuleType("boto3"))
sys.path.insert(0, str(Path(__file__).parents[1]))
sys.path.insert(0, str(Path(__file__).parents[2] / 'ezcater-webhook'))
spec = importlib.util.spec_from_file_location("ezcater_handler", Path(__file__).parents[1] / "handler.py")
handler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handler)


class HandlerTests(unittest.TestCase):
    def counts(self):
        return dict(physical_webhook_rows="3", webhook_event_rows="3", physical_raw_rows="2",
                    raw_rows="2", raw_distinct_notification_ids="2", bronze_rows="2",
                    bronze_distinct_notification_ids="2", unknown_brand_rows="0",
                    raw_events_missing_from_bronze="0", invalid_item_money_values="0")

    def test_validation_blocks_unknown_brand_duplicates_money_and_missing_events(self):
        handler.validate_counts(self.counts())
        for key in ("unknown_brand_rows", "raw_events_missing_from_bronze", "invalid_item_money_values"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                handler.validate_counts(dict(self.counts(), **{key: "1"}))
        with self.assertRaises(ValueError):
            handler.validate_counts(dict(self.counts(), raw_distinct_notification_ids="1"))

    def test_preflight_checks_source_and_merge_uses_same_cutoff(self):
        sql = handler.statements("2026-09-09 17:00:00.000000")
        self.assertIn("bronze AS (\n  SELECT *, CAST(NULL AS timestamp) AS ingested_at_utc FROM raw_source", sql["preflight"])
        self.assertIn("brand_key = 'rusty_taco' AND captured_at_utc <= TIMESTAMP '2026-09-09 17:00:00.000000'", sql["merge"])
        self.assertIn("caterer_id IN (", sql["merge"])
        self.assertNotIn('gcp_raw.rusty_ezcater_', sql['merge'])
        self.assertIn("OR captured_at_utc IS NULL", sql["preflight"])
        with self.assertRaises(ValueError):
            handler.statements("invalid'; DROP TABLE x")

    def test_each_brand_has_independent_source_target_and_customer_filters(self):
        for brand in handler.BRANDS:
            sql = handler.statements('2026-09-09 17:00:00.000000', brand)
            for statement in sql.values():
                self.assertIn("brand_key = '" + brand + "'", statement)
            self.assertIn("b.brand_key = '" + brand + "'", sql['customer_validate'])
        with self.assertRaises(ValueError):
            handler.statements('2026-09-09 17:00:00.000000', 'unknown')

    def test_one_brand_failure_does_not_skip_healthy_brands(self):
        runner = handler.Runner(Mock(), s3=Mock(), athena=Mock())
        runner.s3.list_objects_v2.return_value = {}
        runner.run_one = Mock(side_effect=[ValueError('bad source'), {'inserted_rows':0}, {'inserted_rows':2}])
        with self.assertRaises(RuntimeError):
            runner.run({'mode':'ingest'})
        self.assertEqual(runner.run_one.call_count,3)
        self.assertEqual(set(runner.root_state['last_results']), {'dunn_brothers','mooyah'})

    def runner(self):
        runner = handler.Runner(Mock(), s3=Mock(), athena=Mock())
        runner.state = {"run_id": "one", "queries": {}, "status": "running"}
        runner.athena.get_query_execution.return_value = {"QueryExecution": {"Status": {"State": "SUCCEEDED"}}}
        runner.athena.get_query_results.return_value = {"UpdateCount": 7}
        runner.athena.start_query_execution.return_value = {"QueryExecutionId": "query-one"}
        return runner

    def test_query_persists_before_submission_and_reuses_id(self):
        runner = self.runner()
        def started(**kwargs):
            saved = json.loads(runner.s3.put_object.call_args.kwargs["Body"])
            self.assertEqual(saved["queries"]["merge"]["sql"], "MERGE SQL")
            self.assertEqual(kwargs["ClientRequestToken"], saved["queries"]["merge"]["token"])
            self.assertNotIn("ResultConfiguration", kwargs)
            return {"QueryExecutionId": "query-one"}
        runner.athena.start_query_execution.side_effect = started
        self.assertEqual(runner.query("merge", "MERGE SQL"), {"inserted_rows": 7})
        runner.query("merge", "CHANGED SQL")
        self.assertEqual(runner.athena.start_query_execution.call_count, 1)

    def test_submission_retry_reuses_saved_token_and_sql(self):
        runner = self.runner()
        runner.state["queries"]["merge"] = {"token": "saved-token", "sql": "original SQL"}
        runner.query("merge", "changed SQL")
        self.assertEqual(runner.athena.start_query_execution.call_args.kwargs["QueryString"], "original SQL")
        self.assertEqual(runner.athena.start_query_execution.call_args.kwargs["ClientRequestToken"], "saved-token")

    def test_timeout_keeps_active_query_for_resume(self):
        runner = self.runner()
        runner.context.get_remaining_time_in_millis.return_value = 10000
        runner.athena.get_query_execution.return_value = {"QueryExecution": {"Status": {"State": "RUNNING"}}}
        with self.assertRaises(TimeoutError):
            runner.query("merge", "SQL")
        self.assertEqual(runner.state["status"], "running")
        self.assertEqual(runner.state["queries"]["merge"]["id"], "query-one")

    def test_failed_query_marks_run_failed(self):
        runner = self.runner()
        runner.athena.get_query_execution.return_value = {"QueryExecution": {"Status": {"State": "FAILED"}}}
        with self.assertRaises(RuntimeError):
            runner.query("merge", "SQL")
        self.assertEqual(runner.state["status"], "failed")

    def test_input_rejects_sql_and_arbitrary_modes(self):
        runner = self.runner()
        for event in ({"sql": "DROP TABLE x"}, {"mode": "other"}):
            with self.assertRaises(ValueError):
                runner.run(event)


if __name__ == "__main__":
    unittest.main()
