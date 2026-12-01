#!/bin/bash
# Build the dashboard, start the mock MCP server in the background, and wait
# until it answers. The server keeps running after this script exits.
#
#   scripts/start-mock-server.sh [log-file]
#
# JUNIOR_IOS_MOCK_SERVER=<file> starts that bundle from `bundle-mock-server.mjs`
# instead, with no build, so the machine needs only Node.
set -euo pipefail

repo_dir="$(cd "$(dirname "$0")/../../.." && pwd)"
log_file="${1:-${RUNNER_TEMP:-/tmp}/junior-ios-mock-server.log}"
url="http://127.0.0.1:${PORT:-4317}/"

server="${JUNIOR_IOS_MOCK_SERVER:-}"

cd "$repo_dir"
if [[ -z "$server" ]]; then
  pnpm --filter "@sentry/junior-dashboard..." run build
  server=apps/ios/scripts/mock-server.mjs
fi
node "$server" >"$log_file" 2>&1 &

for _ in $(seq 60); do
  curl -sf "$url" >/dev/null && exit 0
  sleep 1
done
echo "mock server did not answer on $url" >&2
cat "$log_file" >&2
exit 1
