#!/bin/bash
# Alternate full integration runs on #4731 and #4732 with CI's settings.
export DATABASE_URL=postgres://junior:junior@localhost:5432/junior REDIS_URL=redis://localhost:6379
for i in $(seq 1 ${1:-2}); do
  for n in 31 32; do
    cd /tmp/wt$n/packages/junior
    s=$(date +%s)
    timeout 900 pnpm exec vitest run --project integration --maxWorkers=2 --testTimeout=20000 --coverage --reporter=default --reporter=json --outputFile=/tmp/perf/$n-$i.json > /tmp/perf/$n-$i.log 2>&1
    e=$(date +%s)
    echo "run $i wt$n exit=$? wall=$((e-s))s $(sed 's/\x1b\[[0-9;]*m//g' /tmp/perf/$n-$i.log | grep -E 'Duration|Tests  ' | tr -s ' ' | tr '\n' ' ')" >> /tmp/perf/summary.txt
  done
done
echo DONE >> /tmp/perf/summary.txt
