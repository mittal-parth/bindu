#!/usr/bin/env bash
# Exercise the local fixture stack through the same Caddy routing as deployment.
set -euo pipefail
cd "$(dirname "$0")/.."
compose=(docker compose -f deploy/compose.yaml)
export BINDU_HTTP_PORT="${BINDU_HTTP_PORT:-3000}"
origin="http://127.0.0.1:$BINDU_HTTP_PORT"
"${compose[@]}" up --build --wait --wait-timeout 120

curl --fail --silent --show-error "$origin/api/health" >/dev/null
# The API must fail closed and accept only the explicit local fixture tokens.
status=$(curl --silent --output /dev/null --write-out '%{http_code}' "$origin/api/bindu/bots")
test "$status" = 401
curl --fail --silent --show-error \
  -H 'Authorization: Bearer fixture-alice' "$origin/api/bindu/bots" >/dev/null
printf 'Compose smoke passed: web health, unauthorized API, authorized fixture API.\n'
