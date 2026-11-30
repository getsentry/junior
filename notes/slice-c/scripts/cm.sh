#!/bin/bash
# usage: cm.sh "<subject>" "<body>" files...
subj=$1; body=$2; shift 2
git add "$@" && git -c user.name='sentry-junior[bot]' -c user.email='264270552+sentry-junior[bot]@users.noreply.github.com' commit -q --no-verify -F - <<MSG
$subj

$body

Refs #4662, #4494

Co-Authored-By: Thomas Jiang <20501235+thomasjiangcy@users.noreply.github.com>
MSG
git log --oneline -1 | cat
