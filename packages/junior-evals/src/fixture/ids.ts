import { createHash } from "node:crypto";
import { relative } from "node:path";
import { expect } from "vitest";

const fixtureIdCounts = new Map<string, number>();

export function fixtureId(kind: string, length: number): string {
  const { currentTestName, testPath } = expect.getState();
  const test = `${testPath ? relative(process.cwd(), testPath) : ""} > ${currentTestName ?? ""}`;
  const scope = `${test} > ${kind}`;
  const count = (fixtureIdCounts.get(scope) ?? 0) + 1;
  fixtureIdCounts.set(scope, count);
  return createHash("sha256")
    .update(`${scope} > ${count}`)
    .digest("hex")
    .slice(0, length);
}
