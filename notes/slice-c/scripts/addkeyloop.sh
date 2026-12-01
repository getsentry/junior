#!/bin/bash
cd /vercel/sandbox/repos/junior/packages/junior
for i in $(seq 1 12); do
  timeout 280 npx tsc --noEmit -p . --incremental --tsBuildInfoFile /tmp/jr/tsbuildinfo 2>&1 | grep "error TS" > /tmp/jr/raw.txt
  n=$(grep -c ^src /tmp/jr/raw.txt); echo "round $i: src $n total $(wc -l < /tmp/jr/raw.txt)"
  [ "$n" = 0 ] && break
  out=$(python3 /tmp/jr/addkey.py /tmp/jr/raw.txt); echo "$out" | grep -v "^add" | head -5
  echo "$out" | grep -q "^add" || { echo stuck; break; }
  (cd ../.. && npx oxfmt $(git diff --name-only HEAD -- "packages/junior/src/*.ts") >/dev/null 2>&1)
done
echo finished
