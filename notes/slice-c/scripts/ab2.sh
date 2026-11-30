#!/bin/bash
# A/B continuation: pair 5 (#4732 started late), then pairs 6-10 together. Retries gh on 5xx.
R="getsentry/junior"; A=46465599312; B=46465527331; OUT=/tmp/jr/ab
g() { for t in 1 2 3 4 5; do o=$(gh "$@" 2>/dev/null) && { echo "$o"; return 0; }; sleep 10; done; return 1; }
jid() { g api "repos/$R/actions/runs/$1/jobs?per_page=100" -q '.jobs[] | select(.name=="test / junior integration") | .id' | head -1; }
rerun() { for t in 1 2 3 4 5; do gh api -X POST repos/$R/actions/jobs/$1/rerun >/dev/null 2>&1 && return 0; sleep 10; done; echo "RERUN FAILED $1"; }
record() { i=$1
  for x in "4731 $A" "4732 $B"; do set -- $x
    j=$(jid $2); att=$(g api repos/$R/actions/runs/$2 -q .run_attempt)
    info=$(g api repos/$R/actions/jobs/$j -q '"\(.conclusion) \(.started_at) \(.completed_at) \(.runner_name)"')
    g run view --job $j -R $R --log > $OUT/$1-$i.log
    to=$(grep -c 'Test timed out in 20000ms' $OUT/$1-$i.log)
    names=$(sed 's/\x1b\[[0-9;]*m//g; s/\^\[\[[0-9;]*m//g' $OUT/$1-$i.log | grep -oE 'FAIL .*integration.* tests/integration/[^ ]+ > .*' | sort -u | tr '\n' '|' | cut -c1-300)
    echo "pair $i PR$1 attempt=$att job=$j $info timeouts=$to fails=$names"
  done; }
waitboth() { sleep 60; while true; do
  sa=$(g api repos/$R/actions/runs/$A -q .status); sb=$(g api repos/$R/actions/runs/$B -q .status)
  [ "$sa" = completed ] && [ "$sb" = completed ] && break; sleep 30; done; }
start=${1:-5}
if [ "$start" = 5 ]; then
  rerun $(jid $B); echo "pair 5 #4732 started late $(date -u +%H:%M:%S) (#4731 started 20:58:39)"
  waitboth; record 5; start=6
fi
for i in $(seq $start 10); do
  ja=$(jid $A); jb=$(jid $B)
  rerun $ja & rerun $jb & wait
  echo "pair $i started $(date -u +%H:%M:%S) from jobs $ja $jb"
  waitboth; record $i
done
echo ABDONE
