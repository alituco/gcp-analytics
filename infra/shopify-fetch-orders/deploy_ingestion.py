"""Deploy the manually invoked S3 ingestion and optionally run one bounded batch."""

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parent
ACCOUNT = "377790490017"
FUNCTION = "gcp-shopify-fetch-orders"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/gcp-shopify-fetch-orders-role"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-code-sha256", required=True)
    parser.add_argument("--profile", default="default")
    parser.add_argument("--invoke", action="store_true")
    args = parser.parse_args()
    base = ["aws", "--profile", args.profile, "--region", "us-west-1"]

    def call(*parts):
        return json.loads(subprocess.check_output(base + list(parts) + ["--output", "json"]))

    def wait():
        subprocess.run(base + ["lambda", "wait", "function-updated-v2",
                              "--function-name", FUNCTION], check=True)

    if call("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise SystemExit("Unexpected AWS account")
    if call("s3api", "get-bucket-location", "--bucket", "gcp-lake-dev")["LocationConstraint"] != "us-west-1":
        raise SystemExit("Unexpected bucket region")
    config = call("lambda", "get-function-configuration", "--function-name", FUNCTION)
    if (config["Role"] != ROLE or config["State"] != "Active"
            or config.get("LastUpdateStatus") != "Successful"
            or config["CodeSha256"] != args.expected_code_sha256):
        raise SystemExit("Unexpected Lambda role, state, or code revision")
    env = dict(config.get("Environment", {}).get("Variables", {}))
    if (env.get("SHOPIFY_SHOP_DOMAIN") != "dunn-brothers-coffee.myshopify.com"
            or env.get("LANDING_BUCKET") != "gcp-lake-dev"
            or env.get("LANDING_PREFIX") != "raw/landing/shopify/dbac/"
            or env.get("SHOPIFY_API_VERSION") != "2026-07"
            or env.get("SHOPIFY_SECRET_REGION") != "us-east-1"
            or env.get("SHOPIFY_SECRET_ARN") != "arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7"):
        raise SystemExit("Unexpected Shopify or S3 configuration")
    checkpoint = "raw/landing/shopify/dbac/_control/fetch-state.json"
    if not env.get("SHOPIFY_INITIAL_START_UTC"):
        existing = call("s3api", "list-objects-v2", "--bucket", "gcp-lake-dev",
                        "--prefix", checkpoint, "--max-keys", "1")
        if any(item["Key"] == checkpoint for item in existing.get("Contents", [])):
            raise SystemExit("Existing checkpoint needs its original coverage-start configuration")
        initial = datetime.now(timezone.utc) - timedelta(hours=24)
        env["SHOPIFY_INITIAL_START_UTC"] = initial.isoformat(timespec="seconds").replace("+00:00", "Z")
    env.update({"DEPLOYMENT_STAGE": "manual_ingestion", "CHECKPOINT_KEY": checkpoint,
                "COMPLETION_PREFIX": "raw/landing/shopify/dbac/_control/completed/"})
    with tempfile.TemporaryDirectory(prefix="shopify-ingestion-") as temporary:
        directory = Path(temporary)
        environment = directory / "environment.json"
        environment.write_text(json.dumps({"Variables": env}))
        environment.chmod(0o600)
        call("lambda", "update-function-configuration", "--function-name", FUNCTION,
             "--revision-id", config["RevisionId"], "--timeout", "300", "--memory-size", "256",
             "--description", "Manual incremental Shopify orders to S3; scheduler not enabled",
             "--environment", f"file://{environment}")
        wait()
        config = call("lambda", "get-function-configuration", "--function-name", FUNCTION)
        if config["CodeSha256"] != args.expected_code_sha256:
            raise SystemExit("Code changed during deployment; refusing to overwrite it")
        archive = directory / "ingestion.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
            for source in sorted((ROOT / "src").glob("*.py")):
                package.write(source, source.name)
        deployed = call("lambda", "update-function-code", "--function-name", FUNCTION,
                        "--revision-id", config["RevisionId"], "--zip-file", f"fileb://{archive}")
        print(json.dumps({"codeSha256": deployed["CodeSha256"],
                          "initialStart": env["SHOPIFY_INITIAL_START_UTC"]}), flush=True)
        wait()
        if args.invoke:
            output = directory / "result.json"
            invocation = call("lambda", "invoke", "--function-name", FUNCTION,
                              "--invocation-type", "RequestResponse", "--cli-read-timeout", "330",
                              "--cli-binary-format", "raw-in-base64-out",
                              "--payload", '{"mode":"ingest_orders"}', str(output))
            result = json.loads(output.read_text())
            if invocation.get("FunctionError"):
                message = result.get("errorMessage", "")
                if message.startswith("SHOPIFY_INGESTION_FAILED:"):
                    print(message)
                raise SystemExit("Ingestion failed; inspect the sanitized Lambda diagnostics")
            print(json.dumps(result, indent=2))
            if not result.get("ok"):
                raise SystemExit(1)


if __name__ == "__main__":
    main()
