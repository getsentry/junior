#!/bin/bash
# Rebase exec step: the picked commit must typecheck. Clean picks skip conflict
# resolution, so this catches calls that no longer match the rebased signatures.
cd /vercel/sandbox/repos/junior/packages/junior
timeout 280 npx tsc --noEmit -p . --incremental --tsBuildInfoFile /tmp/jr/tsbuildinfo 2>&1 | grep "error TS" > /tmp/jr/gate.txt
[ -s /tmp/jr/gate.txt ] && { head -5 /tmp/jr/gate.txt; exit 1; }
exit 0
