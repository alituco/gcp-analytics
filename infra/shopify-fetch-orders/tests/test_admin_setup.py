import json
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]


class AdminSetupTests(unittest.TestCase):
    def test_embedded_policies_match_deployable_files(self):
        document = (ROOT / "ADMIN_SETUP.md").read_text()
        blocks = [json.loads(block) for block in re.findall(r"```json\n(.*?)\n```", document, re.S)]
        for filename in (
            "trust-policy.json", "runtime-policy.template.json",
            "scheduler-trust-policy.json", "scheduler-invoke-policy.json",
        ):
            with self.subTest(filename=filename):
                self.assertIn(json.loads((ROOT / "iam" / filename).read_text()), blocks)

    def test_scheduler_can_only_invoke_fetcher(self):
        policy = json.loads((ROOT / "iam/scheduler-invoke-policy.json").read_text())
        self.assertEqual(len(policy["Statement"]), 1)
        statement = policy["Statement"][0]
        self.assertEqual(statement["Action"], "lambda:InvokeFunction")
        self.assertEqual(statement["Effect"], "Allow")
        self.assertEqual(statement["Resource"], "arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-fetch-orders")

    def test_scheduler_trust_scoped_to_account_and_group(self):
        policy = json.loads((ROOT / "iam/scheduler-trust-policy.json").read_text())
        self.assertEqual(len(policy["Statement"]), 1)
        statement = policy["Statement"][0]
        self.assertEqual(statement["Principal"], {"Service": "scheduler.amazonaws.com"})
        self.assertEqual(statement["Action"], "sts:AssumeRole")
        self.assertEqual(statement["Condition"]["StringEquals"], {
            "aws:SourceAccount": "377790490017",
            "aws:SourceArn": "arn:aws:scheduler:us-west-1:377790490017:schedule-group/default",
        })


if __name__ == "__main__":
    unittest.main()
