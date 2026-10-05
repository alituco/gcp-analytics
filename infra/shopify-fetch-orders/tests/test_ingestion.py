from datetime import datetime, timedelta, timezone
import gzip
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import call, patch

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
    def test_order_query_requests_channels_without_customer_scope(self):
        self.assertIn('sourceName', job.ORDER_QUERY)
        self.assertIn('channelInformation { channelDefinition { channelName } }', job.ORDER_QUERY)
        self.assertNotIn('customer {', job.ORDER_QUERY)
        # Historical collection uses the same query with a different sort key.
        self.assertIn('sourceName', job.ORDER_QUERY.replace('sortKey: UPDATED_AT', 'sortKey: CREATED_AT'))

    def test_explicit_credentials_do_not_access_secrets_manager(self):
        api = job.Shopify(CONFIG, None)
        with patch.object(job, "read_credentials") as reader, patch.object(
                job, "post_json", return_value=({"access_token": "test-token"}, None)):
            api.authenticate(("test-id", "test-secret"))
        reader.assert_not_called()
        self.assertEqual(api.token, "test-token")

    def test_created_backfill_never_reads_or_writes_checkpoint(self):
        config = {**CONFIG, "prefix": CONFIG["prefix"] + "_backfills/test/",
                  "completionPrefix": CONFIG["prefix"] + "_backfills/test/completed/"}
        s3 = FakeS3(fail="list")
        s3.objects[CONFIG["checkpointKey"]] = b"untouched"
        node = {**order(cursor="more"), "createdAt": "2026-09-22T14:00:00Z"}
        api = FakeAPI([{"orders": page([node])}, {"order": {
            "id": node["id"], "updatedAt": node["updatedAt"], "lineItems": page([{"id": "line-2"}])}}])
        result, _, manifest = job.collect_batch(config, job.Storage(s3, config), api,
            NOW - timedelta(days=1), NOW, NOW, "test", created=True)
        self.assertFalse(result["checkpointAdvanced"])
        self.assertEqual(s3.objects[CONFIG["checkpointKey"]], b"untouched")
        self.assertTrue(all(write["Key"].startswith(config["prefix"]) for write in s3.writes))
        self.assertIn("sortKey: CREATED_AT", api.requests[0][0])
        self.assertIn("created_at:", api.requests[0][1]["query"])
        self.assertEqual(manifest["dateBasis"], "createdAt")
        self.assertEqual(manifest["lineItemCount"], 2)

    def test_created_backfill_rejects_outside_creation_window(self):
        s3 = FakeS3()
        api = FakeAPI([{"orders": page([{**order(), "createdAt": "2026-01-01T00:00:00Z"}])}])
        with self.assertRaisesRegex(SafeTestError, "OUTSIDE_WINDOW"):
            job.collect_batch(CONFIG, job.Storage(s3, CONFIG), api,
                              NOW - timedelta(days=1), NOW, NOW, "test", created=True)
        self.assertFalse(s3.writes)

    def test_created_backfill_partial_failure_has_no_manifest_or_checkpoint(self):
        s3 = FakeS3()
        node = {**order(), "createdAt": "2026-09-23T10:00:00Z"}
        api = FakeAPI([{"orders": page([node], "next")}, SafeTestError("shopify", "ACCESS_DENIED")])
        with self.assertRaisesRegex(SafeTestError, "ACCESS_DENIED"):
            job.collect_batch(CONFIG, job.Storage(s3, CONFIG), api,
                              NOW - timedelta(days=1), NOW, NOW, "test", created=True)
        self.assertEqual(len(s3.writes), 1)
        self.assertTrue(s3.writes[0]["Key"].endswith(".gz"))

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

    def test_read_query_http_conflict_retries_identical_request_with_bounded_backoff(self):
        api = job.Shopify(CONFIG, None)
        api.token = "private-token"
        success = {"data": {"orders": page([])}}
        failures = [SafeTestError("shopify", "HTTP_409") for _ in range(3)]
        with patch.object(job, "post_json", side_effect=failures + [(success, "2026-07")]) as post:
            with patch.object(job.time, "sleep") as sleep:
                self.assertEqual(api.query(job.ORDER_QUERY, {"query": "updated_at:>=2026-09-23"}), success)
        self.assertEqual(post.call_count, 4)
        self.assertEqual(api.calls, 4)
        self.assertEqual(sleep.call_args_list, [call(2), call(4), call(8)])
        self.assertTrue(all(request == post.call_args_list[0] for request in post.call_args_list))

    def test_exhausted_http_conflict_keeps_only_uncommitted_raw(self):
        api = job.Shopify(CONFIG, None)
        api.token = "private-token"
        first = ({"data": {"orders": page([order()], "next")}}, "2026-07")
        s3 = FakeS3()
        with patch.object(job, "post_json", side_effect=[first] + [SafeTestError("shopify", "HTTP_409") for _ in range(4)]) as post:
            with patch.object(job.time, "sleep") as sleep:
                with self.assertRaisesRegex(SafeTestError, "shopify: HTTP_409"):
                    job.ingest(CONFIG, job.Storage(s3, CONFIG), api, now=NOW)
        self.assertEqual(post.call_count, 5)
        self.assertEqual(sleep.call_args_list, [call(2), call(4), call(8)])
        self.assertEqual(len(s3.objects), 1)
        self.assertTrue(next(iter(s3.objects)).endswith(".gz"))
        self.assertNotIn(CONFIG["checkpointKey"], s3.objects)

    def test_http_conflict_retry_retains_request_and_time_budget_guards(self):
        class Context:
            def __init__(self):
                self.remaining = iter((60000, 44000))

            def get_remaining_time_in_millis(self):
                return next(self.remaining)

        for config, context, expected in (
                ({**CONFIG, "maxApiRequests": 1}, None, "REQUEST_LIMIT_RETRY_WINDOW"),
                (CONFIG, Context(), "TIME_BUDGET_EXHAUSTED_RETRY_WINDOW")):
            with self.subTest(expected=expected):
                api = job.Shopify(config, context)
                api.token = "private-token"
                with patch.object(job, "post_json", side_effect=SafeTestError("shopify", "HTTP_409")) as post:
                    with patch.object(job.time, "sleep"):
                        with self.assertRaisesRegex(SafeTestError, expected):
                            api.query(job.ORDER_QUERY, {})
                self.assertEqual(post.call_count, 1)
                self.assertEqual(api.calls, 1)

    def test_http_conflict_retry_does_not_accept_invalid_response_or_auth_failure(self):
        for response, expected in (
                (({"data": {"orders": None}, "errors": [{"extensions": {"code": "ACCESS_DENIED"}}]}, "2026-07"), "ACCESS_DENIED"),
                (({"data": {"orders": None}, "errors": [{"extensions": {"code": "BAD_USER_INPUT"}}]}, "2026-07"), "GRAPHQL_ERROR"),
                (({"data": None}, "2026-07"), "INCOMPLETE_RESPONSE"),
                (({"data": {"orders": page([])}}, "2026-10"), "UNEXPECTED_API_VERSION"),
                (({"data": {"orders": page([])}, "extensions": {"search": [{"warnings": ["invalid"]}]}}, "2026-07"), "INVALID_SEARCH_FILTER")):
            with self.subTest(expected=expected):
                api = job.Shopify(CONFIG, None)
                api.token = "private-token"
                with patch.object(job, "post_json", side_effect=[SafeTestError("shopify", "HTTP_409"), response]) as post:
                    with patch.object(job.time, "sleep") as sleep:
                        with self.assertRaisesRegex(SafeTestError, expected):
                            api.query(job.ORDER_QUERY, {})
                self.assertEqual(post.call_count, 2)
                self.assertEqual(sleep.call_args_list, [call(2)])

    def test_authentication_http_conflict_is_not_retried(self):
        api = job.Shopify(CONFIG, None)
        with patch.object(job, "post_json", side_effect=SafeTestError("authentication", "HTTP_409")) as post:
            with patch.object(job.time, "sleep") as sleep:
                with self.assertRaisesRegex(SafeTestError, "authentication: HTTP_409"):
                    api.authenticate(("test-id", "test-secret"))
        self.assertEqual(post.call_count, 1)
        sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
