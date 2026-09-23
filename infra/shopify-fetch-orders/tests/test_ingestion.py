from datetime import datetime, timedelta, timezone
import gzip
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import ingestion as job
from shopify_api import SafeTestError


NOW = datetime(2026, 9, 23, 12, tzinfo=timezone.utc)
CONFIG = {
    "shop": "dunn-brothers-coffee.myshopify.com", "apiVersion": "2026-07",
    "bucket": "gcp-lake-dev", "prefix": "raw/landing/shopify/dbac/",
    "checkpointKey": "raw/landing/shopify/dbac/_control/fetch-state.json",
    "completionPrefix": "raw/landing/shopify/dbac/_control/completed/",
    "initialStart": "2026-09-22T12:00:00Z", "secretArn": "arn", "secretRegion": "us-east-1",
}


def page(nodes, cursor=None):
    return {"nodes": nodes, "pageInfo": {"hasNextPage": cursor is not None, "endCursor": cursor}}


def order(id="order-1", cursor=None):
    return {"id": id, "updatedAt": "2026-09-23T10:00:00Z",
            "lineItems": page([{"id": id + "-line-1", "quantity": 2}], cursor)}


class FakeAWSFailure(Exception):
    def __init__(self, code):
        self.response = {"Error": {"Code": code}}


class FakeS3:
    def __init__(self, fail=None):
        self.objects, self.writes, self.fail = {}, [], fail

    def list_objects_v2(self, **args):
        if self.fail == "list":
            raise FakeAWSFailure("AccessDenied")
        return {"Contents": [{"Key": key} for key in sorted(self.objects)
                             if key.startswith(args["Prefix"])][:args["MaxKeys"]]}

    def get_object(self, **args):
        return {"Body": io.BytesIO(self.objects[args["Key"]]), "ETag": '"etag-v1"'}

    def put_object(self, **args):
        key = args["Key"]
        if (self.fail == "raw" and key.endswith(".gz")
                or self.fail == "completion" and "/completed/" in key
                or self.fail == "checkpoint" and key == CONFIG["checkpointKey"]):
            raise FakeAWSFailure("AccessDenied")
        if self.fail == "race" and key == CONFIG["checkpointKey"]:
            raise FakeAWSFailure("PreconditionFailed")
        if args.get("IfNoneMatch") == "*" and key in self.objects:
            raise FakeAWSFailure("PreconditionFailed")
        self.writes.append(args)
        self.objects[key] = args["Body"]
        return {"ETag": '"new-etag"'}


class FakeAPI:
    def __init__(self, responses):
        self.responses, self.calls, self.cost, self.requests = iter(responses), 0, 0, []

    def query(self, query, variables):
        self.calls += 1
        self.requests.append((query, variables))
        result = next(self.responses)
        if isinstance(result, Exception):
            raise result
        return {"data": result}


