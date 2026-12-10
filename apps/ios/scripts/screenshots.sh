#!/bin/sh
# Save screenshots of the app's main screens for pull request review. Needs
# the mock MCP server (scripts/start-mock-server.sh).
#
#   scripts/screenshots.sh <out-dir> [portrait|landscape]
#
# File names are `<screen>__<theme>.png`, the Frameshift label format.
set -eu

usage() {
  echo "usage: $0 <out-dir> [portrait|landscape]" >&2
  exit 2
}

[ $# -ge 1 ] && [ $# -le 2 ] || usage
out="$1"
orientation="${2:-portrait}"
scripts="$(dirname "$0")"
conversation="/conversations/slack:CQA123:1770003600.000200"
# Two people ask here; one has a profile photo.
people="/conversations/slack:CQA456:1770025200.000700"

set -- \
  "conversations__dark|/|dark" \
  "conversations__light|/|light" \
  "conversations-threads__dark|/?q=Dashboard%20QA|dark" \
  "conversation__dark|$conversation|dark" \
  "conversation-details__dark|$conversation?details=1|dark" \
  "conversation-rename__dark|$conversation?rename=1|dark" \
  "conversation-rename__light|$conversation?rename=1|light" \
  "conversation-people__dark|$people|dark" \
  "inbox__dark|/inbox|dark" \
  "inbox-item__dark|/inbox?item=qa-rollout|dark" \
  "automations__dark|/automations|dark" \
  "automation__dark|/automations/scheduled-1|dark" \
  "drawer__dark|/?drawer=1|dark" \
  "settings__dark|/settings|dark" \
  "changelog__dark|/settings?changelog=1|dark"

case "$orientation" in
  portrait | landscape) ;;
  *) usage ;;
esac

JUNIOR_IOS_ORIENTATION="$orientation" exec "$scripts/sim.sh" shots "$out" "$@"
