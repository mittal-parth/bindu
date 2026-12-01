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
# Reopen the durable event journal after restarting the native runner.
"${compose[@]}" restart -t 45 api
"${compose[@]}" up --no-build --wait --wait-timeout 120
after_restart=$(curl --fail --silent --show-error --max-time 20 \
  -H 'Authorization: Bearer fixture-alice' "$events_url")
grep -q '"status":"completed"' <<< "$after_restart"
test "$(awk '/^id: / {last=$2} END {print last}' <<< "$after_restart")" = "$cursor"

# Exercise actual Chromium in the API image, not a mocked screenshot.
session_id=$(curl --fail --silent --show-error --max-time 60 \
  -H 'Authorization: Bearer fixture-alice' -X POST \
  "$origin/api/bindu/bots/$bot_id/runs/$run_id/browser" | jq -er .id)
browser_url="$origin/api/bindu/browser/$session_id"
curl --fail --silent --show-error -H 'Authorization: Bearer fixture-alice' -X POST "$browser_url/takeover" >/dev/null
curl --fail --silent --show-error -H 'Authorization: Bearer fixture-alice' -X POST "$browser_url/fixture-sign-in" >/dev/null
curl --fail --silent --show-error -H 'Authorization: Bearer fixture-alice' -X POST "$browser_url/hand-back" >/dev/null
artifact_id=$(curl --fail --silent --show-error \
  -H 'Authorization: Bearer fixture-alice' -X POST "$browser_url/screenshot" | jq -er .id)
artifact_url="$origin/api/bindu/artifacts/$artifact_id"
content_type=$(curl --fail --silent --show-error --output /dev/null --write-out '%{content_type}' \
  -H 'Authorization: Bearer fixture-alice' "$artifact_url")
test "$content_type" = image/png
status=$(curl --silent --output /dev/null --write-out '%{http_code}' \
  -H 'Authorization: Bearer fixture-bob' "$artifact_url")
test "$status" = 404
curl --fail --silent --show-error -H 'Authorization: Bearer fixture-alice' -X POST "$browser_url/close" >/dev/null
printf 'Compose smoke passed: web health, authenticated streaming, reconnect, runner restart, Chromium screenshot, owner isolation.\n'
