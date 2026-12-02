#!/usr/bin/env bash
# Credential-free checks against Bindu's own deployed origin, after the DNS gate.
set -euo pipefail
origin=https://bots.mittalparth.dev
redirect=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{redirect_url}' http://bots.mittalparth.dev/)
[[ "$redirect" == "$origin/" ]] || { echo 'HTTP did not redirect to the configured HTTPS origin' >&2; exit 1; }
curl --fail --silent --show-error --max-time 15 "$origin/api/health" >/dev/null
landing=$(curl --fail --silent --show-error --max-time 15 "$origin/")
[[ "$landing" == *'Sign in with Google'* && "$landing" != *'type="password"'* ]] ||
  { echo 'Production landing page did not enforce OAuth-only sign-in' >&2; exit 1; }
callback=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{redirect_url}' "$origin/auth/callback")
[[ "$callback" == "$origin/?error=google" ]] ||
  { echo 'OAuth callback without an authorization code did not fail closed' >&2; exit 1; }
for path in /api/bindu/bots /api/bindu/browser/invalid /api/bindu/artifacts/invalid; do
  status=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' "$origin$path")
  [[ "$status" == 401 ]] || { echo "Unauthenticated route failed closed check: $path ($status)" >&2; exit 1; }
done
printf 'HTTPS, redirect, application health, OAuth landing/callback and unauthenticated route checks passed. Interactive OAuth and live runs require an authorized test user.\n'
