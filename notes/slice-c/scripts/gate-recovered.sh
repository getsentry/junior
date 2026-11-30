#!/bin/bash
# Rebase exec gate: the commit must typecheck and pass the repo checks.
cd /vercel/sandbox/repos/junior
export PATH=$PWD/node_modules/.bin:$PATH
(cd packages/junior && rm -f tsconfig.tsbuildinfo && timeout 280 npx tsc --noEmit -p . 2>&1 | grep "error TS" > /tmp/jr/step-tsc.log)
n=$(wc -l < /tmp/jr/step-tsc.log); fail=0
[ "$n" -gt 0 ] && { echo "GATE tsc errors: $n"; head -20 /tmp/jr/step-tsc.log; fail=1; }
timeout 200 node scripts/check.mjs > /tmp/jr/check.log 2>&1 || { echo "GATE CHECK FAIL"; grep -v "^\s*$" /tmp/jr/check.log | tail -8; fail=1; }
timeout 200 pnpm -s ast-grep:lint > /tmp/jr/ag.log 2>&1 || { echo "GATE AST-GREP FAIL"; tail -15 /tmp/jr/ag.log; fail=1; }
timeout 100 node scripts/check-baseline-growth.mjs > /tmp/jr/bg.log 2>&1 || { echo "GATE BASELINE GROWTH FAIL"; tail -5 /tmp/jr/bg.log; fail=1; }
exit $fail
