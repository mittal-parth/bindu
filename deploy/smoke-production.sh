#!/usr/bin/env bash
# Credential-free checks against Bindu's own deployed origin, after the DNS gate.
set -euo pipefail
origin=https://bindu.mittalparth.dev
mode=${1:-}
[[ -z "$mode" || "$mode" == "--password-test" ]] || { echo 'Usage: smoke-production.sh [--password-test]' >&2; exit 1; }
redirect=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{redirect_url}' http://bindu.mittalparth.dev/)
[[ "$redirect" == "$origin/" ]] || { echo 'HTTP did not redirect to the configured HTTPS origin' >&2; exit 1; }
# On the first rollout Caddy may still be obtaining the new certificate.
curl --fail --silent --show-error --max-time 15 --retry 15 --retry-delay 3 --retry-max-time 60 --retry-all-errors \
  "$origin/api/health" >/dev/null
path_and_query='/bots/example?from=old%20link&tab=chat'
for scheme in http https; do
  redirect=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code} %{redirect_url}' \
    "$scheme://bots.mittalparth.dev$path_and_query")
  [[ "$redirect" == "308 $origin$path_and_query" ]] || { echo "Legacy $scheme link redirect failed" >&2; exit 1; }
done
landing=$(curl --fail --silent --show-error --max-time 15 "$origin/")
[[ "$landing" == *'href="/sign-in"'* && "$landing" != *'type="password"'* ]] ||
  { echo 'Public landing page must link to sign-in and omit password fields' >&2; exit 1; }
signin=$(curl --fail --silent --show-error --max-time 15 "$origin/sign-in")
[[ "$signin" == *'Sign in with Google'* ]] ||
  { echo 'Production sign-in page is missing Google sign-in' >&2; exit 1; }
if [[ "$mode" == "--password-test" ]]; then
  [[ "$signin" == *'type="password"'* ]] || { echo 'Production test account sign-in is missing' >&2; exit 1; }
else
  [[ "$signin" != *'type="password"'* ]] || { echo 'Production displayed an unexpected password form' >&2; exit 1; }
fi
callback=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{redirect_url}' "$origin/auth/callback")
[[ "$callback" == "$origin/sign-in?error=google" ]] ||
  { echo 'OAuth callback without an authorization code did not fail closed' >&2; exit 1; }
for path in /api/bindu/bots /api/bindu/browser/invalid /api/bindu/artifacts/invalid; do
  status=$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' "$origin$path")
  [[ "$status" == 401 ]] || { echo "Unauthenticated route failed closed check: $path ($status)" >&2; exit 1; }
done
printf 'HTTPS, redirect, application health, OAuth landing/callback and unauthenticated route checks passed. Interactive OAuth and live runs require an authorized test user.\n'
