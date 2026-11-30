#!/bin/bash
# Resolve each conflicted file with a 3-way merge that keeps both sides' clean hunks and prefers HEAD (main + lower stack) in conflicting hunks.
cd /vercel/sandbox/repos/junior
for f in $(git diff --name-only --diff-filter=U); do
  case "$f" in *baseline.yml|*baseline.json) git checkout --theirs -- "$f"; continue;; esac
  git show :2:"$f" > /tmp/jr/m-ours 2>/dev/null || { echo "SKIP(no ours) $f"; continue; }
  git show :1:"$f" > /tmp/jr/m-base 2>/dev/null || : > /tmp/jr/m-base
  git show :3:"$f" > /tmp/jr/m-theirs 2>/dev/null || { echo "SKIP(no theirs) $f"; continue; }
  git merge-file --ours -p /tmp/jr/m-ours /tmp/jr/m-base /tmp/jr/m-theirs > "$f"
  echo "resolved(ours-pref) $f"
done
