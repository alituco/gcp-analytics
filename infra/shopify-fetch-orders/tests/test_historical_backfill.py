from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import handler
import historical_backfill as job
import financial_history as finance
import ingestion
from shopify_api import SafeTestError
from test_ingestion import FakeS3, FakeAPI, CONFIG, page

NOW = datetime(2026, 9, 24, tzinfo=timezone.utc)
EVENT = dict(mode="backfill_orders", confirm_backfill=True, backfill_id="a" * 32,
             start_date="2024-01-01", end_date="2026-07-22",
             chunk_start="2024-01-01", chunk_end="2024-01-08")
SCOPES = {"currentAppInstallation": {"accessScopes": [
    {"handle": "read_orders"}, {"handle": "read_all_orders"}]}}


def agreements(nodes, after=None):
    return {"edges": [{"cursor": n["id"] + "-cursor", "node": n} for n in nodes],
            "pageInfo": {"hasNextPage": after is not None, "endCursor": after}}


def agreement(id="a1", sales=None):
    return {"id": id, "happenedAt": "2024-01-02T12:00:00Z", "reason": "ORDER",
            "sales": sales if sales is not None else page([{"id": id + "-sale"}])}


def order():
    return {"id": "o1", "createdAt": "2024-01-02T12:00:00Z", "updatedAt": "2026-01-01T00:00:00Z",
            "lineItems": page([{"id": "l1"}]), "agreements": agreements([agreement()])}


class HistoricalTests(unittest.TestCase):
    def run_batch(self, s3=None, responses=None, event=None):
        s3 = s3 or FakeS3()
        s3.objects[CONFIG["checkpointKey"]] = b"incremental-untouched"
        api = FakeAPI(responses if responses is not None else [SCOPES, {"orders": page([order()])}])
        result = job.backfill(event or EVENT, CONFIG, ingestion.Storage(s3, CONFIG), api, None, NOW)
        return result, s3, api

    def test_range_inclusive_end_and_dst(self):
        _, start, end, lower, upper = job.dates(EVENT, NOW)
        self.assertEqual(ingestion.stamp(start), "2024-01-01T06:00:00Z")
        self.assertEqual(ingestion.stamp(end), "2026-07-23T05:00:00Z")
        event = {**EVENT, "start_date": "2024-03-04", "chunk_start": "2024-03-04", "chunk_end": "2024-03-11"}
        *_, lower, upper = job.dates(event, NOW)
        self.assertEqual((upper - lower).total_seconds(), 167 * 3600)

    def test_invalid_ranges_fail_before_reads_or_requests(self):
        for overrides in ({"confirm_backfill": False}, {"backfill_id": "../bad"},
                          {"chunk_end": "2024-01-10"}, {"chunk_start": "2023-12-31"},
                          {"end_date": "2027-01-01"}, {"chunk_start": "2024-01-02"}):
            s3, api = FakeS3(fail="list"), FakeAPI([])
            with self.assertRaisesRegex(SafeTestError, "INVALID_BACKFILL"):
                job.backfill({**EVENT, **overrides}, CONFIG, ingestion.Storage(s3, CONFIG), api, None, NOW)
            self.assertEqual(api.calls, 0)
            self.assertEqual(s3.writes, [])

    def test_success_is_isolated_and_replay_has_no_api_or_new_writes(self):
        result, s3, api = self.run_batch()
        self.assertEqual(result["orderCount"], 1)
        self.assertEqual(result["agreementCount"], 1)
        self.assertEqual(result["saleCount"], 1)
        self.assertFalse(result["checkpointAdvanced"])
        self.assertEqual(s3.objects[CONFIG["checkpointKey"]], b"incremental-untouched")
        self.assertTrue(all("/_backfills/" in w["Key"] or "/_control/backfills/" in w["Key"] for w in s3.writes))
        count = len(s3.writes)
        result, _, api = self.run_batch(s3=s3, responses=[])
        self.assertTrue(result["replayed"])
        self.assertEqual(api.calls, 0)
        self.assertEqual(len(s3.writes), count)

    def test_missing_scope_stops_before_chunk_claim_or_data(self):
        s3 = FakeS3()
        with self.assertRaisesRegex(SafeTestError, "SCOPES_MISSING"):
            self.run_batch(s3=s3, responses=[{"currentAppInstallation": {"accessScopes": []}}])
        self.assertEqual(len(s3.writes), 1)  # immutable run identity only

    def test_failure_blocks_automatic_retry_and_keeps_checkpoint(self):
        s3 = FakeS3()
        with self.assertRaisesRegex(SafeTestError, "ACCESS_DENIED"):
            self.run_batch(s3=s3, responses=[SCOPES, SafeTestError("shopify", "ACCESS_DENIED")])
        with self.assertRaisesRegex(SafeTestError, "REQUIRES_REVIEW"):
            self.run_batch(s3=s3, responses=[])
        self.assertFalse(any("/completed/" in k for k in s3.objects))
        self.assertEqual(s3.objects[CONFIG["checkpointKey"]], b"incremental-untouched")

    def test_reusing_run_for_changed_dates_is_rejected(self):
        _, s3, _ = self.run_batch()
        with self.assertRaisesRegex(SafeTestError, "IDENTITY_CONFLICT"):
            self.run_batch(s3=s3, responses=[], event={**EVENT, "end_date": "2026-07-21"})

    def test_empty_week_can_publish(self):
        result, _, _ = self.run_batch(responses=[SCOPES, {"orders": page([])}])
        self.assertEqual(result["orderCount"], 0)
        self.assertEqual(result["saleCount"], 0)

    def test_incremental_dispatch_remains_separate(self):
        with patch.dict(os.environ, {"DEPLOYMENT_STAGE": "manual_ingestion"}), \
             patch.object(ingestion, "run_ingestion", return_value={"ok": True}) as incremental, \
             patch.object(job, "run_backfill") as historical:
            handler.lambda_handler({"mode": "ingest_orders"}, None)
            incremental.assert_called_once_with(None)
            historical.assert_not_called()

    def test_backfill_dispatch_and_sanitized_errors(self):
        with patch.dict(os.environ, {"DEPLOYMENT_STAGE": "manual_ingestion"}), \
             patch.object(job, "run_backfill", side_effect=ValueError("secret-never-echo")):
            with self.assertRaisesRegex(RuntimeError, "BACKFILL_FAILED: UNEXPECTED_ERROR") as error:
                handler.lambda_handler(EVENT, None)
            self.assertNotIn("secret", str(error.exception))


