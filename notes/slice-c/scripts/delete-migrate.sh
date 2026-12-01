#!/bin/bash
# Redo main's migration at the getter-delete pick (f4fb08733) from a clean pick.
set -e
cd /vercel/sandbox/repos/junior
git checkout HEAD -- packages ast-grep
git cherry-pick -n f4fb08733 >/dev/null 2>&1 || true
python3 /tmp/jr/auto.py $(git diff --name-only --diff-filter=U | grep -v '^ast-grep/') | tail -1
y=ast-grep/rules/no-host-globals-baseline.yml; git checkout HEAD -- $y; PATH=$PWD/node_modules/.bin:$PATH node .git/regen-baselines.mjs $y >/dev/null
git apply /tmp/jr/fixtures-hand.patch
cd packages/junior
python3 /tmp/jr/srcapp.py >/dev/null
python3 /tmp/jr/testapp.py $(git grep -l "getAppContext" -- tests | grep "\.test\.ts$") >/dev/null
F=$(git grep -l "guardianAppDeps(\|reviewContext(" -- tests | grep "\.test\.ts$")
for f in $F; do perl -0pi -e 's/\bguardianAppDeps\((?!testApp)/guardianAppDeps(testApp(), /g; s/\breviewContext\((?!\s*(app|testApp)\b)/reviewContext(testApp(), /g' $f; done
python3 /tmp/jr/testapp.py $F >/dev/null
for f in tests/unit/guardian/gate-review-scope.test.ts tests/unit/guardian/gate.test.ts; do perl -0pi -e 's/\nconst testApp = useAppContext\(\);\n//; s/^  useAppContext\(\);$/  const testApp = useAppContext();/m' $f; done
python3 /tmp/jr/signin.py
cd ../.. && npx oxfmt $(git diff --name-only HEAD -- "*.ts") >/dev/null 2>&1 || true
git grep -n "getAppContext" -- packages/junior/src packages/junior/tests | wc -l
