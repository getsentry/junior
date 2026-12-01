#!/bin/bash
# Repeat tsc + fixargs (add/drop app args) + unusedapp until tsc stops changing.
cd /vercel/sandbox/repos/junior/packages/junior
for i in 1 2 3 4 5 6; do
  timeout 280 npx tsc --noEmit -p . 2>&1 | grep "error TS" > /tmp/jr/casc.txt
  [ -s /tmp/jr/casc.txt ] || { echo "tsc clean"; exit 0; }
  n=$( (python3 /tmp/jr/fixargs.py ${1:-REBASE_HEAD} /tmp/jr/casc.txt; python3 /tmp/jr/unusedapp.py /tmp/jr/casc.txt) | grep -vc skip)
  [ "$n" = 0 ] && break
done
cat /tmp/jr/casc.txt | head -20
