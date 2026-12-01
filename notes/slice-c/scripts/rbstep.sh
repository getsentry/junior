#!/bin/bash
# Finish the current rebase step, then stop at the next conflict:
# auto-resolve baselines (both + regen) and app-arg-only hunks (auto.py),
# tsc (with one fixargs.py pass), ast-grep-ignores, continue.
cd /vercel/sandbox/repos/junior
export PATH=$PWD/node_modules/.bin:$PATH
for y in $(git diff --name-only --diff-filter=U -- ast-grep/rules); do git checkout HEAD -- $y; node .git/regen-baselines.mjs $y >/dev/null; done
# Main deleted these files (status DU). Keep them deleted.
git status --short | awk '$1=="DU"{print $2}' | xargs -r git rm -q
if grep -l '^<<<<<<<' $(git diff --name-only --diff-filter=U) 2>/dev/null; then echo "markers left"; exit 1; fi
git add -A packages ast-grep scripts 2>/dev/null
F=$(git diff --cached --name-only --diff-filter=AM HEAD -- "*.ts" "*.tsx"); [ -n "$F" ] && npx oxfmt $F >/dev/null 2>&1; git add -A packages
tscrun() { ( cd packages/junior && timeout 280 npx tsc --noEmit -p . 2>&1 | grep "error TS" ) > /tmp/jr/rbtsc.txt; }
tscrun
if [ -s /tmp/jr/rbtsc.txt ]; then
  /tmp/jr/tscloop.sh $(git rev-parse REBASE_HEAD 2>/dev/null || echo HEAD) >/dev/null; F=$(git diff --name-only -- "*.ts"); [ -n "$F" ] && npx oxfmt $F >/dev/null 2>&1; git add -A packages; tscrun
fi
if [ -s /tmp/jr/rbtsc.txt ]; then head -20 /tmp/jr/rbtsc.txt; echo "tsc failed"; exit 1; fi
node scripts/check.mjs ast-grep-ignores > /tmp/jr/rbagi.txt 2>&1 || { node .git/regen-baselines.mjs >/dev/null; git add -A ast-grep; node scripts/check.mjs ast-grep-ignores > /tmp/jr/rbagi.txt 2>&1; } || { tail -5 /tmp/jr/rbagi.txt; echo "ast-grep-ignores failed"; exit 1; }
GIT_EDITOR=true git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' rebase --continue > /tmp/jr/rebase.log 2>&1
grep -E "Could not apply|Successfully" /tmp/jr/rebase.log
U=$(git diff --name-only --diff-filter=U | grep -v '^ast-grep/rules/')
[ -n "$U" ] && { python3 /tmp/jr/dropapp.py $U >/dev/null; python3 /tmp/jr/dupapp.py $U >/dev/null; python3 /tmp/jr/auto.py $U; }
git status --short | grep -E "^(UU|AA|DU|UD|AU|UA|DD)"
cat .git/rebase-merge/msgnum 2>/dev/null
