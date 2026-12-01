#!/bin/bash
# Finish the current rebase step: regen conflicted baselines, tsc, continue.
cd /vercel/sandbox/repos/junior
export PATH=$PWD/node_modules/.bin:$PATH
if grep -l '^<<<<<<<' $(git diff --name-only --diff-filter=U) 2>/dev/null; then echo "markers left"; exit 1; fi
git add -A packages ast-grep scripts 2>/dev/null
( cd packages/junior && timeout 280 npx tsc --noEmit -p . 2>&1 | grep "error TS" | head -15 ) > /tmp/jr/rbtsc.txt
if [ -s /tmp/jr/rbtsc.txt ]; then cat /tmp/jr/rbtsc.txt; echo "tsc failed"; exit 1; fi
node scripts/check.mjs ast-grep-ignores > /tmp/jr/rbagi.txt 2>&1 || { tail -5 /tmp/jr/rbagi.txt; echo "ast-grep-ignores failed"; exit 1; }
GIT_EDITOR=true git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' rebase --continue > /tmp/jr/rebase.log 2>&1
grep -E "Could not apply|Successfully" /tmp/jr/rebase.log
git status --short | grep -E "^(UU|AA|DU|UD|AU|UA|DD)"
cat .git/rebase-merge/msgnum 2>/dev/null
