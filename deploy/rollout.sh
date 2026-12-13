#!/usr/bin/env bash
# Run under the SSM document's exclusive lock, from the existing production checkout.
set -euo pipefail
target=$1
shift
previous=$(git rev-parse HEAD)
config=/run/bindu/deploy.env
test "$target" = "$(git rev-parse FETCH_HEAD)"
test -z "$(git status --porcelain)"
test "$(id -u)" = 0
mountpoint -q /srv/bindu/state

compose() {
  docker compose --env-file "$config" -f deploy/compose.yaml -f deploy/compose.production.yaml "$@"
}

smoke() {
  local mode=
  if grep -q '^BINDU_PASSWORD_TEST_ACCOUNT=' "$config"; then mode=--password-test; fi
  bash deploy/smoke-production.sh "$mode"
}

# Recover the volatile environment after reboot. Secret rotation remains a separate operation.
if [[ ! -f "$config" ]]; then
  python3 deploy/prepare-env.py "$@"
fi
test "$(stat -c %a "$config")" = 600
for service in api web; do
  image=$(docker inspect --format '{{.Image}}' "bindu-$service-1")
  docker tag "$image" "bindu-$service:previous"
done

rollback() {
  trap - EXIT
  echo "Deployment failed. Restoring $previous." >&2
  git checkout --detach "$previous"
  for service in api web; do
    docker tag "bindu-$service:previous" "bindu-$service:latest"
  done
  compose up --no-build --wait --wait-timeout 180
  smoke
  exit 1
}

trap rollback EXIT
git checkout --detach "$target"
# Only skip the API build when the shared workspace and dependency manifests are unchanged.
if git diff --quiet "$previous" "$target" -- . ':(exclude)apps/web/**' ':(exclude)docs/**' ':(exclude)README.md' ':(exclude).github/**' &&
   git diff --quiet "$previous" "$target" -- apps/web/package.json; then
  compose up --build --no-deps --wait --wait-timeout 180 web
else
  bash deploy/deploy-host.sh --production
fi
smoke
trap - EXIT
echo "Deployed $target (previously $previous)."