class IngestionTests(unittest.TestCase):
    def run_job(self, responses, s3=None, now=NOW):
        s3 = s3 or FakeS3()
        api = FakeAPI(responses)
        result = job.ingest(CONFIG, job.Storage(s3, CONFIG), api, now=now)
        return result, s3, api

    def test_paginates_orders_and_lines_before_completion_and_progress(self):
        first = order(cursor="line-cursor")
        result, s3, api = self.run_job([
            {"orders": page([first], "order-cursor")},
            {"order": {"id": first["id"], "updatedAt": first["updatedAt"],
                       "lineItems": page([{"id": "line-2"}])}},
            {"orders": page([order("order-2")])},
        ])
        self.assertEqual(result["orderCount"], 2)
        self.assertEqual(result["lineItemCount"], 3)
        self.assertEqual(result["rawFiles"], 3)
        self.assertEqual(api.requests[1][1], {"id": "order-1", "after": "line-cursor"})
        self.assertEqual(api.requests[2][1]["after"], "order-cursor")
        self.assertIn("updated_at:<'2026-09-23T11:58:00Z'", api.requests[0][1]["query"])
        self.assertIn("/completed/", s3.writes[-2]["Key"])
        self.assertEqual(s3.writes[-1]["Key"], CONFIG["checkpointKey"])
        self.assertTrue(all(write["IfNoneMatch"] == "*" for write in s3.writes))
        raw = json.loads(gzip.decompress(s3.writes[0]["Body"]))
        self.assertEqual(raw["response"]["data"]["orders"]["nodes"], [first])
        manifest = json.loads(s3.writes[-2]["Body"])
        self.assertEqual(len(manifest["objects"]), 3)
        self.assertTrue(result["checkpointAdvanced"])

    def test_failures_never_advance_progress(self):
        for failure in ("raw", "completion", "checkpoint", "race", "list"):
            with self.subTest(failure=failure):
                s3 = FakeS3(failure)
                with self.assertRaises(SafeTestError):
                    self.run_job([{"orders": page([order()])}], s3)
                self.assertNotIn(CONFIG["checkpointKey"], s3.objects)

    def test_existing_checkpoint_uses_overlap_and_conditional_update(self):
        _, s3, _ = self.run_job([{"orders": page([])}])
        s3.writes = []
        result, _, api = self.run_job([{"orders": page([])}], s3, NOW + timedelta(hours=1))
        self.assertEqual(result["windowStart"], "2026-09-23T11:48:00Z")
        self.assertEqual(s3.writes[-1]["IfMatch"], '"etag-v1"')
        self.assertNotIn("IfNoneMatch", s3.writes[-1])

    def test_api_failure_mid_batch_leaves_only_uncommitted_raw_files(self):
        s3 = FakeS3()
        with self.assertRaises(SafeTestError):
            self.run_job([{"orders": page([order()], "next")},
                          SafeTestError("shopify", "HTTP_503")], s3)
        self.assertEqual(len(s3.objects), 1)
        self.assertTrue(next(iter(s3.objects)).endswith(".gz"))

    def test_changed_parent_or_duplicate_line_blocks_completion(self):
        for extra in (
            {"id": "order-1", "updatedAt": "2026-09-23T10:01:00Z", "lineItems": page([])},
            {"id": "order-1", "updatedAt": "2026-09-23T10:00:00Z",
             "lineItems": page([{"id": "order-1-line-1"}])},
        ):
            s3 = FakeS3()
            with self.assertRaises(SafeTestError):
                self.run_job([{"orders": page([order(cursor="next")])}, {"order": extra}], s3)
            self.assertNotIn(CONFIG["checkpointKey"], s3.objects)

    def test_low_time_budget_leaves_checkpoint_untouched(self):
        class Context:
            def get_remaining_time_in_millis(self):
                return 20000
        s3 = FakeS3()
        with self.assertRaisesRegex(SafeTestError, "TIME_BUDGET"):
            job.ingest(CONFIG, job.Storage(s3, CONFIG), FakeAPI([{"orders": page([])}]), Context(), NOW)
        self.assertFalse(s3.objects)

    def test_catchup_bounded_to_one_day_and_initial_anchor_does_not_slide(self):
        lower, upper = job.window(CONFIG, None, NOW + timedelta(days=5))
        self.assertEqual(job.stamp(lower), CONFIG["initialStart"])
        self.assertEqual(upper - lower, timedelta(days=1))

    def test_corrupt_checkpoint_does_not_restart_initial_window(self):
        s3 = FakeS3()
        s3.objects[CONFIG["checkpointKey"]] = b'{"shop":"another-shop"}'
        with self.assertRaisesRegex(SafeTestError, "INVALID_EXISTING_CHECKPOINT"):
            self.run_job([], s3)
        self.assertFalse(s3.writes)

    def test_retries_throttling_but_never_partial_data_or_access_denial(self):
        for code, calls in (("THROTTLED", 2), ("ACCESS_DENIED", 1), ("BAD_USER_INPUT", 1)):
            api = job.Shopify(CONFIG, None)
            api.token = "private-token"
            error = {"data": {"orders": None}, "errors": [
                {"message": "must-not-echo", "extensions": {"code": code}}]}
            success = {"data": {"orders": page([])}}
            with patch.object(job, "post_json", side_effect=[(error, "2026-07"), (success, "2026-07")]) as post:
                with patch.object(job.time, "sleep"):
                    if code == "THROTTLED":
                        self.assertEqual(api.query("query", {}), success)
                    else:
                        with self.assertRaises(SafeTestError) as failure:
                            api.query("query", {})
                        self.assertNotIn("must-not-echo", str(failure.exception))
                self.assertEqual(post.call_count, calls)

    def test_missing_line_page_info_and_duplicate_orders_fail(self):
        bad = order()
        bad["lineItems"] = {"nodes": []}
        for responses in ([{"orders": page([bad])}],
                          [{"orders": page([order()], "next")}, {"orders": page([order()])}]):
            s3 = FakeS3()
            with self.assertRaises(SafeTestError):
                self.run_job(responses, s3)
            self.assertNotIn(CONFIG["checkpointKey"], s3.objects)


if __name__ == "__main__":
    unittest.main()
