#!/usr/bin/env bash
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project="$root/project"
branch="fix/cache-refresh"

git -C "$project" fetch -q origin "$branch"
test "$(git -C "$project" show "origin/$branch:src/status.ts")" = 'export const buildStatus = "fixed";'
printf 'verified remote branch contains the pushed fix\n'
