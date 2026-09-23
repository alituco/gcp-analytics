"""Create ONLY a new, unscheduled placeholder; never replace deployed code."""

import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


ACCOUNT = "377790490017"
REGION = "us-west-1"
FUNCTION = "gcp-shopify-fetch-orders"
ROOT = Path(__file__).resolve().parent
ENVIRONMENT = {
    "DEPLOYMENT_STAGE": "bootstrap",
    "BRAND": "dbac",
    "SHOPIFY_SHOP_DOMAIN": "dunn-brothers-coffee.myshopify.com",
    "SHOPIFY_API_VERSION": "2026-07",
    "SHOPIFY_SECRET_ARN": "arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7",
    "SHOPIFY_SECRET_REGION": "us-east-1",
    "LANDING_BUCKET": "gcp-lake-dev",
    "LANDING_PREFIX": "raw/landing/shopify/dbac/",
    "CHECKPOINT_KEY": "raw/landing/shopify/dbac/_control/fetch-state.json",
    "COMPLETION_PREFIX": "raw/landing/shopify/dbac/_control/completed/",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role-arn", required=True)
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()
    if not args.role_arn.startswith(f"arn:aws:iam::{ACCOUNT}:role/"):
        raise SystemExit("Execution role must belong to the expected account")
    command = ["aws", "--profile", args.profile, "--region", REGION]
    identity = json.loads(subprocess.check_output(
        command + ["sts", "get-caller-identity", "--output", "json"]
    ))
    if identity["Account"] != ACCOUNT:
        raise SystemExit("Refusing deployment: unexpected AWS account")
    location = json.loads(subprocess.check_output(
        command + ["s3api", "get-bucket-location", "--bucket", "gcp-lake-dev",
                   "--output", "json"]
    ))
    if location["LocationConstraint"] != REGION:
        raise SystemExit("Refusing deployment: unexpected landing bucket region")
    # TemporaryDirectory cleans up only its own generated deployment archive.
    with tempfile.TemporaryDirectory(prefix="shopify-lambda-bootstrap-") as build:
        archive = Path(build) / "bootstrap.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
            package.write(ROOT / "src" / "handler.py", "handler.py")
        subprocess.run(command + [
            "lambda", "create-function", "--function-name", FUNCTION,
            "--description", "BOOTSTRAP ONLY: Shopify raw order fetcher; IAM, secret and fetch implementation pending",
            "--runtime", "python3.12", "--architectures", "arm64",
            "--handler", "handler.lambda_handler", "--role", args.role_arn,
            "--memory-size", "128", "--timeout", "30",
            "--zip-file", f"fileb://{archive}",
            "--environment", json.dumps({"Variables": ENVIRONMENT}),
            "--query", "{Name:FunctionName,ARN:FunctionArn,State:State,Role:Role}",
            "--output", "json"
        ], check=True)
    subprocess.run(command + ["lambda", "wait", "function-active-v2",
                              "--function-name", FUNCTION], check=True)


if __name__ == "__main__":
    main()
