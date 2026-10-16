#!/usr/bin/env bash
# Repair an existing deployment without changing its environment or schedule.
set -euo pipefail
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${AWS_PROFILE:-dev}"
REGION="${AWS_REGION:-us-west-1}"
FUNCTION_NAME="gcp-rusty-silver-materializer"
EXPECTED_ACCOUNT_ID="377790490017"

[[ "${REGION}" == "us-west-1" ]] || { printf 'Expected us-west-1.\n' >&2; exit 1; }
ACTUAL_ACCOUNT_ID="$(aws sts get-caller-identity --profile "${PROFILE}" --query Account --output text)"
[[ "${ACTUAL_ACCOUNT_ID}" == "${EXPECTED_ACCOUNT_ID}" ]] || { printf 'Unexpected AWS account.\n' >&2; exit 1; }

python3 -m unittest discover -s "${ROOT_DIR}/tests" -v
python3 -m py_compile "${ROOT_DIR}/src/materialization_sql.py" "${ROOT_DIR}/src/handler.py"

BACKUP_DIR="${CODE_BACKUP_DIR:-$(mktemp -d /tmp/rusty-silver-code-backup.XXXXXX)}"
mkdir -p "${BACKUP_DIR}"
BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "${BUILD_DIR}"' EXIT
aws lambda get-function --profile "${PROFILE}" --region "${REGION}" \
  --function-name "${FUNCTION_NAME}" > "${BACKUP_DIR}/before.json"
python3 - "${BACKUP_DIR}" <<'PY'
import json, pathlib, sys, urllib.request
directory = pathlib.Path(sys.argv[1])
before = json.loads((directory / "before.json").read_text())
(directory / "before.zip").write_bytes(urllib.request.urlopen(before["Code"]["Location"]).read())
PY
REVISION_ID="$(jq -r '.Configuration.RevisionId' "${BACKUP_DIR}/before.json")"
(
  cd "${ROOT_DIR}/src"
  zip -q "${BUILD_DIR}/materializer.zip" handler.py materialization_sql.py
)
aws lambda update-function-code --profile "${PROFILE}" --region "${REGION}" \
  --function-name "${FUNCTION_NAME}" --revision-id "${REVISION_ID}" \
  --zip-file "fileb://${BUILD_DIR}/materializer.zip" \
  --query '{RevisionId:RevisionId,CodeSha256:CodeSha256,LastUpdateStatus:LastUpdateStatus}'
aws lambda wait function-updated-v2 --profile "${PROFILE}" --region "${REGION}" \
  --function-name "${FUNCTION_NAME}"
aws lambda get-function-configuration --profile "${PROFILE}" --region "${REGION}" \
  --function-name "${FUNCTION_NAME}" > "${BACKUP_DIR}/after.json"
python3 - "${BACKUP_DIR}" <<'PY'
import json, pathlib, sys
directory = pathlib.Path(sys.argv[1])
before = json.loads((directory / "before.json").read_text())["Configuration"]
after = json.loads((directory / "after.json").read_text())
for field in ("Environment", "Role", "Timeout", "Runtime", "Handler", "Architectures"):
    if before.get(field) != after.get(field):
        raise SystemExit(f"Deployment configuration changed unexpectedly: {field}")
print("Verified: existing environment, aggregate target and runtime configuration preserved.")
PY
printf 'Rollback backup: %s/before.zip\n' "${BACKUP_DIR}"
