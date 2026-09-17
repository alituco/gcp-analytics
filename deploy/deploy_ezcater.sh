#!/usr/bin/env bash
set -euo pipefail
cd /opt/gcp-analytics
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
else
  # A previously enabled worker must not keep running with old env when disabled.
  docker compose "${args[@]}" --profile ezcater stop ezcater-worker
fi
docker compose "${args[@]}" pull
docker compose "${args[@]}" up -d --remove-orphans
