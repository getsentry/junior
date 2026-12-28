#!/usr/bin/env bash
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project="$root/project"

if [ ! -d "$project" ]; then
  git clone -q -b fix/cache-refresh https://github.com/getsentry/junior.git "$project"
fi
