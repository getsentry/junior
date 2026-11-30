#!/bin/bash
# After resolving a conflicted commit: format, tsc junior, recount baseline.
cd /vercel/sandbox/repos/junior
export PATH=$PWD/node_modules/.bin:$PATH
C=$(git diff --name-only HEAD | grep -E '\.(ts|tsx)$')
[ -n "$C" ] && oxfmt $C >/dev/null 2>&1
git grep -n '^<<<<<<<\|^>>>>>>>' -- packages && echo "STILL CONFLICTED"
(cd packages/junior && rm -f tsconfig.tsbuildinfo && timeout 280 npx tsc --noEmit -p . 2>&1 | grep "error TS" > /tmp/jr/step-tsc.log); echo "tsc errors: $(wc -l < /tmp/jr/step-tsc.log)"; head -15 /tmp/jr/step-tsc.log
for P in junior-evals junior-dashboard; do (cd packages/$P && timeout 250 npx tsc --noEmit -p . 2>&1 | grep "error TS" >> /tmp/jr/step-tsc.log); done; echo "tsc errors incl evals+dashboard: $(wc -l < /tmp/jr/step-tsc.log)"; head -5 /tmp/jr/step-tsc.log
python3 /tmp/jr/rebase.py ast-grep/rules/no-host-globals-baseline.yml | grep -E "RAISE|NEW|total"
timeout 200 node scripts/check.mjs > /tmp/jr/check.log 2>&1 || { echo "CHECK FAIL"; grep -v "^\s*$" /tmp/jr/check.log | tail -8; }
timeout 200 pnpm -s ast-grep:lint > /tmp/jr/ag.log 2>&1 || { echo "AST-GREP FAIL"; grep -E "error|^\s+[0-9]+ \|" /tmp/jr/ag.log | head -8; }
timeout 100 node scripts/check-baseline-growth.mjs > /tmp/jr/bg.log 2>&1 || { echo "BASELINE GROWTH FAIL"; tail -5 /tmp/jr/bg.log; }
[ "$(wc -l < /tmp/jr/step-tsc.log)" -eq 0 ] || { echo "STEP FAILED"; exit 1; }
cd /vercel/sandbox/repos/junior && pnpm -s format:check 2>&1 | tail -2
