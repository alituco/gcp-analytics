import importlib.util
import json
import os
from pathlib import Path
import unittest
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))


spec = importlib.util.spec_from_file_location(
    "manual_handler", Path(__file__).resolve().parents[1] / "src" / "handler.py"
)
handler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handler)
ENV = {
    "DEPLOYMENT_STAGE": "manual_test",
    "SHOPIFY_SHOP_DOMAIN": "dunn-brothers-coffee.myshopify.com",
    "SHOPIFY_API_VERSION": "2026-07",
    "SHOPIFY_SECRET_REGION": "us-east-1",
    "SHOPIFY_SECRET_ARN": "arn:aws:secretsmanager:us-east-1:377790490017:secret:test",
}
ORDER = {
    "id": "gid://shopify/Order/123", "name": "#123",
    "createdAt": "2026-09-22T00:00:00Z", "updatedAt": "2026-09-23T00:00:00Z",
    "displayFinancialStatus": "PAID", "displayFulfillmentStatus": "FULFILLED",
    "totalPriceSet": {"shopMoney": {"amount": "25.00", "currencyCode": "USD"}},
    "currentTotalPriceSet": {"shopMoney": {"amount": "25.00", "currencyCode": "USD"}},
}


class ManualApiTests(unittest.TestCase):
    def test_supports_named_credentials_and_existing_id_keyed_secret(self):
        client_id = "a" * 32
        for secret in (
            {"SHOPIFY_CLIENT_ID": client_id, "SHOPIFY_CLIENT_SECRET": "test-secret"},
            {client_id: "test-secret"},
        ):
            self.assertEqual(handler.parse_credentials(json.dumps(secret)),
                             (client_id, "test-secret"))

    def test_invalid_secret_never_echoes_keys_or_values(self):
        for raw in (None, "not-json", "null", "[]", '{"private-key":"private-value"}',
                    json.dumps({"a" * 32: ""})):
            with self.assertRaises(handler.SafeTestError) as error:
                handler.parse_credentials(raw)
            self.assertNotIn("private", str(error.exception))

    @patch.dict(os.environ, ENV, clear=True)
    def test_success_uses_configured_region_and_reports_bounded_sample(self):
        response = {"data": {"shop": {"name": "Dunn"}, "orders": {
            "nodes": [dict(ORDER, email="must-not-return")],
            "pageInfo": {"hasNextPage": True}}}}
        with patch.object(handler, "read_credentials", return_value=("id", "secret")) as secret:
            with patch.object(handler, "post_json", side_effect=[
                ({"access_token": "token-must-not-return"}, None), (response, "2026-07")
            ]) as post:
                result = handler.lambda_handler({"mode": "manual_api_test"}, None)
        secret.assert_called_once_with(ENV["SHOPIFY_SECRET_ARN"], "us-east-1")
        self.assertEqual(post.call_count, 2)
        self.assertIn("first: 5", json.loads(post.call_args_list[1].args[1])["query"])
        self.assertEqual(result["orders"], [ORDER])
        self.assertEqual(result["orderCount"], 1)
        self.assertTrue(result["hasMoreOrders"])
        self.assertEqual(result["s3Writes"], 0)
        self.assertFalse(result["checkpointAdvanced"])
        self.assertNotIn("must-not-return", json.dumps(result))

    @patch.dict(os.environ, ENV, clear=True)
    def test_partial_graphql_data_is_failure_and_error_message_is_not_returned(self):
        with patch.object(handler, "read_credentials", return_value=("id", "secret")):
            with patch.object(handler, "post_json", side_effect=[
                ({"access_token": "token"}, None),
                ({"data": {"shop": {}}, "errors": [{"message": "sensitive",
                    "extensions": {"code": "ACCESS_DENIED"}}]}, "2026-07"),
            ]):
                result = handler.lambda_handler({"mode": "manual_api_test"}, None)
        self.assertEqual(result, {"ok": False, "stage": "orders", "code": "ACCESS_DENIED"})

    @patch.dict(os.environ, ENV, clear=True)
    def test_secret_failure_stops_before_shopify(self):
        with patch.object(handler, "read_credentials", side_effect=handler.SafeTestError(
            "secret", "AccessDeniedException")):
            with patch.object(handler, "post_json") as post:
                result = handler.lambda_handler({"mode": "manual_api_test"}, None)
        post.assert_not_called()
        self.assertEqual(result["code"], "AccessDeniedException")

    @patch.dict(os.environ, ENV, clear=True)
    def test_unexpected_exception_is_sanitized(self):
        with patch.object(handler, "manual_test", side_effect=RuntimeError("sensitive")):
            result = handler.lambda_handler({"mode": "manual_api_test"}, None)
        self.assertEqual(result["code"], "UNEXPECTED_ERROR")
        self.assertNotIn("sensitive", json.dumps(result))

    @patch.dict(os.environ, ENV, clear=True)
    def test_scheduled_events_cannot_run_test(self):
        with patch.object(handler, "manual_test") as run:
            for event in ({}, {"source": "aws.events"}, {"mode": "fetch"}, None):
                with self.assertRaisesRegex(RuntimeError, "NOT_CONFIGURED"):
                    handler.lambda_handler(event, None)
        run.assert_not_called()

    @patch.dict(os.environ, dict(ENV, DEPLOYMENT_STAGE="bootstrap"), clear=True)
    def test_test_requires_explicit_environment_gate(self):
        with self.assertRaisesRegex(RuntimeError, "NOT_CONFIGURED"):
            handler.lambda_handler({"mode": "manual_api_test"}, None)


if __name__ == "__main__":
    unittest.main()
