#!/usr/bin/env bash
# Visible CloudWatch alarm; no email, SNS subscription or external notification.
set -euo pipefail
PROFILE="${AWS_PROFILE:-dev}"
REGION="${AWS_REGION:-us-west-1}"
[[ "${REGION}" == "us-west-1" ]] || { printf 'Expected us-west-1.\n' >&2; exit 1; }
ACCOUNT="$(aws sts get-caller-identity --profile "${PROFILE}" --query Account --output text)"
[[ "${ACCOUNT}" == "377790490017" ]] || { printf 'Unexpected AWS account.\n' >&2; exit 1; }
aws cloudwatch put-metric-alarm --profile "${PROFILE}" --region "${REGION}" \
  --alarm-name gcp-rusty-silver-materializer-errors \
  --alarm-description 'Rusty Silver refresh failed: inspect materialization_failed / validation_result logs; validation totals may be stale.' \
  --namespace AWS/Lambda --metric-name Errors \
  --dimensions Name=FunctionName,Value=gcp-rusty-silver-materializer \
  --statistic Sum --period 300 --evaluation-periods 1 --datapoints-to-alarm 1 \
  --threshold 0 --comparison-operator GreaterThanThreshold \
  --treat-missing-data notBreaching --no-actions-enabled
printf 'CloudWatch failure alarm installed; no external notification actions configured.\n'
