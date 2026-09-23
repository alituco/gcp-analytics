import importlib.util
import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("configure_schedule", ROOT / "configure_schedule.py")
schedule = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schedule)


class ScheduleTests(unittest.TestCase):
    def test_recurring_defaults_disabled_and_has_exact_ingestion_target(self):
        config = schedule.definition()
        self.assertEqual(config["State"], "DISABLED")
        self.assertEqual(config["ScheduleExpression"], "cron(0 0,6,12,18 * * ? *)")
        self.assertEqual(config["ScheduleExpressionTimezone"], "UTC")
        self.assertEqual(config["GroupName"], "default")
        self.assertEqual(config["FlexibleTimeWindow"], {"Mode": "OFF"})
        self.assertEqual(json.loads(config["Target"]["Input"]), {"mode": "ingest_orders"})
        self.assertEqual(config["Target"]["RoleArn"], schedule.ROLE)
        self.assertEqual(config["Target"]["Arn"], schedule.TARGET)
        self.assertEqual(config["Target"]["RetryPolicy"], {
            "MaximumRetryAttempts": 3, "MaximumEventAgeInSeconds": 3600})

    def test_one_time_test_deletes_itself_and_uses_same_target(self):
        config = schedule.definition("test", "at(2026-09-24T01:00:00)", "ENABLED", True)
        self.assertEqual(config["State"], "ENABLED")
        self.assertEqual(config["ActionAfterCompletion"], "DELETE")
        self.assertEqual(config["Target"], schedule.definition()["Target"])

    def test_operator_permission_is_limited_to_passing_scheduler_role(self):
        policy = json.loads((ROOT / "iam" / "operator-pass-scheduler-role.json").read_text())
        self.assertEqual(len(policy["Statement"]), 1)
        statement = policy["Statement"][0]
        self.assertEqual(statement["Action"], "iam:PassRole")
        self.assertEqual(statement["Resource"], schedule.ROLE)
        self.assertEqual(statement["Condition"], {
            "StringEquals": {"iam:PassedToService": "scheduler.amazonaws.com"}})


if __name__ == "__main__":
    unittest.main()
