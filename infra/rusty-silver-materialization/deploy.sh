#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${AWS_PROFILE:-gcp-org}"
REGION="${AWS_REGION:-us-west-1}"
EXPECTED_ACCOUNT_ID="${AWS_ACCOUNT_ID:-377790490017}"
DATA_BUCKET="gcp-lake-dev"
FUNCTION_NAME="gcp-rusty-silver-materializer"
RUNTIME_ROLE_NAME="gcp-rusty-silver-materializer-runtime"
SCHEDULER_ROLE_NAME="gcp-rusty-silver-materializer-scheduler"
SCHEDULE_NAME="gcp-rusty-silver-materializer-daily"
SCHEDULE_EXPRESSION="${SCHEDULE_EXPRESSION:-cron(0 6 * * ? *)}"
SCHEDULE_TIMEZONE="${SCHEDULE_TIMEZONE:-America/Los_Angeles}"
LOOKBACK_DAYS="${LOOKBACK_DAYS:-35}"
BOOTSTRAP="${BOOTSTRAP:-false}"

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
  printf 'Refusing to deploy to AWS account %s; expected %s.\n' \
    "${ACTUAL_ACCOUNT_ID}" \
    "${EXPECTED_ACCOUNT_ID}" >&2
  exit 1
fi

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "${BUILD_DIR}"' EXIT

ZIP_PATH="${BUILD_DIR}/rusty-silver-materializer.zip"
(
  cd "${ROOT_DIR}/src"
  zip -q "${ZIP_PATH}" handler.py materialization_sql.py
)

RUNTIME_ROLE_ARN="$(
  aws iam get-role \
    --profile "${PROFILE}" \
    --role-name "${RUNTIME_ROLE_NAME}" \
    --query Role.Arn \
    --output text
)"
SCHEDULER_ROLE_ARN="$(
  aws iam get-role \
    --profile "${PROFILE}" \
    --role-name "${SCHEDULER_ROLE_NAME}" \
    --query Role.Arn \
    --output text
)"

ENVIRONMENT="$(
  jq -cn \
    --arg bucket "${DATA_BUCKET}" \
    --arg lookback "${LOOKBACK_DAYS}" \
    '{
      Variables: {
        ATHENA_DATABASE: "gcp_silver",
        ATHENA_WORKGROUP: "ETL_Workgroup",
        LOOKBACK_DAYS: $lookback,
        FULL_START_DATE: "2024-01-01",
        SOURCE_CHECKS_VIEW: "gcp_silver.rusty_checks_clean_v6",
        SOURCE_ITEMS_VIEW: "gcp_silver.rusty_items_clean_v6",
        TARGET_CHECKS_TABLE: "gcp_silver.rusty_checks_materialized_v1",
        TARGET_ITEMS_TABLE: "gcp_silver.rusty_items_materialized_v1",
        TARGET_AGGREGATE_TABLE:
          "gcp_silver.rusty_validation_store_day_v2",
        CHECKS_LOCATION:
          ("s3://" + $bucket +
            "/silver/rusty_taco/materialized/checks_v1/"),
        ITEMS_LOCATION:
          ("s3://" + $bucket +
            "/silver/rusty_taco/materialized/items_v1/"),
        AGGREGATE_LOCATION:
          ("s3://" + $bucket +
            "/silver/rusty_taco/materialized/" +
            "validation_store_day_v2/")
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
  aws lambda wait function-updated \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}"
  aws lambda update-function-configuration \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --description "Materializes Rusty checks, items, and validation store-days" \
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
    --description "Materializes Rusty checks, items, and validation store-days" \
    --runtime python3.12 \
    --handler handler.lambda_handler \
    --architectures arm64 \
    --memory-size 512 \
    --timeout 900 \
    --role "${RUNTIME_ROLE_ARN}" \
    --zip-file "fileb://${ZIP_PATH}" \
    --environment "${ENVIRONMENT}" \
    --tags \
      application=gcp-analytics,brand=rusty-taco,data-layer=silver \
    >/dev/null
  aws lambda wait function-active-v2 \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}"
fi

FUNCTION_ARN="$(
  aws lambda get-function \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --query Configuration.FunctionArn \
    --output text
)"
SCHEDULE_TARGET="$(
  jq -cn \
    --arg function_arn "${FUNCTION_ARN}" \
    --arg role_arn "${SCHEDULER_ROLE_ARN}" \
    '{
      Arn: $function_arn,
      RoleArn: $role_arn,
      Input: "{\"mode\":\"incremental\"}",
      RetryPolicy: {
        MaximumEventAgeInSeconds: 3600,
        MaximumRetryAttempts: 1
      }
    }'
)"

if aws scheduler get-schedule \
  --profile "${PROFILE}" \
  --region "${REGION}" \
  --name "${SCHEDULE_NAME}" >/dev/null 2>&1; then
  SCHEDULE_COMMAND="update-schedule"
else
  SCHEDULE_COMMAND="create-schedule"
fi

aws scheduler "${SCHEDULE_COMMAND}" \
  --profile "${PROFILE}" \
  --region "${REGION}" \
  --name "${SCHEDULE_NAME}" \
  --description "Refresh Rusty Silver materialized tables every morning" \
  --schedule-expression "${SCHEDULE_EXPRESSION}" \
  --schedule-expression-timezone "${SCHEDULE_TIMEZONE}" \
  --state ENABLED \
  --flexible-time-window '{"Mode":"OFF"}' \
  --target "${SCHEDULE_TARGET}" >/dev/null

if [[ "${BOOTSTRAP}" == "true" ]]; then
  for STAGE in checks items aggregate validate; do
    RESPONSE_PATH="${BUILD_DIR}/bootstrap-${STAGE}-response.json"
    METADATA="$(
      aws lambda invoke \
        --profile "${PROFILE}" \
        --region "${REGION}" \
        --cli-read-timeout 900 \
        --function-name "${FUNCTION_NAME}" \
        --cli-binary-format raw-in-base64-out \
        --payload "{\"mode\":\"bootstrap\",\"stage\":\"${STAGE}\"}" \
        "${RESPONSE_PATH}"
    )"
    printf '%s\n' "${METADATA}"
    cat "${RESPONSE_PATH}"
    if jq -e '.FunctionError' <<<"${METADATA}" >/dev/null; then
      exit 1
    fi
  done
fi

printf 'Lambda: %s\nSchedule: %s (%s, %s)\n' \
  "${FUNCTION_NAME}" \
  "${SCHEDULE_NAME}" \
  "${SCHEDULE_EXPRESSION}" \
  "${SCHEDULE_TIMEZONE}"
