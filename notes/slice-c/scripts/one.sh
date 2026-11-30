#!/bin/bash
export DATABASE_URL=postgres://junior:junior@localhost:5432/junior REDIS_URL=redis://localhost:6379
F=$1; N=${2:-3}
for i in $(seq 1 $N); do for n in 31 32; do
  cd /tmp/wt$n/packages/junior
  pnpm exec vitest run --project integration --testTimeout=20000 $F --reporter=json --outputFile=/tmp/perf/one-$n-$i.json > /tmp/perf/one-$n-$i.log 2>&1
  python3 -c "
import json;r=json.load(open('/tmp/perf/one-$n-$i.json'))['testResults'][0];print('wt$n run $i', round((r['endTime']-r['startTime'])/1000,1))" >> /tmp/perf/one.txt
done; done; echo DONE >> /tmp/perf/one.txt
