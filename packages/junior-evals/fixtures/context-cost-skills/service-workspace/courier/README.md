# courier

Sends the notification jobs of one shard in batches.

- `node --test` runs the tests.
- `node scripts/repro.mjs --shard <n> --seed <n>` simulates one shard and
  prints how many jobs were sent twice and how many were never sent. Other
  options: `--lease-ms`, `--retry-ms`, `--skew-ms`.
