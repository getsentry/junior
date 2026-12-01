#!/bin/bash
# Typecheck junior-evals and the dashboard (and junior) at every stack branch
# head, oldest first. Results: /tmp/jr/heads.txt, errors /tmp/jr/heads/<branch>.txt.
cd /vercel/sandbox/repos/junior
mkdir -p /tmp/jr/heads
: > /tmp/jr/heads.txt
for b in $(awk '{print $2}' /tmp/jr/stackorder.txt | grep -v '\.$'); do
  git checkout -q --detach "$b" || { echo "$b checkout-failed" >> /tmp/jr/heads.txt; continue; }
  out=/tmp/jr/heads/${b//\//_}.txt; : > $out
  for p in junior junior-evals junior-dashboard; do
    (cd packages/$p && timeout 400 npx tsc --noEmit -p . 2>&1 | grep "error TS" | sed "s#^#$p/#") >> $out
  done
  j=$(grep -c "^junior/" $out); e=$(grep -c "^junior-evals/" $out); d=$(grep -c "^junior-dashboard/" $out)
  echo "$b $(git rev-parse --short HEAD) junior=$j evals=$e dash=$d" >> /tmp/jr/heads.txt
done
git checkout -q jr/app-context-delete
echo DONE >> /tmp/jr/heads.txt
