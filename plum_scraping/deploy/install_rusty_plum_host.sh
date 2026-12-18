#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="${1:-/opt/gcp-analytics}"
VENV_PATH="$REPO_ROOT/.venv-plum"
REQ_FILE="$REPO_ROOT/plum_scraping/requirements.txt"
UNIT_SRC="$REPO_ROOT/plum_scraping/deploy/rusty-plum-host.service"
UNIT_DEST="/etc/systemd/system/rusty-plum-host.service"
ENV_DEST="/etc/default/rusty-plum-host"
BACKEND_ENV_SRC="${GCP_BACKEND_ENV_FILE:-$REPO_ROOT/backend.env}"

# The deployment runner can provision a new store over stdin. Never pass
# these values on the command line or export them to installer subprocesses.
if [[ "${2:-}" == "--provision-3973" ]]; then
  IFS= read -r initial_email
  IFS= read -r initial_password
  if [[ "$initial_email" != *@* || -z "$initial_password" ||
        "$initial_email$initial_password" == *"'"* ||
        "$initial_email$initial_password" == *$'\r'* ]] || IFS= read -r _; then
    echo "Invalid Toast account input" >&2
    exit 1
  fi
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required"
  exit 1
fi

mkdir -p "$REPO_ROOT/plum_scraping/data" "$REPO_ROOT/plum_scraping/scripts"

if [ ! -d "$VENV_PATH" ]; then
  if ! python3 -m venv "$VENV_PATH" >/dev/null 2>&1; then
    apt-get update
    apt-get install -y python3-venv python3-pip
    python3 -m venv "$VENV_PATH"
  fi
fi

"$VENV_PATH/bin/pip" install --upgrade pip
"$VENV_PATH/bin/pip" install -r "$REQ_FILE"

if ! id -u opsgui >/dev/null 2>&1; then
  echo "user 'opsgui' does not exist; create it before enabling service"
  exit 1
fi

chrome_available=true
if ! command -v google-chrome >/dev/null 2>&1 && ! command -v google-chrome-stable >/dev/null 2>&1 && ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
  chrome_available=false
  echo "warning: Chrome/Chromium binary not found. Service will start but requests may fail."
fi

# SeleniumBase stores uc_driver inside its installed package. UC mode patches
# that binary at runtime, so preload it and give the service user ownership of
# only the mutable driver cache rather than the full virtual environment.
if [ "$chrome_available" = true ]; then
  "$VENV_PATH/bin/sbase" get uc_driver
fi
seleniumbase_drivers_dir="$(
  "$VENV_PATH/bin/python" -c \
    'from pathlib import Path; import seleniumbase.drivers; print(Path(seleniumbase.drivers.__file__).resolve().parent)'
)"
chown -R opsgui:opsgui "$seleniumbase_drivers_dir"

install -m 0644 "$UNIT_SRC" "$UNIT_DEST"

if [ ! -f "$ENV_DEST" ]; then
  cat >"$ENV_DEST" <<'EOF'
# Override defaults for rusty-plum-host.service.
# Bind to all host interfaces so backend container can reach service via gateway.
PLUM_HOST_SERVICE_BIND=0.0.0.0
PLUM_HOST_SERVICE_PORT=8787
PLUM_SESSION_ORG=rusty
# Headful mode keeps Chrome visible in VNC for troubleshooting.
PLUM_SESSION_HEADFUL=1
DISPLAY=:1
XAUTHORITY=/home/opsgui/.Xauthority
PLUM_SESSION_WINDOW_WIDTH=1400
PLUM_SESSION_WINDOW_HEIGHT=900
PLUM_HOST_SERVICE_TIMEOUT_SEC=600
PLUM_HOST_SERVICE_SALES_TIMEOUT_SEC=600
PLUM_HOST_SERVICE_STREAM_CHILD_LOGS=1
# Prefer scraper request first; fallback to dashboard request when needed.
PLUM_SALES_REPORT_SOURCE=auto
# Use full cookie jar by default; Plum auth can require companion cookies.
PLUM_SALES_FULL_COOKIE_JAR=1
PLUM_SALES_SEND_CSRF_HEADERS=0
PLUM_SALES_DEBUG=1
# Launch Selenium automatically when auth files are missing/invalid.
PLUM_SALES_AUTO_LAUNCH_SESSION=1
PLUM_SALES_REFRESH_ON_401=1
EOF
fi

