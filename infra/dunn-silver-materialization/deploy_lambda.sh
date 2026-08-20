#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${AWS_PROFILE:-gcp-org}"
REGION="${AWS_REGION:-us-west-1}"
EXPECTED_ACCOUNT_ID="${AWS_ACCOUNT_ID:-377790490017}"
FUNCTION_NAME="gcp-dunn-silver-materializer"
RUNTIME_ROLE_NAME="gcp-dunn-silver-materializer-runtime"
LOOKBACK_DAYS="${LOOKBACK_DAYS:-35}"

if [[ "${REGION}" != "us-west-1" ]]; then
  printf 'This deployment is scoped to us-west-1, not %s.\n' "${REGION}" >&2
  exit 1
fi

ACTUAL_ACCOUNT_ID="$(
  aws sts get-caller-identity \
    --profile "${PROFILE}" \
    --query Account \
    --output text
)"
if [[ "${ACTUAL_ACCOUNT_ID}" != "${EXPECTED_ACCOUNT_ID}" ]]; then
  printf 'Refusing AWS account %s; expected %s.\n' \
    "${ACTUAL_ACCOUNT_ID}" \
    "${EXPECTED_ACCOUNT_ID}" >&2
  exit 1
fi

RUNTIME_ROLE_ARN="$(
  aws iam get-role \
    --profile "${PROFILE}" \
    --role-name "${RUNTIME_ROLE_NAME}" \
    --query Role.Arn \
    --output text
)"

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "${BUILD_DIR}"' EXIT
ZIP_PATH="${BUILD_DIR}/dunn-silver-materializer.zip"
(
  cd "${ROOT_DIR}/src"
  zip -q "${ZIP_PATH}" handler.py materialization_sql.py
)

ENVIRONMENT="$(
  jq -cn \
    --arg lookback "${LOOKBACK_DAYS}" \
    '{
      Variables: {
        ATHENA_DATABASE: "gcp_silver",
        ATHENA_WORKGROUP: "ETL_Workgroup",
        LOOKBACK_DAYS: $lookback,
        MATERIALIZATION_TIMEZONE: "America/Los_Angeles",
        MAX_RANGE_DAYS: "62"
      }
    }'
)"

if aws lambda get-function \
  --profile "${PROFILE}" \
  --region "${REGION}" \
  --function-name "${FUNCTION_NAME}" >/dev/null 2>&1; then
  aws lambda update-function-code \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --zip-file "fileb://${ZIP_PATH}" >/dev/null
  aws lambda wait function-updated-v2 \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}"
  aws lambda update-function-configuration \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --description "Refreshes Dunn canonical checks and validation Silver tables" \
    --runtime python3.12 \
    --handler handler.lambda_handler \
    --memory-size 512 \
    --timeout 900 \
    --role "${RUNTIME_ROLE_ARN}" \
    --environment "${ENVIRONMENT}" >/dev/null
  aws lambda wait function-updated-v2 \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}"
else
  aws lambda create-function \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --description "Refreshes Dunn canonical checks and validation Silver tables" \
    --runtime python3.12 \
    --handler handler.lambda_handler \
    --architectures arm64 \
    --memory-size 512 \
    --timeout 900 \
    --role "${RUNTIME_ROLE_ARN}" \
    --zip-file "fileb://${ZIP_PATH}" \
    --environment "${ENVIRONMENT}" \
    --tags application=gcp-analytics,brand=dunn-brothers,data-layer=silver \
    >/dev/null
  aws lambda wait function-active-v2 \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}"
fi

aws lambda put-function-concurrency \
  --profile "${PROFILE}" \
  --region "${REGION}" \
  --function-name "${FUNCTION_NAME}" \
  --reserved-concurrent-executions 1 >/dev/null

aws lambda get-function-configuration \
  --profile "${PROFILE}" \
  --region "${REGION}" \
  --function-name "${FUNCTION_NAME}" \
  --query '{FunctionName:FunctionName,FunctionArn:FunctionArn,State:State,LastUpdateStatus:LastUpdateStatus,Role:Role,Timeout:Timeout,MemorySize:MemorySize,Runtime:Runtime}'
