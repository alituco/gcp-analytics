import importlib.util
import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("bootstrap", ROOT / "create_bootstrap.py")
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)


class LayoutTests(unittest.TestCase):
    def test_secret_policy_and_region_match_configured_arn(self):
        settings = bootstrap.ENVIRONMENT
        arn = settings["SHOPIFY_SECRET_ARN"]
        self.assertEqual(arn.split(":")[3], settings["SHOPIFY_SECRET_REGION"])
        self.assertEqual(settings["SHOPIFY_SECRET_REGION"], "us-east-1")
        self.assertEqual(bootstrap.REGION, "us-west-1")
        policy = json.loads((ROOT / "iam/runtime-policy.template.json").read_text())
        secrets = [s for s in policy["Statement"] if s["Action"] == "secretsmanager:GetSecretValue"]
        self.assertEqual(len(secrets), 1)
        self.assertEqual(secrets[0]["Resource"], arn)
        self.assertNotIn("*", arn)

    def test_progress_stays_under_brand_landing_root(self):
        settings = bootstrap.ENVIRONMENT
        root = "raw/landing/shopify/dbac/"
        self.assertEqual(settings["LANDING_PREFIX"], root)
        self.assertEqual(settings["CHECKPOINT_KEY"], root + "_control/fetch-state.json")
        self.assertEqual(settings["COMPLETION_PREFIX"], root + "_control/completed/")

    def test_s3_permissions_stay_under_brand_landing_root(self):
        policy = json.loads((ROOT / "iam/runtime-policy.template.json").read_text())
        root = bootstrap.ENVIRONMENT["LANDING_PREFIX"]
        bucket = bootstrap.ENVIRONMENT["LANDING_BUCKET"]
        for statement in policy["Statement"]:
            actions = statement["Action"]
            actions = [actions] if isinstance(actions, str) else actions
            if not any(action.startswith("s3:") for action in actions):
                continue
            with self.subTest(statement=statement["Sid"]):
                if "s3:ListBucket" in actions:
                    self.assertEqual(statement["Resource"], f"arn:aws:s3:::{bucket}")
                    self.assertEqual(
                        statement["Condition"]["StringLike"]["s3:prefix"],
                        root + "_control/*",
                    )
                else:
                    self.assertTrue(statement["Resource"].startswith(f"arn:aws:s3:::{bucket}/{root}"))
                    self.assertNotIn("s3:DeleteObject", actions)

    def test_checkpoint_read_is_only_for_control_subfolder(self):
        policy = json.loads((ROOT / "iam/runtime-policy.template.json").read_text())
        readable = [s for s in policy["Statement"] if "s3:GetObject" in s["Action"]]
        self.assertEqual(len(readable), 1)
        self.assertEqual(
            readable[0]["Resource"],
            "arn:aws:s3:::gcp-lake-dev/raw/landing/shopify/dbac/_control/*",
        )


if __name__ == "__main__":
    unittest.main()
