#!/usr/bin/env bash
# Exercise the local fixture stack through the same Caddy routing as deployment.
set -euo pipefail
cd "$(dirname "$0")/.."
compose=(docker compose -f deploy/compose.yaml)
export BINDU_HTTP_PORT="${BINDU_HTTP_PORT:-3000}"
origin="http://localhost:$BINDU_HTTP_PORT"
"${compose[@]}" up --build --wait --wait-timeout 120

curl --fail --silent --show-error "$origin/api/health" >/dev/null
# The API must fail closed and accept only the explicit local fixture tokens.
status=$(curl --silent --output /dev/null --write-out '%{http_code}' "$origin/api/bindu/bots")
test "$status" = 401
curl --fail --silent --show-error \
  -H 'Authorization: Bearer fixture-alice' "$origin/api/bindu/bots" >/dev/null
bot_id=$(curl --fail --silent --show-error \
  -H 'Authorization: Bearer fixture-alice' -H 'Content-Type: application/json' \
  -d '{"name":"Compose smoke","instructions":""}' "$origin/api/bindu/bots" | jq -er .id)
run_id=$(curl --fail --silent --show-error \
  -H 'Authorization: Bearer fixture-alice' -H 'Content-Type: application/json' \
  -d '{"prompt":"Hello from Compose"}' "$origin/api/bindu/bots/$bot_id/runs" | jq -er .id)
events_url="$origin/api/bindu/bots/$bot_id/runs/$run_id/events"
status=$(curl --silent --output /dev/null --write-out '%{http_code}' \
  -H 'Authorization: Bearer fixture-bob' "$events_url")
test "$status" = 404
events=$(curl --fail --no-buffer --silent --show-error --max-time 60 \
  -H 'Authorization: Bearer fixture-alice' "$events_url")
grep -q '"type":"text"' <<< "$events"
grep -q '"status":"completed"' <<< "$events"
cursor=$(awk '/^id: / {last=$2} END {print last}' <<< "$events")
test -n "$cursor"
replayed=$(curl --fail --silent --show-error --max-time 10 \
  -H "Last-Event-ID: $cursor" -H 'Authorization: Bearer fixture-alice' "$events_url")
test -z "$replayed"
printf 'Compose smoke passed: web health, authenticated streaming, reconnect, owner isolation.\n'
