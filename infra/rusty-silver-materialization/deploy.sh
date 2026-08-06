#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${AWS_PROFILE:-gcp-org}"
REGION="${AWS_REGION:-us-west-1}"
EXPECTED_ACCOUNT_ID="${AWS_ACCOUNT_ID:-377790490017}"
DATA_BUCKET="gcp-lake-dev"
FUNCTION_NAME="gcp-rusty-silver-materializer"
RUNTIME_ROLE_NAME="gcp-rusty-silver-materializer-runtime"
RUNTIME_POLICY_NAME="RustySilverMaterialization"
SCHEDULER_ROLE_NAME="gcp-rusty-silver-materializer-scheduler"
SCHEDULE_NAME="gcp-rusty-silver-materializer-daily"
SCHEDULE_EXPRESSION="${SCHEDULE_EXPRESSION:-cron(0 6 * * ? *)}"
SCHEDULE_TIMEZONE="${SCHEDULE_TIMEZONE:-America/Los_Angeles}"
LOOKBACK_DAYS="${LOOKBACK_DAYS:-35}"
BOOTSTRAP="${BOOTSTRAP:-false}"
REFRESH_AFTER_DEPLOY="${REFRESH_AFTER_DEPLOY:-true}"
TARGET_AGGREGATE_TABLE="gcp_silver.rusty_validation_store_day_v2"
AGGREGATE_LOCATION="s3://${DATA_BUCKET}/silver/rusty_taco/materialized/validation_store_day_v2/"
TARGET_AGGREGATE_GLUE_ARN="arn:aws:glue:${REGION}:${EXPECTED_ACCOUNT_ID}:table/gcp_silver/rusty_validation_store_day_v2"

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

RUNTIME_POLICY="$(
  aws iam get-role-policy \
    --profile "${PROFILE}" \
    --role-name "${RUNTIME_ROLE_NAME}" \
    --policy-name "${RUNTIME_POLICY_NAME}" \
    --output json
)"
if ! jq -e \
  --arg resource "${TARGET_AGGREGATE_GLUE_ARN}" \
  '[.PolicyDocument.Statement[].Resource?] | flatten | index($resource) != null' \
  <<<"${RUNTIME_POLICY}" >/dev/null; then
  printf 'Runtime policy %s does not grant access to %s.\n' \
    "${RUNTIME_POLICY_NAME}" "${TARGET_AGGREGATE_GLUE_ARN}" >&2
  printf 'Apply iam/runtime-policy.json before deploying.\n' >&2
  exit 1
fi

ENVIRONMENT="$(
  jq -cn \
    --arg bucket "${DATA_BUCKET}" \
    --arg lookback "${LOOKBACK_DAYS}" \
    --arg target_aggregate_table "${TARGET_AGGREGATE_TABLE}" \
    --arg aggregate_location "${AGGREGATE_LOCATION}" \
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
        TARGET_AGGREGATE_TABLE: $target_aggregate_table,
        CHECKS_LOCATION:
          ("s3://" + $bucket +
            "/silver/rusty_taco/materialized/checks_v1/"),
        ITEMS_LOCATION:
          ("s3://" + $bucket +
            "/silver/rusty_taco/materialized/items_v1/"),
        AGGREGATE_LOCATION: $aggregate_location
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

LIVE_AGGREGATE_TABLE="$(
  aws lambda get-function-configuration \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --query 'Environment.Variables.TARGET_AGGREGATE_TABLE' \
    --output text
)"
LIVE_AGGREGATE_LOCATION="$(
  aws lambda get-function-configuration \
    --profile "${PROFILE}" \
    --region "${REGION}" \
    --function-name "${FUNCTION_NAME}" \
    --query 'Environment.Variables.AGGREGATE_LOCATION' \
    --output text
)"
if [[ "${LIVE_AGGREGATE_TABLE}" != "${TARGET_AGGREGATE_TABLE}" ]] ||
  [[ "${LIVE_AGGREGATE_LOCATION}" != "${AGGREGATE_LOCATION}" ]]; then
  printf 'Lambda aggregate configuration does not match deployment target.\n' >&2
  printf 'Expected: %s at %s\n' \
    "${TARGET_AGGREGATE_TABLE}" "${AGGREGATE_LOCATION}" >&2
  printf 'Actual:   %s at %s\n' \
    "${LIVE_AGGREGATE_TABLE}" "${LIVE_AGGREGATE_LOCATION}" >&2
  exit 1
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

invoke_materializer() {
  local payload="$1"
  local response_name="$2"
  local response_path="${BUILD_DIR}/${response_name}-response.json"
  local metadata
  metadata="$(
    aws lambda invoke \
      --profile "${PROFILE}" \
      --region "${REGION}" \
      --cli-read-timeout 900 \
      --function-name "${FUNCTION_NAME}" \
      --cli-binary-format raw-in-base64-out \
      --payload "${payload}" \
      "${response_path}"
  )"
  printf '%s\n' "${metadata}"
  cat "${response_path}"
  if jq -e '.FunctionError // empty' <<<"${metadata}" >/dev/null ||
    jq -e '.errorMessage // empty' "${response_path}" >/dev/null; then
    return 1
  fi
}

if [[ "${BOOTSTRAP}" == "true" ]]; then
  for STAGE in checks items aggregate validate; do
    invoke_materializer \
      "{\"mode\":\"bootstrap\",\"stage\":\"${STAGE}\"}" \
      "bootstrap-${STAGE}"
  done
elif [[ "${REFRESH_AFTER_DEPLOY}" == "true" ]]; then
  invoke_materializer '{"mode":"incremental"}' "incremental"
fi

printf 'Lambda: %s\nSchedule: %s (%s, %s)\n' \
  "${FUNCTION_NAME}" \
  "${SCHEDULE_NAME}" \
  "${SCHEDULE_EXPRESSION}" \
  "${SCHEDULE_TIMEZONE}"
