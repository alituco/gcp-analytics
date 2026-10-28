"""Update this webhook's code only; preserve all environment variables and credentials."""

import argparse
import json
import subprocess
import tempfile

from create_function import FUNCTION, ROLE, SECRET_ENVIRONMENT, STORAGE_ENVIRONMENT, aws, build


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-code-sha256", required=True,
                        help="Current deployed CodeSha256, to avoid overwriting another deployment")
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()
    base, call = aws(args.profile)
    config = call("lambda", "get-function-configuration", "--function-name", FUNCTION)
    env = config.get("Environment", {}).get("Variables", {})
    if (config["Role"] != ROLE or config["State"] != "Active"
            or config.get("LastUpdateStatus") != "Successful"
            or config.get("Runtime") != "python3.14"
            or config.get("Architectures") != ["arm64"]
            or config["CodeSha256"] != args.expected_code_sha256
            or any(env.get(name) != value for name, value in
                   {**STORAGE_ENVIRONMENT, **SECRET_ENVIRONMENT}.items())):
        raise SystemExit("Unexpected Lambda role, state, runtime, code revision, S3 or secret settings")
    with tempfile.TemporaryDirectory(prefix="anyconnector-checks-") as directory:
        deployed = call("lambda", "update-function-code", "--function-name", FUNCTION,
                        "--revision-id", config["RevisionId"],
                        "--zip-file", f"fileb://{build(directory)}")
    print(json.dumps({"CodeSha256": deployed["CodeSha256"]}))
    subprocess.run(base + ["lambda", "wait", "function-updated",
                           "--function-name", FUNCTION], check=True)


if __name__ == "__main__":
    main()
