#!/usr/bin/env bash
set -euo pipefail

AWS_BIN="${AWS_BIN:-aws}"
AWS_REGION_NAME="${AWS_REGION_NAME:-us-west-1}"
FUNCTION_NAME="${FUNCTION_NAME:-gcp-olo-silver-materializer}"
RUNTIME_ROLE_NAME="${RUNTIME_ROLE_NAME:-gcp-olo-silver-materializer-runtime}"
SCHEDULER_ROLE_NAME="${SCHEDULER_ROLE_NAME:-gcp-olo-silver-materializer-scheduler}"
SCHEDULE_NAME="${SCHEDULE_NAME:-gcp-olo-silver-materializer-daily}"
SCHEDULE_EXPRESSION="${SCHEDULE_EXPRESSION:-cron(0 14 * * ? *)}"
SCHEDULE_TIMEZONE="${SCHEDULE_TIMEZONE:-America/Los_Angeles}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_PATH="$(mktemp).zip"
TARGET_PATH="$(mktemp)"
INVOKE_OUTPUT="$(mktemp)"

cleanup() {
  rm -f "$PACKAGE_PATH" "$TARGET_PATH" "$INVOKE_OUTPUT"
}
trap cleanup EXIT

ensure_role() {
  local role_name="$1"
  local trust_policy="$2"

  if ! "$AWS_BIN" iam get-role --role-name "$role_name" >/dev/null 2>&1; then
    "$AWS_BIN" iam create-role \
      --role-name "$role_name" \
      --assume-role-policy-document "file://$trust_policy" \
      >/dev/null
  fi
  "$AWS_BIN" iam wait role-exists --role-name "$role_name"
}

ensure_role \
  "$RUNTIME_ROLE_NAME" \
  "$SCRIPT_DIR/iam/lambda-trust-policy.json"

"$AWS_BIN" iam attach-role-policy \
  --role-name "$RUNTIME_ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole

"$AWS_BIN" iam put-role-policy \
  --role-name "$RUNTIME_ROLE_NAME" \
  --policy-name OloSilverMaterialization \
  --policy-document "file://$SCRIPT_DIR/iam/runtime-policy.json"

RUNTIME_ROLE_ARN="$($AWS_BIN iam get-role \
  --role-name "$RUNTIME_ROLE_NAME" \
  --query 'Role.Arn' \
  --output text)"

python3 -c '
import pathlib
import sys
import zipfile

source = pathlib.Path(sys.argv[1])
target = pathlib.Path(sys.argv[2])
with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
    for name in ("handler.py", "materialization.py"):
        archive.write(source / name, name)
' "$SCRIPT_DIR/lambda" "$PACKAGE_PATH"

if "$AWS_BIN" lambda get-function \
  --region "$AWS_REGION_NAME" \
  --function-name "$FUNCTION_NAME" \
  >/dev/null 2>&1; then
  "$AWS_BIN" lambda update-function-code \
    --region "$AWS_REGION_NAME" \
    --function-name "$FUNCTION_NAME" \
    --zip-file "fileb://$PACKAGE_PATH" \
    >/dev/null
  "$AWS_BIN" lambda wait function-updated-v2 \
    --region "$AWS_REGION_NAME" \
    --function-name "$FUNCTION_NAME"
  "$AWS_BIN" lambda update-function-configuration \
    --region "$AWS_REGION_NAME" \
    --function-name "$FUNCTION_NAME" \
    --role "$RUNTIME_ROLE_ARN" \
    --runtime python3.12 \
    --architectures arm64 \
    --handler handler.lambda_handler \
    --timeout 900 \
    --memory-size 512 \
    --description "Preserves every Olo bronze entity in separate Silver Iceberg tables" \
    --environment 'Variables={ATHENA_WORKGROUP=ETL_Workgroup,ATHENA_DATABASE=gcp_silver,LOOKBACK_DAYS=7}' \
    >/dev/null
  "$AWS_BIN" lambda wait function-updated-v2 \
    --region "$AWS_REGION_NAME" \
    --function-name "$FUNCTION_NAME"
