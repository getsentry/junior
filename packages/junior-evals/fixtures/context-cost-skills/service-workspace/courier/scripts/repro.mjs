import { parseArgs } from "node:util";
import { runShard } from "../src/run-shard.mjs";

const { values } = parseArgs({
  options: {
    shard: { type: "string", default: "0" },
    seed: { type: "string", default: "1" },
    "lease-ms": { type: "string" },
    "retry-ms": { type: "string" },
    "skew-ms": { type: "string" },
  },
});
const number = (value) => (value === undefined ? undefined : Number(value));
const { duplicates, lost, seed, shard } = runShard({
  shard: Number(values.shard),
  seed: Number(values.seed),
  leaseMs: number(values["lease-ms"]),
  retryMs: number(values["retry-ms"]),
  skewMs: number(values["skew-ms"]),
});
console.log(`shard ${shard} seed ${seed} duplicates ${duplicates} lost ${lost}`);
