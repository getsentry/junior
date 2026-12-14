import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const DURATIONS_PATH = fileURLToPath(
  new URL("./integration-durations.json", import.meta.url),
);

/**
 * Splits files into `count` groups of about equal total duration. Gives each
 * file, longest first, to the group with the least time so far. A file with
 * no duration counts as the mean of the known ones.
 */
export function splitByDuration(
  files: readonly string[],
  durations: Readonly<Record<string, number>>,
  count: number,
): string[][] {
  const unique = [...new Set(files)].sort();
  const known = unique.flatMap((file) => durations[file] ?? []);
  const fallback =
    known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const weighted = unique
    .map((file) => ({ file, ms: durations[file] ?? fallback }))
    .sort((a, b) => b.ms - a.ms);
  const groups = Array.from({ length: count }, () => ({
    files: [] as string[],
    ms: 0,
  }));
  for (const { file, ms } of weighted) {
    const lightest = groups.reduce((min, group) =>
      group.ms < min.ms ? group : min,
    );
    lightest.files.push(file);
    lightest.ms += ms;
  }
  return groups.map((group) => group.files);
}

/**
 * Shards by the committed file durations instead of Vitest's path hash, so
 * the slowest files do not land in one shard. Every shard reads the same
 * file, so each file runs in exactly one shard.
 */
export default class DurationSequencer extends BaseSequencer {
  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) {
      return files;
    }
    const durations: Record<string, number> = JSON.parse(
      readFileSync(DURATIONS_PATH, "utf8"),
    );
    const keyOf = (spec: TestSpecification) =>
      path.relative(root, spec.moduleId).split(path.sep).join("/");
    const groups = splitByDuration(files.map(keyOf), durations, shard.count);
    const selected = new Set(groups[shard.index - 1]);
    return files.filter((spec) => selected.has(keyOf(spec)));
  }
}
