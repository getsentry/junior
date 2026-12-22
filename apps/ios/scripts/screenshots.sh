#!/bin/sh
# Save screenshots of the app's main screens for pull request review. Needs
# the mock server (scripts/start-mock-server.sh).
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
thread="/conversations/slack:CQA123:1770003600.000200"
# Two people ask here; one has a profile photo.
people="/conversations/slack:CQA456:1770025200.000700"

set -- \
  "threads__dark|/|dark" \
  "threads__light|/|light" \
  "thread__dark|$thread|dark" \
  "thread-details__dark|$thread?details=1|dark" \
  "thread-rename__dark|$thread?rename=1|dark" \
  "thread-rename__light|$thread?rename=1|light" \
  "thread-people__dark|$people|dark" \
  "inbox__dark|/inbox|dark" \
  "inbox-item__dark|/inbox?item=qa-rollout|dark" \
  "automations__dark|/automations|dark" \
  "automation__dark|/automations/scheduled-1|dark" \
  "drawer__dark|/?drawer=1|dark" \
  "settings__dark|/settings|dark" \
  "settings-notifications__dark|/settings|dark|Working hours" \
  "settings-notifications__light|/settings|light|Working hours" \
  "changelog__dark|/?changelog=1|dark"

case "$orientation" in
  portrait | landscape) ;;
  *) usage ;;
esac

JUNIOR_IOS_ORIENTATION="$orientation" exec "$scripts/sim.sh" shots "$out" "$@"
