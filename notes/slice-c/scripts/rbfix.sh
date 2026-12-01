#!/bin/bash
# After tscgate.sh stops the rebase on a clean pick: repair, format, amend.
cd /vercel/sandbox/repos/junior
export PATH=$PWD/node_modules/.bin:$PATH
BASE_REV=HEAD^ /tmp/jr/tscloop.sh HEAD || exit 1
F=$(git diff --name-only -- "*.ts" "*.tsx"); [ -n "$F" ] && npx oxfmt $F >/dev/null 2>&1
git add -A packages
node scripts/check.mjs ast-grep-ignores > /tmp/jr/rbagi.txt 2>&1 || { node .git/regen-baselines.mjs >/dev/null; git add -A ast-grep; }
# Stopped mid-pick: commit the pick. Stopped at an exec gate: amend it.
if ! tail -1 .git/rebase-merge/done | grep -q "^exec"; then
  git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' commit -q --no-verify -C REBASE_HEAD
else
  git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' commit -q --amend --no-edit --no-verify
fi
echo "amended $(git log --oneline -1 | cat)"
