#!/bin/bash
# Pre-push gate for one stack commit. Run from the repo root on the commit.
# Usage: gate.sh [integration test files changed by the commit...]
# Env for tests: DATABASE_URL, REDIS_URL (CI-like local services).
set -u
cd "$(git rev-parse --show-toplevel)"
fail=0
step() { local name=$1; shift; if "$@" > /tmp/gate-$name.log 2>&1; then echo "ok   $name"; else echo "FAIL $name (/tmp/gate-$name.log)"; fail=1; fi; }
for p in junior junior-evals junior-dashboard; do
  step "tsc-$p" bash -c "cd packages/$p && npx tsc --noEmit -p ."
done
step check node scripts/check.mjs
step ast-grep pnpm ast-grep:lint
step baseline node scripts/check-baseline-growth.mjs
step format pnpm format:check
changed=$(git diff --name-only HEAD~1 -- '*.ts' '*.tsx' | while read -r f; do [ -f "$f" ] && echo "$f"; done)
[ -n "$changed" ] && step oxlint npx oxlint $changed
step unit-component bash -c "cd packages/junior && pnpm exec vitest run --project unit --project component"
if [ $# -gt 0 ]; then
  step integration bash -c "cd packages/junior && pnpm exec vitest run --project integration --testTimeout=20000 $*"
fi
exit $fail
