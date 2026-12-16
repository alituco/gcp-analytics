"""Receipt inventory, weekly checkpoint, fallback, and failure recovery."""
import copy
from datetime import date, datetime, timedelta, timezone
import io
import json
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import Mock, patch
import zipfile

sys.modules.setdefault("boto3", types.ModuleType("boto3"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import deploy
import handler
import receipt_dates

BRAND = "rusty_taco"
DAY = date(2026, 12, 16)
CUTOFF = datetime(2026, 12, 16, 12, 28, 0, 123, tzinfo=timezone.utc)
RECENT = ["2026-12-15", "2026-12-16"]
OLD = "2026-09-02"
CHECKPOINT = dict(last_full="2026-12-11", dates={OLD: "before"}, deferred=[])
CURRENT = dict(dates={OLD: "after"}, deferred=[])


def item(folder="", modified=CUTOFF - timedelta(days=1)):
    return dict(Key=f"raw/landing/ezcater/{BRAND}/{folder}received_date={OLD}/hour=01/example.json",
                ETag="example-etag", Size=482, LastModified=modified)


class InventoryTests(unittest.TestCase):
    def inventory(self, webhook, detail):
        s3 = Mock()
        s3.list_objects_v2.side_effect = [
            dict(IsTruncated=True, NextContinuationToken="more"),
            dict(Contents=[webhook]), dict(Contents=[detail]),
        ]
        result = receipt_dates.inventory(s3, handler.BUCKET, BRAND, CUTOFF)
        calls = s3.list_objects_v2.call_args_list
        self.assertEqual(calls[1].kwargs["ContinuationToken"], "more")
        self.assertNotIn("ContinuationToken", calls[2].kwargs)
        self.assertEqual([c.kwargs["Prefix"] for c in calls], [
            f"raw/landing/ezcater/{BRAND}/{folder}received_date="
            for folder in ("", "", "order_details/")])
        s3.get_object.assert_not_called()
        self.assertNotIn("example", json.dumps(result))
        return result

    def test_pagination_and_changes_in_both_prefixes(self):
        webhook, detail = item(), item("order_details/")
        current = self.inventory(webhook, detail)
        previous = dict(current, last_full=DAY.isoformat())
        self.assertEqual(receipt_dates.plan(previous, current, DAY), RECENT)
        for candidate in (self.inventory(dict(webhook, ETag="new"), detail),
                          self.inventory(webhook, dict(detail, Size=479)),
                          self.inventory(webhook, dict(detail, LastModified=CUTOFF)),
                          dict(dates={}, deferred=[])):
            self.assertEqual(receipt_dates.plan(previous, candidate, DAY), [OLD, *RECENT])

    def test_objects_during_cutoff_second_rechecked_even_if_unchanged(self):
        current = self.inventory(item(), item("order_details/", CUTOFF.replace(microsecond=0)))
        self.assertEqual(current["deferred"], [OLD])
        self.assertEqual(receipt_dates.plan(dict(current, last_full="2026-12-14"), current, DAY), [OLD, *RECENT])

    def test_first_run_weekly_boundary_and_wide_changes(self):
        self.assertIsNone(receipt_dates.plan(None, CURRENT, DAY))
        self.assertIsNone(receipt_dates.plan(dict(CHECKPOINT, last_full="2026-12-09"), CURRENT, DAY))
        self.assertEqual(receipt_dates.plan(dict(CHECKPOINT, last_full="2026-12-10"), CURRENT, DAY), [OLD, *RECENT])
        wide = dict(dates={f"2026-10-{i:02d}": "event" for i in range(1, 17)}, deferred=[])
        self.assertIsNone(receipt_dates.plan(CHECKPOINT, wide, DAY))


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        self.runner = handler.Runner(Mock(), Mock(), Mock())
        self.runner.state = {"status": "succeeded", "checkpoint": copy.deepcopy(CHECKPOINT)}
        self.runner.query = Mock(side_effect=self.query)
        self.answers = {}
        self.stages = []
        for name in ("datetime", "receipt_dates.inventory", "print"):
            p = patch.object(handler, name) if name != "receipt_dates.inventory" else patch.object(receipt_dates, "inventory")
            value = p.start()
            self.addCleanup(p.stop)
            if name == "datetime":
                value.now.return_value = CUTOFF + timedelta(minutes=2)
            if name == "receipt_dates.inventory":
                self.listed = value
                value.return_value = copy.deepcopy(CURRENT)

    def query(self, stage, sql):
        self.stages.append(stage)
        if stage in self.answers:
            return self.answers[stage]
        if stage == "pending":
            return {"pending_rows": "0", "other_date_duplicates": "0"}
        if stage == "customer_validate":
            return {"customer_field_mismatches": "0"}
        return {key: "1" for key in ("physical_webhook_rows", "webhook_event_rows",
                                     "physical_raw_rows", "raw_rows", "raw_distinct_notification_ids",
                                     "bronze_rows", "bronze_distinct_notification_ids")}

    def test_first_run_and_successful_incremental_promotion(self):
        self.runner.state = None
        result = self.runner.run_one("ingest", BRAND)
        self.assertEqual(result["scope"], "full")
        self.assertEqual(self.runner.state["checkpoint"]["last_full"], DAY.isoformat())
        result = self.runner.run_one("ingest", BRAND)
        self.assertEqual(result["receipt_dates"], RECENT)
        self.assertEqual(result["scope"], "incremental")

    def test_resume_uses_original_inventory_and_dates(self):
        self.runner.start_run("ingest", BRAND)
        self.runner.state = json.loads(self.runner.s3.put_object.call_args.kwargs["Body"])
        self.listed.reset_mock()
        result = self.runner.run_one("ingest", BRAND)
        self.listed.assert_not_called()
        self.assertEqual(result["receipt_dates"], [OLD, *RECENT])
        self.assertEqual(self.runner.state["checkpoint"], dict(CURRENT, last_full=CHECKPOINT["last_full"]))

    def test_duplicate_stops_before_merge(self):
        self.answers["pending"] = {"pending_rows": "3", "other_date_duplicates": "1"}
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            self.runner.run_one("ingest", BRAND)
        self.assertEqual(self.stages, ["scoped_preflight", "pending"])
        self.assertEqual(self.runner.state["checkpoint"], CHECKPOINT)

    def test_post_merge_failure_does_not_advance_then_dry_run_preserves_checkpoint(self):
        self.answers.update(pending={"pending_rows": "1", "other_date_duplicates": "0"},
                            merge={"inserted_rows": 1}, customer_validate={"customer_field_mismatches": "1"})
        with self.assertRaisesRegex(ValueError, "Customer"):
            self.runner.run_one("ingest", BRAND)
        self.assertIn("merge", self.stages)
        self.assertEqual(self.runner.state["checkpoint"], CHECKPOINT)
        self.stages.clear()
        self.runner.run_one("dry_run", BRAND)
        self.assertEqual(self.stages, ["preflight", "pending"])
        self.assertEqual(self.runner.state["checkpoint"], CHECKPOINT)
        self.answers.clear()
        self.assertIn(OLD, self.runner.run_one("ingest", BRAND)["receipt_dates"])

    def test_failed_scoped_preflight_uses_distinct_full_preflight_before_writing(self):
        self.answers["scoped_preflight"] = dict(self.query("validate", ""), event_keys_without_raw_lineage="1")
        self.stages.clear()
        result = self.runner.run_one("ingest", BRAND)
        self.assertEqual(self.stages[:3], ["scoped_preflight", "preflight", "pending"])
        self.assertEqual(result["scope"], "full")
        self.assertEqual(self.runner.state["checkpoint"]["last_full"], DAY.isoformat())

    def test_listing_failure_uses_full_run_and_forces_rebuild(self):
        self.listed.side_effect = RuntimeError("unavailable")
        self.assertEqual(self.runner.run_one("ingest", BRAND)["scope"], "full")
        self.assertIsNone(self.runner.state["checkpoint"])

    def test_corrupt_checkpoint_is_never_saved_as_running_scope(self):
        self.runner.state["checkpoint"]["deferred"] = ["bad day"]
        self.assertEqual(self.runner.run_one("ingest", BRAND)["scope"], "full")
        self.assertEqual(self.runner.state["status"], "succeeded")
        self.assertNotIn("scoped_preflight", self.stages)


class ArtifactTests(unittest.TestCase):
    def test_exact_previous_artifact_can_still_be_restored(self):
        def artifact(names):
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w") as archive:
                for name in names:
                    archive.writestr(name, "")
            return buffer.getvalue()
        deploy.check_artifact(artifact(deploy.PREVIOUS_FILES))
        deploy.check_artifact(deploy.build(Path(handler.__file__).parent))
        with self.assertRaises(RuntimeError):
            deploy.check_artifact(artifact(deploy.FILES + ("unexpected.py",)))
