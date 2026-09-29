import importlib.util
import json
from pathlib import Path
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
import lambda_function as webhook

spec = importlib.util.spec_from_file_location("create_function", ROOT / "create_function.py")
create = importlib.util.module_from_spec(spec)
spec.loader.exec_module(create)

LOG_GROUP = "arn:aws:logs:us-east-1:377790490017:log-group:/aws/lambda/anyconnector-operations-webhook:*"


def policy(name):
    return json.loads((ROOT / "iam" / name).read_text())


class IamTests(unittest.TestCase):
    def test_runtime_covers_routes_and_quarantine_with_preapproved_mooyah_prefix(self):
        statements = policy("runtime-policy.json")["Statement"]
        [s3] = [s for s in statements if s["Action"] == "s3:PutObject"]
        landing = {webhook.LANDING_PREFIX.split("{folder}")[0].format(brand=brand)
                   for brand in webhook.ROUTES.values()}
        quarantine = webhook.QUARANTINE_PREFIX.split("{reason}")[0]
        bucket = create.ENVIRONMENT["S3_BUCKET"]
        # Mooyah landing access is already granted; no Mooyah route is enabled yet.
        approved = landing | {quarantine, "raw/landing/mooyah/operational/"}
        self.assertEqual(sorted(s3["Resource"]),
                         sorted(f"arn:aws:s3:::{bucket}/{prefix}*" for prefix in approved))
        self.assertEqual(quarantine, "raw/landing/quarantine/anyconnector/operational/")

    def test_runtime_secret_read_and_logs_are_scoped(self):
        statements = policy("runtime-policy.json")["Statement"]
        actions = set()
        for statement in statements:
            self.assertEqual(statement["Effect"], "Allow")
            actions.update([statement["Action"]] if isinstance(statement["Action"], str)
                           else statement["Action"])
        self.assertEqual(actions, {"s3:PutObject", "secretsmanager:GetSecretValue",
                                   "logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"})
        [secret] = [s for s in statements if s["Sid"] == "ReadAnyConnectorWebhookSecret"]
        self.assertEqual(secret["Action"], "secretsmanager:GetSecretValue")
        self.assertEqual(secret["Resource"],
                         "arn:aws:secretsmanager:us-east-1:377790490017:secret:anyconnector/webhook/secret-??????")
        [create_logs] = [s for s in statements if s["Sid"] == "CreateOperationsLogGroup"]
        self.assertEqual(create_logs["Resource"], LOG_GROUP.removesuffix(":*"))
        [logs] = [s for s in statements if s["Sid"] == "WriteOwnLogs"]
        self.assertEqual(logs["Resource"], LOG_GROUP)

    def test_trust_is_lambda_only(self):
        [statement] = policy("trust-policy.json")["Statement"]
        self.assertEqual(statement["Principal"], {"Service": "lambda.amazonaws.com"})
        self.assertEqual(statement["Action"], "sts:AssumeRole")

    def test_operator_is_limited_to_this_role_and_function(self):
        passing, managing = policy("operator-policy.json")["Statement"]
        self.assertEqual((passing["Action"], passing["Resource"]), ("iam:PassRole", create.ROLE))
        self.assertEqual(passing["Condition"],
                         {"StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}})
        self.assertEqual(managing["Resource"],
                         f"arn:aws:lambda:{create.REGION}:{create.ACCOUNT}:function:{create.FUNCTION}")
        self.assertTrue(all(action.startswith("lambda:") for action in managing["Action"]))

    def test_key_is_never_part_of_deployment_settings(self):
        self.assertNotIn("ANYCONNECTOR_OPERATIONS_KEY_ID", create.ENVIRONMENT)
        self.assertNotIn("ANYCONNECTOR_OPERATIONS_SHARED_SECRET", create.ENVIRONMENT)
        self.assertEqual(create.ENVIRONMENT, {
            "S3_BUCKET": "gcp-lake-dev", "S3_REGION": "us-west-1",
            "ANYCONNECTOR_SECRET_ID": "anyconnector/webhook/secret",
            "ANYCONNECTOR_SECRET_REGION": "us-east-1",
        })

    def test_admin_setup_embeds_the_deployable_policies(self):
        document = (ROOT / "ADMIN_SETUP.md").read_text()
        blocks = [json.loads(block) for block in re.findall(r"```json\n(.*?)\n```", document, re.S)]
        for path in sorted((ROOT / "iam").glob("*.json")):
            with self.subTest(policy=path.name):
                self.assertIn(json.loads(path.read_text()), blocks)


if __name__ == "__main__":
    unittest.main()
