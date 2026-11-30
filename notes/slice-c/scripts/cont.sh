#!/bin/bash
cd /vercel/sandbox/repos/junior
export GIT_COMMITTER_NAME='sentry-junior[bot]' GIT_COMMITTER_EMAIL='264270552+sentry-junior[bot]@users.noreply.github.com' GIT_EDITOR=true
git add -u
if [ -z "$(git diff --name-only --diff-filter=U)" ] && [ ! -f .git/rebase-merge/patch ] && [ ! -f .git/REBASE_HEAD ] && ! git diff --cached --quiet; then git commit -q --amend --no-edit --no-verify; echo amended; fi
git rebase --continue > /tmp/jr/rb-main.log 2>&1; rc=$?
echo "rc=$rc at=$(test -d .git/rebase-merge && cat .git/rebase-merge/msgnum)/$(test -d .git/rebase-merge && cat .git/rebase-merge/end) head=$(git log -1 --format='%h %s' | cut -c1-70)"
grep -E "^Could not apply|Successfully|^GATE|^src/|^tests/|^executing|warning: execution failed" /tmp/jr/rb-main.log | head -30
git diff --name-only --diff-filter=U
