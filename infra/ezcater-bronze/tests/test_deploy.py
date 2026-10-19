"""Deployment guards must fail before any Lambda mutation."""
import copy
from datetime import datetime
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from zoneinfo import ZoneInfo


SPEC = importlib.util.spec_from_file_location("ezcater_deploy", Path(__file__).parents[1] / "deploy.py")
deploy = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(deploy)
NOW = datetime(2026, 10, 19, 15, 0, tzinfo=ZoneInfo("America/Phoenix"))


class FakeAws:
    def __init__(self):
        self.rollback = b"original deployed package"
        self.config = {
            "FunctionArn": f"arn:aws:lambda:{deploy.REGION}:{deploy.ACCOUNT}:function:{deploy.FUNCTION}",
            "CodeSha256": deploy.digest(self.rollback), "RevisionId": "original-revision",
            "State": "Active", "LastUpdateStatus": "Successful", "Timeout": 900,
            "Environment": {"Variables": {"EXISTING_FLAG": "keep"}},
        }
        self.schedule = {
            "State": "ENABLED", "ScheduleExpression": "cron(30 5 * * ? *)",
            "ScheduleExpressionTimezone": "America/Phoenix",
            "FlexibleTimeWindow": {"Mode": "OFF"},
            "Target": {"Arn": self.config["FunctionArn"],
                       "RetryPolicy": {"MaximumEventAgeInSeconds": 3600}},
        }
        self.saved = {"pipeline_version": 2, "status": "succeeded", "brands": {
            "rusty_taco": {"status": "succeeded", "queries": {"validate": {"id": "query-1"}}},
        }}
        self.query_status = "SUCCEEDED"
        self.mutations = []
        self.state_reads = 0
        self.change_state = False

    def json(self, service, operation, **params):
        if (service, operation) == ("sts", "get-caller-identity"):
            return {"Account": deploy.ACCOUNT}
        if (service, operation) == ("lambda", "get-function"):
            return {"Configuration": copy.deepcopy(self.config), "Code": {"Location": "https://private.invalid/code"}}
        if (service, operation) == ("scheduler", "get-schedule"):
            return copy.deepcopy(self.schedule)
        if (service, operation) == ("athena", "batch-get-query-execution"):
            return {"QueryExecutions": [{"Status": {"State": self.query_status}}]}
        if (service, operation) == ("lambda", "get-function-configuration"):
            return copy.deepcopy(self.config)
        raise AssertionError((service, operation, params))

    def state(self):
        self.state_reads += 1
        if self.change_state and self.state_reads > 1:
            self.saved["changed_since_plan"] = True
        return json.dumps(self.saved).encode()

    def run(self, service, operation, *args):
        if (service, operation) != ("lambda", "update-function-code"):
            raise AssertionError((service, operation, args))
        self.mutations.append(args)
        body = Path(args[args.index("--zip-file") + 1].removeprefix("fileb://")).read_bytes()
        self.config["CodeSha256"] = deploy.digest(body)
        self.config["RevisionId"] = "new-revision"
        return json.dumps(self.config).encode()


class DeployTests(unittest.TestCase):
    def artifact(self, directory):
        source = Path(directory) / "source"
        source.mkdir()
        for name in deploy.FILES:
            path = source / name
            path.parent.mkdir(exist_ok=True)
            path.write_text("VALUE = 1\n" if name.endswith(".py") else "SELECT 1\n")
        body = deploy.build(source)
        path = Path(directory) / "replacement.zip"
        path.write_bytes(body)
        return source, path, body

    def test_deterministic_runtime_allowlist_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            source, path, body = self.artifact(directory)
            (source / "credentials.env").write_text("must not be packaged")
            self.assertEqual(body, deploy.build(source))
            with zipfile.ZipFile(io.BytesIO(body)) as archive:
                self.assertEqual(archive.namelist(), list(deploy.FILES))
            with self.assertRaises(FileExistsError):
                deploy.write_new(path, b"overwrite")

    def test_running_state_or_query_blocks_even_with_successful_root(self):
        aws = FakeAws()
        aws.saved["brands"]["rusty_taco"]["status"] = "running"
        with self.assertRaisesRegex(RuntimeError, "not idle"):
            deploy.inspect(aws, NOW)
        aws.saved["brands"]["rusty_taco"]["status"] = "succeeded"
        for status in ("RUNNING", "QUEUED"):
            aws.query_status = status
            with self.assertRaisesRegex(RuntimeError, "queued or running"):
                deploy.inspect(aws, NOW)
        self.assertEqual(aws.mutations, [])

    def test_guard_covers_scheduled_delivery_and_retry_window(self):
        aws = FakeAws()
        for hour, minute in ((5, 26), (5, 30), (6, 40)):
            with self.assertRaisesRegex(RuntimeError, "scheduler delivery"):
                deploy.inspect(aws, NOW.replace(hour=hour, minute=minute))
        deploy.inspect(aws, NOW.replace(hour=7, minute=0))

    def test_revision_or_state_change_prevents_update(self):
        with tempfile.TemporaryDirectory() as directory:
            _, path, _ = self.artifact(directory)
            aws = FakeAws()
            with self.assertRaisesRegex(RuntimeError, "SHA or revision changed"):
                deploy.deploy(aws, path, Path(directory) / "stale", aws.config["CodeSha256"], "stale", NOW)
            aws = FakeAws()
            aws.change_state = True
            with patch.object(deploy.urllib.request, "urlopen", return_value=io.BytesIO(aws.rollback)):
                with self.assertRaisesRegex(RuntimeError, "changed during preparation"):
                    deploy.deploy(aws, path, Path(directory) / "raced", aws.config["CodeSha256"],
                                  aws.config["RevisionId"], NOW)
            self.assertEqual(aws.mutations, [])

    def test_code_only_update_keeps_immutable_rollback_and_revision_condition(self):
        with tempfile.TemporaryDirectory() as directory:
            _, path, body = self.artifact(directory)
            aws = FakeAws()
            backup = Path(directory) / "backup"
            with patch.object(deploy.urllib.request, "urlopen", return_value=io.BytesIO(aws.rollback)):
                result = deploy.deploy(aws, path, backup, aws.config["CodeSha256"],
                                       aws.config["RevisionId"], NOW)
            self.assertEqual((backup / "original-lambda.zip").read_bytes(), aws.rollback)
            self.assertEqual((backup / "replacement-lambda.zip").read_bytes(), body)
            self.assertEqual(result["sha256"], deploy.digest(body))
            self.assertEqual(len(aws.mutations), 1)
            self.assertIn("original-revision", aws.mutations[0])
            self.assertNotIn("private.invalid", (backup / "original-metadata.json").read_text())
            self.assertEqual(aws.config["Environment"]["Variables"], {"EXISTING_FLAG": "keep"})


if __name__ == "__main__":
    unittest.main()