# The backend container and the host-side browser service are separate
# processes. Copy only the shared values the host service needs, while keeping
# the resulting EnvironmentFile root-readable only.
shared_env_keys=(
  EZCATER_BROWSER_HOST_ENABLED
  EZCATER_BROWSER_HOST_TOKEN
  EZCATER_BROWSER_PROFILE_DIR
  DATABASE_URL
  PLUM_ALTAMETRICS_USERNAME
  PLUM_ALTAMETRICS_PASSWORD
  MOOYAH_PLUM_USERNAME
  MOOYAH_PLUM_PASSWORD
  TOAST_EMAIL
  TOAST_PASSWORD
  TOAST_3973_EMAIL
  TOAST_3973_PASSWORD
  TOAST_CHROME_PROFILE_DIR
  TOAST_SESSION_HEADFUL
  TOAST_LOGIN_TIMEOUT_SEC
  TOAST_SECURITY_VERIFICATION_GRACE_SEC
  TOAST_TOKEN_CAPTURE_TIMEOUT_SEC
  TOAST_REPORT_CAPTURE_TIMEOUT_SEC
  TOAST_REPORT_RESULT_TIMEOUT_SEC
  TOAST_PROFILE_LOCK_TIMEOUT_SEC
  TOAST_HOST_SERVICE_TIMEOUT_SEC
  TOAST_REPORT_LOCATION_TOKEN
)
declare -A shared_env_defaults=(
  [EZCATER_BROWSER_HOST_ENABLED]="false"
  [EZCATER_BROWSER_PROFILE_DIR]="/home/opsgui/chrome-profiles/ezcater"
  [TOAST_CHROME_PROFILE_DIR]="/home/opsgui/chrome-profiles/toast"
  [TOAST_SESSION_HEADFUL]="true"
  [TOAST_LOGIN_TIMEOUT_SEC]="600"
  [TOAST_SECURITY_VERIFICATION_GRACE_SEC]="30"
  [TOAST_TOKEN_CAPTURE_TIMEOUT_SEC]="60"
  [TOAST_REPORT_CAPTURE_TIMEOUT_SEC]="90"
  [TOAST_REPORT_RESULT_TIMEOUT_SEC]="90"
  [TOAST_PROFILE_LOCK_TIMEOUT_SEC]="30"
  [TOAST_HOST_SERVICE_TIMEOUT_SEC]="600"
)
# Keep optional identity overrides aligned with the same registry used by Node.
while IFS= read -r account_env; do
  shared_env_keys+=("$account_env")
done < <("$VENV_PATH/bin/python" -c 'import json,sys; print("\n".join("EZCATER_PORTAL_"+x["credentialPrefix"].upper()+"_ACCOUNT_ID" for x in json.load(open(sys.argv[1]))))' "$REPO_ROOT/plum_scraping/scripts/ezcaterPortal/config/accounts.json")
env_tmp="$(mktemp)"
trap 'rm -f "$env_tmp"' EXIT

shared_key_pattern="^($(IFS='|'; echo "${shared_env_keys[*]}"))="
grep -Ev "$shared_key_pattern" "$ENV_DEST" >"$env_tmp" || true

for key in "${shared_env_keys[@]}"; do
  value_line=""
  if [ -f "$BACKEND_ENV_SRC" ]; then
    value_line="$(grep -m1 -E "^${key}=" "$BACKEND_ENV_SRC" || true)"
  fi
  if [ -z "$value_line" ]; then
    value_line="$(grep -m1 -E "^${key}=" "$ENV_DEST" || true)"
  fi
  if [[ -n "${initial_email:-}" && ( "$key" == TOAST_3973_EMAIL || "$key" == TOAST_3973_PASSWORD ) ]]; then
    initial_value="$initial_email"
    if [[ "$key" == TOAST_3973_PASSWORD ]]; then initial_value="$initial_password"; fi
    if [[ -n "$value_line" && "$value_line" != "$key=$initial_value" && "$value_line" != "$key='$initial_value'" ]]; then
      echo "Conflicting existing $key. Leaving host settings untouched." >&2
      exit 1
    fi
    value_line="$key='$initial_value'"
  fi
  if [ -n "$value_line" ]; then
    printf '%s\n' "$value_line" >>"$env_tmp"
  elif [ -n "${shared_env_defaults[$key]:-}" ]; then
    printf '%s=%s\n' "$key" "${shared_env_defaults[$key]}" >>"$env_tmp"
  else
    echo "warning: $key is not configured for rusty-plum-host.service"
  fi
done

install -o root -g root -m 0600 "$env_tmp" "$ENV_DEST"

install -d -o opsgui -g opsgui -m 0700 /home/opsgui/chrome-profiles/toast
install -d -o opsgui -g opsgui -m 0700 /home/opsgui/chrome-profiles/toast-3973
install -d -o opsgui -g opsgui -m 0700 /home/opsgui/chrome-profiles/ezcater
install -d -o opsgui -g opsgui -m 0700 "$REPO_ROOT/downloaded_files"
chown -R opsgui:opsgui "$REPO_ROOT/plum_scraping"
chmod +x "$REPO_ROOT/plum_scraping/scripts/"*.py

systemctl daemon-reload
systemctl enable rusty-plum-host.service
systemctl restart rusty-plum-host.service

health_url="http://127.0.0.1:8787/healthz"
health_response=""
for _ in $(seq 1 20); do
  if health_response="$(curl --fail-with-body --silent --show-error --max-time 2 "$health_url")"; then
    echo "Plum host service health check passed: $health_response"
    exit 0
  fi
  sleep 1
done

echo "Plum host service failed its health check: $health_url"
echo "Last health response: ${health_response:-<none>}"
systemctl --no-pager --full status rusty-plum-host.service || true
journalctl -u rusty-plum-host.service -n 100 --no-pager || true
exit 1