class FinancialTests(unittest.TestCase):
    def test_query_opt_in_does_not_mutate_incremental_query(self):
        query = finance.enrich_query(ingestion.ORDER_QUERY)
        self.assertIn("agreements(first: 1)", query)
        self.assertIn("orders(first: 5", query)
        self.assertNotIn("agreements", ingestion.ORDER_QUERY)
        self.assertIn("orders(first: 10", ingestion.ORDER_QUERY)

    def test_paginates_sales_and_agreements(self):
        o = order()
        a1 = agreement(sales=page([{"id": "s1"}], "s-cursor"))
        o["agreements"] = agreements([a1], "a1-cursor")
        sale_page = {**a1, "sales": page([{"id": "s2"}])}
        a2 = agreement("a2")
        api = FakeAPI([{"order": {**o, "agreements": {"nodes": [sale_page]}}},
                       {"order": {**o, "agreements": agreements([a2])}}])
        saved = []
        counts = finance.collect_history(o, api, lambda *args: saved.append(args))
        self.assertEqual(counts, {"agreementCount": 2, "saleCount": 3})
        self.assertEqual(api.requests[0][1]["beforeAgreement"], None)
        self.assertEqual(api.requests[1][1]["after"], "a1-cursor")
        self.assertEqual([s[0] for s in saved], ["financial_sales", "financial_agreements"])

    def test_duplicate_sales_and_changed_parent_fail(self):
        for change in (False, True):
            o = order(); a1 = agreement(sales=page([{"id": "s1"}], "next"))
            o["agreements"] = agreements([a1])
            extra = {**o, "agreements": {"nodes": [{**a1, "sales": page([{"id": "s1"}])}]}}
            if change: extra["updatedAt"] = "2026-02-01T00:00:00Z"
            with self.assertRaises(SafeTestError):
                finance.collect_history(o, FakeAPI([{"order": extra}]), lambda *args: None)

    def test_later_agreement_sales_use_preceding_agreement_cursor(self):
        o = order();a1 = agreement();a2 = agreement("a2", page([{"id": "s2"}], "sale-next"))
        o["agreements"] = agreements([a1], "a1-cursor")
        api = FakeAPI([{"order": {**o, "agreements": agreements([a2])}},
                       {"order": {**o, "agreements": {"nodes": [
                           {**a2, "sales": page([{"id": "s3"}])}]}}}])
        counts = finance.collect_history(o, api, lambda *args: None)
        self.assertEqual(counts, {"agreementCount": 2, "saleCount": 3})
        self.assertEqual(api.requests[1][1]["beforeAgreement"], "a1-cursor")

    def test_financial_sidecars_do_not_enter_bronze_objects(self):
        o = order();a = agreement(sales=page([{"id": "s1"}], "next"));o["agreements"] = agreements([a])
        api = FakeAPI([SCOPES, {"orders": page([o])}, {"order": {**o,
            "agreements": {"nodes": [{**a, "sales": page([{"id": "s2"}])}]}}}])
        s3 = FakeS3()
        result = job.backfill(EVENT, CONFIG, ingestion.Storage(s3, CONFIG), api, None, NOW)
        manifest = json.loads(s3.objects[result["completionUri"].split("/", 3)[3]])
        self.assertEqual([o["kind"] for o in manifest["objects"]], ["orders"])
        self.assertEqual([o["kind"] for o in manifest["financialObjects"]], ["financial_sales"])


if __name__ == "__main__": unittest.main()
