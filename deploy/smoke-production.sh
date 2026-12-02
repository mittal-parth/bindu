#!/usr/bin/env bash
# Credential-free checks against Bindu's own deployed origin, after the DNS gate.
set -euo pipefail
origin=https://bot.mittalparth.dev
redirect=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{redirect_url}' http://bot.mittalparth.dev/)
[[ "$redirect" == "$origin/" ]] || { echo 'HTTP did not redirect to the configured HTTPS origin' >&2; exit 1; }
curl --fail --silent --show-error --max-time 15 "$origin/api/health" >/dev/null
for path in /api/bindu/bots /api/bindu/browser/invalid /api/bindu/artifacts/invalid; do
  status=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' "$origin$path")
  [[ "$status" == 401 ]] || { echo "Unauthenticated route failed closed check: $path ($status)" >&2; exit 1; }
done
printf 'HTTPS, redirect, application health and unauthenticated route checks passed. OAuth and live run still require an authorized test user.\n'
