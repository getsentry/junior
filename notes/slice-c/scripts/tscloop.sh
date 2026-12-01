#!/bin/bash
# Repair app threading after a pick until tsc is clean or stops changing:
# imports, missing or extra app args, missing app params, unused app params.
cd /vercel/sandbox/repos/junior/packages/junior
export BASE_REV=${BASE_REV:-HEAD} REPO_ROOT=/vercel/sandbox/repos/junior
REV=${1:-REBASE_HEAD}
tscrun() { timeout 280 npx tsc --noEmit -p . --incremental --tsBuildInfoFile /tmp/jr/tsbuildinfo 2>&1 | grep "error TS" > /tmp/jr/c1.txt; }
F=$(git diff --name-only --relative HEAD -- "*.ts" 2>/dev/null); [ -n "$F" ] && npx oxfmt $F >/dev/null 2>&1
tscrun; prev=x
for i in $(seq 1 14); do
  [ -s /tmp/jr/c1.txt ] || { echo "tsc clean"; exit 0; }
  [ "$(md5sum < /tmp/jr/c1.txt)" = "$prev" ] && break
  prev=$(md5sum < /tmp/jr/c1.txt)
  python3 /tmp/jr/fiximport.py /tmp/jr/c1.txt >/dev/null
  python3 /tmp/jr/fixargs.py $REV /tmp/jr/c1.txt >/dev/null 2>>/tmp/jr/fa.err
  python3 /tmp/jr/addparam.py $REV /tmp/jr/c1.txt >/dev/null
  python3 /tmp/jr/widen.py /tmp/jr/c1.txt >/dev/null
  [ -f /tmp/jr/appfix.json ] && python3 /tmp/jr/fixtureapp.py /tmp/jr/c1.txt >/dev/null
  python3 /tmp/jr/unusedapp.py /tmp/jr/c1.txt >/dev/null
  tscrun
done
cut -c1-220 /tmp/jr/c1.txt | head -20; echo "tsc failed"; exit 1
