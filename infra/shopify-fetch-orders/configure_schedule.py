"""Configure Shopify scheduling in phases; enable only after a verified test run."""

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import tempfile


ACCOUNT = "377790490017"
REGION = "us-west-1"
FUNCTION = "gcp-shopify-fetch-orders"
NAME = "gcp-shopify-fetch-orders-six-hourly"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/gcp-shopify-fetch-orders-scheduler-role"
TARGET = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}"
ROOT = Path(__file__).resolve().parent


def definition(name=NAME, expression="cron(0 0,6,12,18 * * ? *)", state="DISABLED", once=False):
    return {
        "Name": name, "GroupName": "default",
        "Description": "Shopify DBAC incremental orders to S3" + (" scheduled test" if once else " every six hours UTC"),
        "ScheduleExpression": expression, "ScheduleExpressionTimezone": "UTC",
        "FlexibleTimeWindow": {"Mode": "OFF"}, "State": state,
        "ActionAfterCompletion": "DELETE" if once else "NONE",
        "Target": {"Arn": TARGET, "RoleArn": ROLE,
                   "Input": json.dumps({"mode": "ingest_orders"}),
                   "RetryPolicy": {"MaximumRetryAttempts": 3, "MaximumEventAgeInSeconds": 3600}},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["prepare", "test", "enable", "disable"])
    parser.add_argument("--verified-completion-key")
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()
    base = ["aws", "--profile", args.profile, "--region", REGION]

    def call(*parts):
        output = subprocess.check_output(base + list(parts) + ["--output", "json"])
        return json.loads(output) if output.strip() else {}

    def configuration(operation, config):
        with tempfile.TemporaryDirectory(prefix="shopify-schedule-") as directory:
            file = Path(directory) / "configuration.json"
            file.write_text(json.dumps(config))
            return call("scheduler", operation, "--cli-input-json", f"file://{file}")

    if call("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise SystemExit("Unexpected AWS account")
    function = call("lambda", "get-function-configuration", "--function-name", FUNCTION)
    env = function.get("Environment", {}).get("Variables", {})
    if (function["State"] != "Active" or function["LastUpdateStatus"] != "Successful"
            or function["Role"] != f"arn:aws:iam::{ACCOUNT}:role/gcp-shopify-fetch-orders-role"
            or env.get("DEPLOYMENT_STAGE") != "manual_ingestion"
            or env.get("LANDING_PREFIX") != "raw/landing/shopify/dbac/"
            or env.get("LANDING_BUCKET") != "gcp-lake-dev"
            or env.get("SHOPIFY_SHOP_DOMAIN") != "dunn-brothers-coffee.myshopify.com"):
        raise SystemExit("Lambda is not configured for the intended ingestion")

    if args.phase == "prepare":
        role = call("iam", "get-role", "--role-name", "gcp-shopify-fetch-orders-scheduler-role")["Role"]
        expected = json.loads((ROOT / "iam" / "scheduler-trust-policy.json").read_text())
        if role["Arn"] != ROLE or role["AssumeRolePolicyDocument"] != expected:
            raise SystemExit("Unexpected scheduler trust policy")
        policies = call("iam", "list-role-policies", "--role-name", "gcp-shopify-fetch-orders-scheduler-role")["PolicyNames"]
        expected_policy = json.loads((ROOT / "iam" / "scheduler-invoke-policy.json").read_text())
        if not any(call("iam", "get-role-policy", "--role-name", "gcp-shopify-fetch-orders-scheduler-role",
                        "--policy-name", name)["PolicyDocument"] == expected_policy for name in policies):
            raise SystemExit("Expected Lambda invocation grant not found")
        existing = call("scheduler", "list-schedules", "--group-name", "default", "--name-prefix", NAME)
        if any(item["Name"] == NAME for item in existing.get("Schedules", [])):
            raise SystemExit("Recurring schedule already exists; inspect it before changing configuration")
        # Existing destinations must not be replaced silently.
        configs = call("lambda", "list-function-event-invoke-configs", "--function-name", FUNCTION)
        if any(item.get("DestinationConfig") and any(item["DestinationConfig"].values())
               for item in configs.get("FunctionEventInvokeConfigs", [])):
            raise SystemExit("Existing Lambda destinations require review before replacement")
        call("lambda", "put-function-event-invoke-config", "--function-name", FUNCTION,
             "--maximum-retry-attempts", "2", "--maximum-event-age-in-seconds", "3600")
        for metric in ("Errors", "Throttles", "AsyncEventsDropped"):
            call("cloudwatch", "put-metric-alarm", "--alarm-name", f"{FUNCTION}-{metric}",
                 "--alarm-description", f"Shopify Lambda {metric}; inspect logs and checkpoint. Console alarm, no notification destination.",
                 "--namespace", "AWS/Lambda", "--metric-name", metric,
                 "--dimensions", f"Name=FunctionName,Value={FUNCTION}",
                 "--statistic", "Sum", "--period", "300", "--evaluation-periods", "1",
                 "--threshold", "1", "--comparison-operator", "GreaterThanOrEqualToThreshold",
                 "--treat-missing-data", "notBreaching")
        # Scheduler metrics are available per group, not per individual schedule.
        call("cloudwatch", "put-metric-alarm", "--alarm-name", f"{FUNCTION}-default-group-delivery-dropped",
             "--alarm-description", "Dropped delivery in Scheduler default group; includes other schedules in that group. No notifications configured.",
             "--namespace", "AWS/Scheduler", "--metric-name", "InvocationDroppedCount",
             "--dimensions", "Name=ScheduleGroup,Value=default", "--statistic", "Sum",
             "--period", "300", "--evaluation-periods", "1", "--threshold", "1",
             "--comparison-operator", "GreaterThanOrEqualToThreshold", "--treat-missing-data", "notBreaching")
        print(json.dumps(configuration("create-schedule", definition()), indent=2))
    elif args.phase == "test":
        recurring = call("scheduler", "get-schedule", "--group-name", "default", "--name", NAME)
        if recurring["State"] != "DISABLED":
            raise SystemExit("Disable recurring schedule before one-time validation")
        now = datetime.now(timezone.utc)
        when = (now + timedelta(minutes=2)).replace(second=0, microsecond=0)
        name = "gcp-shopify-fetch-orders-test-" + now.strftime("%Y%m%d%H%M%S")
        config = definition(name, "at(" + when.strftime("%Y-%m-%dT%H:%M:%S") + ")", "ENABLED", True)
        result = configuration("create-schedule", config)
        print(json.dumps({**result, "testName": name, "scheduledForUtc": when.isoformat()}, indent=2))
    else:
        current = call("scheduler", "get-schedule", "--group-name", "default", "--name", NAME)
        expected = definition()
        for field in ("Target", "ScheduleExpression", "ScheduleExpressionTimezone", "FlexibleTimeWindow"):
            if current[field] != expected[field]:
                raise SystemExit("Schedule configuration changed; inspect before changing state")
        if args.phase == "enable":
            if not args.verified_completion_key:
                raise SystemExit("A verified scheduled-test completion key is required")
            subprocess.run(["python3", str(ROOT / "verify_ingestion.py"), "--profile", args.profile,
                            "--completion-key", args.verified_completion_key], check=True)
        config = definition(state="ENABLED" if args.phase == "enable" else "DISABLED")
        print(json.dumps(configuration("update-schedule", config), indent=2))


if __name__ == "__main__":
    main()
