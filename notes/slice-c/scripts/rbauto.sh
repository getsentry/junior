#!/bin/bash
# Drive the rebase until a step needs a person: conflicts that auto.py leaves,
# tsc errors that tscloop.sh cannot fix, or the end of the todo.
cd /vercel/sandbox/repos/junior
for n in $(seq 1 ${1:-10}); do
  [ -d .git/rebase-merge ] || { echo "rebase done"; exit 0; }
  for f in $(git status --short | awk '$1=="DU"{print $2}'); do git rm -q "$f"; done
  if [ -n "$(git diff --name-only --diff-filter=U)" ] || [ -n "$(git diff --cached --name-only)" ]; then
    out=$(/tmp/jr/rbstep.sh 2>&1); echo "$out" | grep -E "Could not apply|markers left|tsc failed|ast-grep-ignores failed|hunks|LEFT|Successfully" | tail -6
    echo "$out" | grep -q "markers left\|tsc failed\|ast-grep-ignores failed" && exit 1
    echo "$out" | grep -q "LEFT " && exit 1
  elif grep -q "^exec" .git/rebase-merge/done 2>/dev/null && [ "$(tail -1 .git/rebase-merge/done)" = "exec /tmp/jr/tscgate.sh" ] && [ -s /tmp/jr/gate.txt ]; then
    /tmp/jr/rbfix.sh || exit 1; : > /tmp/jr/gate.txt
    GIT_EDITOR=true git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' rebase --continue > /tmp/jr/rebase.log 2>&1
    grep -E "Could not apply|Successfully|failed" /tmp/jr/rebase.log | tail -3
    U=$(git diff --name-only --diff-filter=U | grep -v '^ast-grep/rules/'); [ -n "$U" ] && { (cd packages/junior 2>/dev/null; true); python3 /tmp/jr/dropapp.py $U >/dev/null; python3 /tmp/jr/dupapp.py $U >/dev/null; python3 /tmp/jr/auto.py $U | tail -1; }
  else
    GIT_EDITOR=true git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' rebase --continue > /tmp/jr/rebase.log 2>&1
    grep -E "Could not apply|Successfully|failed" /tmp/jr/rebase.log | tail -3
    U=$(git diff --name-only --diff-filter=U | grep -v '^ast-grep/rules/'); [ -n "$U" ] && { (cd packages/junior 2>/dev/null; true); python3 /tmp/jr/dropapp.py $U >/dev/null; python3 /tmp/jr/dupapp.py $U >/dev/null; python3 /tmp/jr/auto.py $U | tail -1; }
  fi
  echo "step $n: $(cat .git/rebase-merge/msgnum 2>/dev/null)/$(cat .git/rebase-merge/end 2>/dev/null) $(git log --oneline -1 | cut -c1-70)"
done
