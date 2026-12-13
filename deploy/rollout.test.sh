#!/usr/bin/env bash
# Exercise rollout and rollback against a disposable checkout, without Docker or AWS.
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/rollout.sh"
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
export log="$fixture/events"
git init -q source
cd source
git config user.email fixture@example.com
git config user.name Test
mkdir -p deploy apps/web
echo 'echo smoke >> "$log"' > deploy/smoke-production.sh
echo 'echo full >> "$log"' > deploy/deploy-host.sh
git add .
git commit -qm initial
old=$(git rev-parse HEAD)
echo changed > apps/web/page.tsx
git add .
git commit -qm web
web=$(git rev-parse HEAD)
echo 'exit 1' >> deploy/smoke-production.sh
git commit -qam broken
broken=$(git rev-parse HEAD)
git checkout -q --detach "$old"

# Stub host prerequisites only. The checkout and smoke scripts are real.
id() { echo 0; }
mountpoint() { return 0; }
stat() { echo 600; }
python3() { return 0; }
grep() { return 1; }
docker() { echo "$*" >> "$log"; }
export -f id mountpoint stat python3 grep docker
echo "$web" > .git/FETCH_HEAD
if bash "$script" "$broken"; then exit 1; fi
test ! -e "$log"
bash "$script" "$web"
test "$(git rev-parse HEAD)" = "$web"
command grep -q 'up --build --no-deps .* web' "$log"
echo "$broken" > .git/FETCH_HEAD
if bash "$script" "$broken"; then exit 1; fi
test "$(git rev-parse HEAD)" = "$web"
command grep -q '^full$' "$log"
command grep -q 'tag bindu-api:previous bindu-api:latest' "$log"
command grep -q 'tag bindu-web:previous bindu-web:latest' "$log"
command grep -q 'up --no-build --wait' "$log"
test "$(command grep -c '^smoke$' "$log")" = 3
echo 'Rollout checks passed.'
