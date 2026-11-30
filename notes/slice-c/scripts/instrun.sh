#!/bin/bash
export DATABASE_URL=postgres://junior:junior@localhost:5432/junior REDIS_URL=redis://localhost:6379
for n in 31 32; do
  cd /tmp/wt$n/packages/junior; rm -f /tmp/perf/inst-$n.log
  s=$(date +%s)
  PERF_LOG=/tmp/perf/inst-$n.log timeout 900 pnpm exec vitest run --project integration --maxWorkers=2 --testTimeout=20000 --coverage --reporter=json --outputFile=/tmp/perf/i$n.json > /tmp/perf/i$n.log 2>&1
  echo "inst wt$n wall=$(( $(date +%s)-s ))s" >> /tmp/perf/summary.txt
done; echo INSTDONE >> /tmp/perf/summary.txt
