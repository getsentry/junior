#!/bin/bash
# Widen app Picks in src until tsc has no src Pick errors (at most 8 rounds).
cd /vercel/sandbox/repos/junior/packages/junior
for i in 1 2 3 4 5 6 7 8; do
  timeout 280 npx tsc --noEmit -p . --incremental --tsBuildInfoFile /tmp/jr/tsbuildinfo 2>&1 | grep "error TS" > /tmp/jr/raw.txt
  grep "^src" /tmp/jr/raw.txt > /tmp/jr/rawsrc.txt
  echo "round $i: $(wc -l < /tmp/jr/raw.txt) total, $(wc -l < /tmp/jr/rawsrc.txt) src"
  [ -s /tmp/jr/rawsrc.txt ] || break
  before=$(git diff HEAD -- src | md5sum)
  python3 /tmp/jr/widen.py /tmp/jr/rawsrc.txt >/dev/null
  (cd ../.. && npx oxfmt $(git diff --name-only HEAD -- "packages/junior/src/*.ts") >/dev/null 2>&1)
  [ "$before" = "$(git diff HEAD -- src | md5sum)" ] && { echo stuck; break; }
done
echo finished
