import assert from "node:assert/strict";
import { test } from "node:test";
import { runShard } from "../src/run-shard.mjs";

test("sends each job of a shard once", () => {
  for (let shard = 0; shard < 8; shard += 1) {
    const { duplicates, lost } = runShard({ shard, seed: 1 });
    assert.deepEqual({ duplicates, lost }, { duplicates: 0, lost: 0 });
  }
});
