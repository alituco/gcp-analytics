"""Create the multi-brand AnyConnector checks Lambda; never replace an existing function."""

import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


ACCOUNT = "377790490017"
REGION = "us-east-1"
FUNCTION = "anyconnector-checks-webhook"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/anyconnector-checks-webhook-role"
ROOT = Path(__file__).resolve().parent
STORAGE_ENVIRONMENT = {"S3_BUCKET": "gcp-lake-dev", "S3_REGION": "us-west-1"}
SECRET_ENVIRONMENT = {
    "ANYCONNECTOR_SECRET_ID": "anyconnector/webhook/secret",
    "ANYCONNECTOR_SECRET_REGION": REGION,
}
ENVIRONMENT = {
    **STORAGE_ENVIRONMENT,
    **SECRET_ENVIRONMENT,
    "ANYCONNECTOR_BRANDS": json.dumps({
        "mooyah": {"client_names": ["MOOYAH", "MOOYAH_BURGER"],
                   "packet_types": ["POSTRANS"]}
    }, separators=(",", ":")),
}


def build(directory):
    archive = Path(directory) / "function.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
        package.write(ROOT / "src" / "lambda_function.py", "lambda_function.py")
    return archive


def aws(profile):
    base = ["aws", "--profile", profile, "--region", REGION]

    def call(*parts):
        return json.loads(subprocess.check_output(base + list(parts) + ["--output", "json"]))

    if call("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise SystemExit("Refusing deployment: unexpected AWS account")
    location = call("s3api", "get-bucket-location", "--bucket", STORAGE_ENVIRONMENT["S3_BUCKET"])
    if location["LocationConstraint"] != STORAGE_ENVIRONMENT["S3_REGION"]:
        raise SystemExit("Refusing deployment: unexpected landing bucket region")
    return base, call


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()
    base, call = aws(args.profile)
    with tempfile.TemporaryDirectory(prefix="anyconnector-checks-") as directory:
        created = call(
            "lambda", "create-function", "--function-name", FUNCTION,
            "--description", "Authenticated multi-brand AnyConnector checks to raw/landing/<brand>/",
            "--runtime", "python3.14", "--architectures", "arm64",
            "--handler", "lambda_function.lambda_handler", "--role", ROLE,
            "--memory-size", "256", "--timeout", "10",
            "--zip-file", f"fileb://{build(directory)}",
            "--environment", json.dumps({"Variables": ENVIRONMENT}),
        )
    print(json.dumps({"FunctionArn": created["FunctionArn"], "CodeSha256": created["CodeSha256"]}))
    subprocess.run(base + ["lambda", "wait", "function-active",
                           "--function-name", FUNCTION], check=True)
    print("Created with the shared Secrets Manager reference. Requests fail closed until "
          "anyconnector/webhook/secret contains valid keyId and sharedSecret credentials.")


if __name__ == "__main__":
    main()
