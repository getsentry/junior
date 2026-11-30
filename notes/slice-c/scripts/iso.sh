#!/bin/bash
# Isolated per-file timing, alternating branches. Usage: iso.sh N file...
export DATABASE_URL=postgres://junior:junior@localhost:5432/junior REDIS_URL=redis://localhost:6379
N=$1; shift
for i in $(seq 1 $N); do for n in 31 32; do
  cd /tmp/wt$n/packages/junior
  pnpm exec vitest run --project integration --maxWorkers=1 --testTimeout=20000 "$@" --reporter=json --outputFile=/tmp/perf/iso-$n-$i.json > /tmp/perf/iso-$n-$i.log 2>&1
done; done; echo DONE > /tmp/perf/iso.done
