import json
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]


def policy(name):
    return json.loads((ROOT / "iam" / name).read_text())


class AdminSetupTests(unittest.TestCase):
    def test_document_matches_all_policy_files(self):
        document = (ROOT / "ADMIN_SETUP.md").read_text()
        blocks = [json.loads(raw) for raw in re.findall(r"```json\n(.*?)\n```", document, re.S)]
        files = list((ROOT / "iam").glob("*.json"))
        self.assertEqual(len(files), 5)
        self.assertEqual(len(blocks), 5)
        for file in files:
            with self.subTest(file=file.name):
                self.assertIn(json.loads(file.read_text()), blocks)
        self.assertIn("PackageType=Zip", document)
        self.assertIn("worker.handler", document)
        self.assertFalse((ROOT / "iam/ecr-repository-policy.json").exists())
        self.assertFalse((ROOT / "iam/operator-image-policy.json").exists())

    def test_runtime_excludes_unneeded_services_and_raw_writes(self):
        raw_arn = "arn:aws:s3:::gcp-lake-dev/raw/landing/shopify/dbac/*"
        for statement in policy("runtime-policy.json")["Statement"]:
            actions = statement["Action"]
            actions = [actions] if isinstance(actions, str) else actions
            resources = statement["Resource"]
            resources = [resources] if isinstance(resources, str) else resources
            self.assertNotIn("*", resources)
            for action in actions:
                self.assertFalse(action.startswith(("ecr:", "sqs:", "secretsmanager:", "iam:")))
                self.assertNotIn(action, {"s3:DeleteObject", "glue:DeleteTable", "glue:CreateTable"})
            if raw_arn in resources:
                self.assertEqual(actions, ["s3:GetObject"])
        self.assertEqual(policy("runtime-trust-policy.json")["Statement"][0]["Principal"],
                         {"Service": "lambda.amazonaws.com"})

    def test_athena_execution_is_scoped_to_one_workgroup(self):
        grants = [s for s in policy("runtime-policy.json")["Statement"]
                  if s["Sid"] == "RunShopifyBronzeQueriesInETLWorkgroup"]
        self.assertEqual(len(grants), 1)
        self.assertEqual(set(grants[0]["Action"]), {
            "athena:StartQueryExecution", "athena:StopQueryExecution",
            "athena:GetQueryExecution", "athena:GetQueryResults",
            "athena:GetWorkGroup",
        })
        self.assertEqual(grants[0]["Resource"],
                         "arn:aws:athena:us-west-1:377790490017:workgroup/ETL_Workgroup")

    def test_s3_athena_results_access_matches_scoped_ezcater_grants(self):
        statements = {s["Sid"]: s for s in policy("runtime-policy.json")["Statement"]}
        listing = statements["ListAthenaResultsPrefix"]
        self.assertEqual(listing["Action"], "s3:ListBucket")
        self.assertEqual(listing["Resource"], "arn:aws:s3:::gcp-lake-dev")
        self.assertEqual(listing["Condition"], {
            "StringLike": {"s3:prefix": ["athena_results", "athena_results/*"]},
        })
        objects = statements["ReadWriteAthenaResults"]
        self.assertEqual(objects["Resource"], "arn:aws:s3:::gcp-lake-dev/athena_results/*")
        self.assertEqual(set(objects["Action"]), {
            "s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload",
            "s3:ListMultipartUploadParts",
        })

    def test_scheduler_only_invokes_bronze_function(self):
        statements = policy("scheduler-invoke-policy.json")["Statement"]
        self.assertEqual(len(statements), 1)
        self.assertEqual(statements[0]["Action"], "lambda:InvokeFunction")
        self.assertEqual(statements[0]["Resource"],
                         "arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-raw-to-bronze")
        trust = policy("scheduler-trust-policy.json")["Statement"][0]
        self.assertEqual(trust["Principal"], {"Service": "scheduler.amazonaws.com"})
        self.assertEqual(trust["Condition"]["StringEquals"], {
            "aws:SourceAccount": "377790490017",
            "aws:SourceArn": "arn:aws:scheduler:us-west-1:377790490017:schedule-group/default",
        })

    def test_operator_passrole_service_and_resource_pairs(self):
        statements = policy("operator-pass-roles-policy.json")["Statement"]
        self.assertEqual(len(statements), 2)
        expected = {
            "arn:aws:iam::377790490017:role/gcp-shopify-raw-to-bronze-role": "lambda.amazonaws.com",
            "arn:aws:iam::377790490017:role/gcp-shopify-raw-to-bronze-scheduler-role": "scheduler.amazonaws.com",
        }
        for statement in statements:
            self.assertEqual(statement["Action"], "iam:PassRole")
            self.assertEqual(statement["Condition"]["StringEquals"]["iam:PassedToService"],
                             expected[statement["Resource"]])


if __name__ == "__main__":
    unittest.main()
