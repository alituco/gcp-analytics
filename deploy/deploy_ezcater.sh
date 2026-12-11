#!/usr/bin/env bash
set -euo pipefail
cd "${GCP_ANALYTICS_DEPLOY_ROOT:-/opt/gcp-analytics}"
# backend.env is the persistent authority, including during unattended deploys.
# Never source it: unrelated values may contain credentials or shell syntax.
EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED="$(python3 - <<'PY'
import re
import shlex
import sys
from pathlib import Path

key = "EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED"
try:
    lines = Path("backend.env").read_text().splitlines()
except OSError:
    sys.exit("Cannot read backend.env; deployment stopped before replacing containers.")
matches = [match.group(1) for line in lines if (match := re.match(r"^\s*(?:export\s+)?" + key + r"\s*=\s*(.*)$", line))]
if len(matches) > 1:
    sys.exit(key + " must appear at most once in backend.env.")
try:
    values = shlex.split(matches[0], comments=True, posix=True) if matches else ["false"]
except ValueError:
    values = []
if len(values) != 1 or values[0] not in ("true", "false"):
    sys.exit(key + " must be exactly true or false in backend.env.")
print(values[0])
PY
)"
export EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED
# Read only the existing image and feature flag; never source or print secrets.
export GCP_BACKEND_IMAGE
GCP_BACKEND_IMAGE="$(docker compose -f docker-compose.yml config --format json | python3 -c 'import sys,json; print(json.load(sys.stdin)["services"]["backend"]["image"])')"
portal_enabled="$(python3 -c 'from pathlib import Path; lines=Path("backend.env").read_text().splitlines(); values=[line.split("=",1)[1].strip().strip(chr(34)).strip(chr(39)) for line in lines if line.startswith("EZCATER_PORTAL_ENABLED=")]; print(values[-1] if values else "false")')"
args=(-f docker-compose.yml -f deploy/ezcater.compose.yml)
if [ "$portal_enabled" = "true" ]; then
  if ! sudo -n test -s ezcater-config/credentials.env; then
    echo "Missing ezcater-config/credentials.env; deployment stopped before replacing containers."
    exit 1
  fi
  args+=(--profile ezcater)
fi
docker compose "${args[@]}" pull
# Construct the candidate app with the effective service environment. Only
# server.js binds ports and starts schedulers. Keep raw startup errors private.
if ! docker compose "${args[@]}" run --rm --no-deps -T --entrypoint node backend \
  -e 'require("./dist/app").createApp()' >/dev/null 2>&1; then
  echo "Backend startup preflight failed before service replacement. Check backend.env and the candidate image. Production legacy or hybrid sign-in requires JWT_SECRET to contain at least 32 characters." >&2
  exit 1
fi
if [ "$portal_enabled" = "true" ]; then
  mode_changed=false
  true_flag_template='{{range .Config.Env}}{{if eq . "EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=true"}}{{println "true"}}{{end}}{{end}}'
  for service in backend ezcater-worker; do
    identity="$(docker compose "${args[@]}" ps -q "$service")"
    if [ -n "$identity" ]; then
      current_mode="$(docker inspect --format "$true_flag_template" "$identity")"
      current_mode="${current_mode:-false}"
      if [ "$current_mode" != "$EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED" ]; then
        mode_changed=true
      fi
    fi
  done
  if [ "$mode_changed" = "true" ]; then
    echo "Changing ezCater idle mode; stopping API and worker together before recreation."
    docker compose "${args[@]}" stop backend ezcater-worker
  fi
else
  # A previously enabled worker must not keep running with old env when disabled.
  docker compose "${args[@]}" --profile ezcater stop ezcater-worker
fi
docker compose "${args[@]}" up -d --remove-orphans

# Inspect only the selected flag and readiness fields. Do not print container
# environments, resolved Compose configuration, health output, or credentials.
python3 - "$EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED" "$portal_enabled" <<'PY'
import os
import re
import subprocess
import sys
import time

expected, portal_enabled = sys.argv[1:]
try:
    timeout = int(os.environ.get("GCP_EZCATER_HEALTH_TIMEOUT_SECONDS", "240"))
    if not 1 <= timeout <= 600:
        raise ValueError()
except ValueError:
    sys.exit("Deployment health timeout must be between 1 and 600 seconds.")
deadline = time.monotonic() + timeout
compose = ["compose", "-f", "docker-compose.yml", "-f", "deploy/ezcater.compose.yml"]
if portal_enabled == "true":
    compose += ["--profile", "ezcater"]

def docker(arguments, allow_failure=False):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise RuntimeError("ezCater deployment readiness timed out.")
    try:
        result = subprocess.run(["docker", *arguments], capture_output=True, text=True,
                                timeout=min(10, remaining), check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise RuntimeError("Cannot complete the bounded ezCater readiness check.") from None
    if result.returncode and not allow_failure:
        raise RuntimeError("Cannot inspect ezCater deployment readiness.")
    return result

def container(service):
    identity = docker([*compose, "ps", "-q", service]).stdout.strip()
    if not re.fullmatch(r"[a-f0-9]{12,64}", identity):
        raise RuntimeError("Expected exactly one running " + service + " container.")
    return identity

flag_format = ('{{range .Config.Env}}{{if or '
               '(eq . "EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=true") '
               '(eq . "EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=false")}}'
               '{{println .}}{{end}}{{end}}')
state_format = '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}'
api_check = ('fetch("http://127.0.0.1:"+(process.env.PORT||"4000")+"/api/health",'
             '{signal:AbortSignal.timeout(2000)})'
             '.then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))')
try:
    services = {"backend": container("backend")}
    if portal_enabled == "true":
        services["ezcater-worker"] = container("ezcater-worker")
    for service, identity in services.items():
        actual = docker(["inspect", "--format", flag_format, identity]).stdout.strip()
        if actual != "EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=" + expected:
            raise RuntimeError("Running " + service + " idle scheduler flag does not match backend.env.")
    while True:
        ready = True
        for service, identity in services.items():
            fields = docker(["inspect", "--format", state_format, identity]).stdout.strip().split()
            if len(fields) != 2 or fields[0] not in ("running", "restarting"):
                raise RuntimeError(service + " is not running after deployment.")
            if service == "ezcater-worker":
                if fields[1] in ("unhealthy", "missing"):
                    raise RuntimeError("ezCater worker healthcheck is unhealthy or missing.")
                ready = ready and fields[0] == "running" and fields[1] == "healthy"
            else:
                ready = ready and fields[0] == "running"
        api_ready = docker(["exec", services["backend"], "node", "-e", api_check], allow_failure=True).returncode == 0
        if ready and api_ready:
            print("ezCater deployment ready; API/worker idle flag matches backend.env (" + expected + ").")
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("ezCater deployment readiness timed out.")
        time.sleep(min(5, remaining))
except RuntimeError as error:
    sys.exit(str(error))
PY
