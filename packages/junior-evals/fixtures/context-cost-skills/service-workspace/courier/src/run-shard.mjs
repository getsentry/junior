import { config } from "./config.mjs";
import { createLease } from "./lease.mjs";
import { createOutbox } from "./outbox.mjs";
import { createTransport } from "./transport.mjs";

export const JOBS_PER_SHARD = 200;

export function runShard({
  shard,
  seed,
  leaseMs = config.leaseMs,
  retryMs = config.retryMs,
  skewMs = 0,
}) {
  let clock = 0;
  const lease = createLease({ leaseMs, skewMs, now: () => clock });
  const transport = createTransport({ shard, seed });
  const outbox = createOutbox({
    batchSize: config.batchSize,
    send: transport.send,
  });
  const ids = Array.from(
    { length: JOBS_PER_SHARD },
    (_, index) => `job-${shard}-${index}`,
  );
  for (const id of ids) outbox.add({ id });
  let rounds = 0;
  while (outbox.remaining > 0 && rounds < JOBS_PER_SHARD * 2) {
    if (lease.expired) lease.renew();
    outbox.flush();
    clock += retryMs;
    rounds += 1;
  }
  const counts = ids.map((id) => transport.delivered.get(id) ?? 0);
  return {
    shard,
    seed,
    duplicates: counts.filter((count) => count > 1).length,
    lost: counts.filter((count) => count === 0).length,
  };
}