else
  "$AWS_BIN" lambda create-function \
    --region "$AWS_REGION_NAME" \
    --function-name "$FUNCTION_NAME" \
    --runtime python3.12 \
    --architectures arm64 \
    --handler handler.lambda_handler \
    --role "$RUNTIME_ROLE_ARN" \
    --zip-file "fileb://$PACKAGE_PATH" \
    --timeout 900 \
    --memory-size 512 \
    --description "Preserves every Olo bronze entity in separate Silver Iceberg tables" \
    --environment 'Variables={ATHENA_WORKGROUP=ETL_Workgroup,ATHENA_DATABASE=gcp_silver,LOOKBACK_DAYS=7}' \
    >/dev/null
fi

"$AWS_BIN" lambda wait function-active-v2 \
  --region "$AWS_REGION_NAME" \
  --function-name "$FUNCTION_NAME"

ensure_role \
  "$SCHEDULER_ROLE_NAME" \
  "$SCRIPT_DIR/iam/scheduler-trust-policy.json"

"$AWS_BIN" iam put-role-policy \
  --role-name "$SCHEDULER_ROLE_NAME" \
  --policy-name InvokeOloSilverMaterializer \
  --policy-document "file://$SCRIPT_DIR/iam/scheduler-policy.json"

SCHEDULER_ROLE_ARN="$($AWS_BIN iam get-role \
  --role-name "$SCHEDULER_ROLE_NAME" \
  --query 'Role.Arn' \
  --output text)"
FUNCTION_ARN="$($AWS_BIN lambda get-function \
  --region "$AWS_REGION_NAME" \
  --function-name "$FUNCTION_NAME" \
  --query 'Configuration.FunctionArn' \
  --output text)"

python3 -c '
import json
import pathlib
import sys

target = {
    "Arn": sys.argv[1],
    "RoleArn": sys.argv[2],
    "Input": json.dumps({"mode": "incremental"}),
    "RetryPolicy": {
        "MaximumEventAgeInSeconds": 3600,
        "MaximumRetryAttempts": 1,
    },
}
pathlib.Path(sys.argv[3]).write_text(json.dumps(target))
' "$FUNCTION_ARN" "$SCHEDULER_ROLE_ARN" "$TARGET_PATH"

if "$AWS_BIN" scheduler get-schedule \
  --region "$AWS_REGION_NAME" \
  --name "$SCHEDULE_NAME" \
  >/dev/null 2>&1; then
  "$AWS_BIN" scheduler update-schedule \
    --region "$AWS_REGION_NAME" \
    --name "$SCHEDULE_NAME" \
    --description "Refresh Olo Silver after the daily Olo Bronze run" \
    --state ENABLED \
    --schedule-expression "$SCHEDULE_EXPRESSION" \
    --schedule-expression-timezone "$SCHEDULE_TIMEZONE" \
    --flexible-time-window Mode=OFF \
    --target "file://$TARGET_PATH" \
    >/dev/null
else
  "$AWS_BIN" scheduler create-schedule \
    --region "$AWS_REGION_NAME" \
    --name "$SCHEDULE_NAME" \
    --description "Refresh Olo Silver after the daily Olo Bronze run" \
    --state ENABLED \
    --schedule-expression "$SCHEDULE_EXPRESSION" \
    --schedule-expression-timezone "$SCHEDULE_TIMEZONE" \
    --flexible-time-window Mode=OFF \
    --target "file://$TARGET_PATH" \
    >/dev/null
fi

"$AWS_BIN" lambda invoke \
  --region "$AWS_REGION_NAME" \
  --function-name "$FUNCTION_NAME" \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"bootstrap"}' \
  "$INVOKE_OUTPUT" \
  >/dev/null

python3 -c '
import json
import pathlib
import sys

payload = json.loads(pathlib.Path(sys.argv[1]).read_text())
if not payload.get("ok"):
    raise SystemExit(f"Bootstrap did not succeed: {payload}")
print(json.dumps({
    "ok": payload["ok"],
    "mode": payload["mode"],
    "table_count": payload["table_count"],
}, indent=2))
' "$INVOKE_OUTPUT"
