"""Deploy and invoke an explicit read-only Shopify sample test. No scheduling."""

import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


ACCOUNT = "377790490017"
REGION = "us-west-1"
FUNCTION = "gcp-shopify-fetch-orders"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/gcp-shopify-fetch-orders-role"
ROOT = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-code-sha256", required=True)
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()
    base = ["aws", "--profile", args.profile, "--region", REGION]

    def call(*arguments):
        return json.loads(subprocess.check_output(
            base + list(arguments) + ["--output", "json"]
        ))

    def wait():
        subprocess.run(base + ["lambda", "wait", "function-updated-v2",
                              "--function-name", FUNCTION], check=True)

    if call("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise SystemExit("Refusing test: unexpected account")
    config = call("lambda", "get-function-configuration", "--function-name", FUNCTION)
    if config["Role"] != ROLE or config["State"] != "Active":
        raise SystemExit("Refusing test: expected dedicated role and active Lambda")
    if config["CodeSha256"] != args.expected_code_sha256:
        raise SystemExit("Refusing deployment: Lambda code changed since inspection")
    if config.get("LastUpdateStatus") != "Successful":
        raise SystemExit("Refusing deployment: Lambda update is not complete")
    env = dict(config.get("Environment", {}).get("Variables", {}))
    if env.get("SHOPIFY_SHOP_DOMAIN") != "dunn-brothers-coffee.myshopify.com":
        raise SystemExit("Refusing test: unexpected Shopify shop")
    env.update({
        "SHOPIFY_SECRET_ARN": "arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7",
        "SHOPIFY_SECRET_REGION": "us-east-1",
        "DEPLOYMENT_STAGE": "manual_test",
    })
    # Do not print the environment or use local Shopify credentials.
    with tempfile.TemporaryDirectory(prefix="shopify-manual-api-") as temporary:
        directory = Path(temporary)
        environment_file = directory / "environment.json"
        environment_file.write_text(json.dumps({"Variables": env}))
        environment_file.chmod(0o600)
        call("lambda", "update-function-configuration", "--function-name", FUNCTION,
             "--revision-id", config["RevisionId"],
             "--description", "Manual Shopify API test only; scheduled ingestion not implemented",
             "--environment", f"file://{environment_file}")
        wait()
        config = call("lambda", "get-function-configuration", "--function-name", FUNCTION)
        if config["CodeSha256"] != args.expected_code_sha256:
            raise SystemExit("Refusing deployment: Lambda code changed during configuration")
        archive = directory / "manual-test.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
            for source in sorted((ROOT / "src").glob("*.py")):
                package.write(source, source.name)
        deployed = call("lambda", "update-function-code", "--function-name", FUNCTION,
                        "--revision-id", config["RevisionId"],
                        "--zip-file", f"fileb://{archive}")
        print(json.dumps({"deployedCodeSha256": deployed["CodeSha256"]}))
        wait()
        result_file = directory / "response.json"
        invocation = call("lambda", "invoke", "--function-name", FUNCTION,
                          "--invocation-type", "RequestResponse",
                          "--cli-binary-format", "raw-in-base64-out",
                          "--payload", '{"mode":"manual_api_test"}', str(result_file))
        if invocation.get("FunctionError"):
            # Function exceptions might contain unknown runtime internals.
            raise SystemExit("Lambda invocation failed; inspect sanitized CloudWatch diagnostics")
        result = json.loads(result_file.read_text())
        print(json.dumps(result, indent=2))
        if not result.get("ok"):
            raise SystemExit(1)


if __name__ == "__main__":
    main()
