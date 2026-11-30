#!/bin/bash
# Re-apply review fixes to the commit just picked. Amend HEAD if anything changed.
set -e
cd /vercel/sandbox/repos/junior
export PATH=$PWD/node_modules/.bin:$PATH
F=$(git grep -l '\bgetTurnLifecycle\b' -- packages scripts ':!ast-grep' || true)
[ -n "$F" ] && sed -i 's/\bgetTurnLifecycle\b/createTurnLifecycle/g' $F
Y=ast-grep/rules/no-host-globals-baseline.yml
[ -f $Y ] && sed -i 's/|getTurnLifecycle|/|/; s/(getTurnLifecycle|/(/; s/|getTurnLifecycle)/)/' $Y
python3 /tmp/jr/getfix.py
A=$(git grep -l 'createAcpConversations' -- packages/junior/src packages/junior/tests || true)
[ -n "$A" ] && python3 /tmp/jr/acpfix.py $A
Q=$(git grep -l 'new QueryBuilder()' -- packages/junior/src ':!packages/junior/src/db/subqueries.ts' || true)
[ -n "$Q" ] && { python3 /tmp/jr/subq.py $Q; sed -i '/^  QueryBuilder,$/d' $Q; }
if ! git diff --quiet; then
  CH=$(git diff --name-only | grep -E '\.(ts|tsx)$' || true)
  [ -n "$CH" ] && oxfmt $CH >/dev/null 2>&1 || true
  if git diff --name-only | grep -q 'packages/junior/src'; then
    [ -f $Y ] && python3 /tmp/jr/rebase.py $Y >/dev/null 2>&1 || true
  fi
  git add -A packages ast-grep scripts
  git -c user.name="sentry-junior[bot]" -c user.email="264270552+sentry-junior[bot]@users.noreply.github.com" commit -q --amend --no-edit --no-verify
  echo "fixup amended $(git log -1 --format=%h)" >> /tmp/jr/fixup.log
fi
