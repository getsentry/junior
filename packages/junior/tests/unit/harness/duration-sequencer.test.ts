import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { splitByDuration } from "../../fixtures/duration-sequencer";

function loadIntegrationShardInput() {
  const packageRoot = new URL("../../../", import.meta.url);
  const files = globSync("tests/integration/**/*.test.ts", {
    cwd: packageRoot,
  });
  const durations: Record<string, number> = JSON.parse(
    readFileSync(
      new URL("tests/fixtures/integration-durations.json", packageRoot),
      "utf8",
    ),
  );
  return { durations, files };
}

describe("splitByDuration", () => {
  it("runs every integration test file in exactly one shard", () => {
    const { durations, files } = loadIntegrationShardInput();
    expect(files.length).toBeGreaterThan(0);
    for (const count of [1, 2, 3, 4, 5, 6]) {
      const shards = splitByDuration(files, durations, count);
      expect(shards).toHaveLength(count);
      expect(shards.flat().sort()).toEqual([...files].sort());
    }
  });

  it("keeps each integration shard within one file of an even split", () => {
    const input = loadIntegrationShardInput();
    const { durations } = input;
    const files = input.files.filter((file) => file in durations);
    const ms = (file: string) => durations[file] ?? 0;
    const total = files.reduce((sum, file) => sum + ms(file), 0);
    const longest = Math.max(...files.map(ms));
    for (const shard of splitByDuration(files, durations, 4)) {
      const shardTotal = shard.reduce((sum, file) => sum + ms(file), 0);
      expect(shardTotal).toBeLessThanOrEqual(total / 4 + longest);
    }
  });

  it("puts files with no duration in exactly one shard", () => {
    const shards = splitByDuration(
      ["slow.test.ts", "new-a.test.ts", "new-b.test.ts", "fast.test.ts"],
      { "fast.test.ts": 10, "slow.test.ts": 90 },
      2,
    );

    expect(shards).toEqual([
      ["slow.test.ts", "fast.test.ts"],
      ["new-a.test.ts", "new-b.test.ts"],
    ]);
  });

  it("gives every shard the same split for the same input", () => {
    const { durations, files } = loadIntegrationShardInput();
    const reversed = [...files].reverse();

    expect(splitByDuration(reversed, durations, 4)).toEqual(
      splitByDuration(files, durations, 4),
    );
  });
});
