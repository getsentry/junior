#!/bin/bash
# Fetch test / junior integration job logs for every attempt of the A/B runs.
cd /tmp/perf/ci
for p in 31:46465599312:11 32:46465527331:12; do
  IFS=: read n run max <<<"$p"
  for a in $(seq 1 $max); do
    j=$(gh api repos/getsentry/junior/actions/runs/$run/attempts/$a/jobs --paginate --jq '.jobs[] | select(.name=="test / junior integration") | "\(.id) \(.conclusion) \(.started_at) \(.completed_at)"')
    [ -z "$j" ] && continue
    echo "$n $a $j" >> jobs.txt
    id=${j%% *}
    gh api --allow-escape-sequences repos/getsentry/junior/actions/jobs/$id/logs > log-$n-$a.txt 2>/dev/null
  done
done
echo DONE >> jobs.txt
