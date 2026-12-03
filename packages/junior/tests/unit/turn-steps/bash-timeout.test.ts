import { describe, expect, it } from "vitest";
import { DEFAULT_BASH_COMMAND_TIMEOUT_MS } from "@/chat/sandbox/tool-executors";
import { bashTimeoutMs } from "@/turn-steps/tools";

const NOW_MS = 1_000_000;

describe("bashTimeoutMs", () => {
  it("keeps the timeout that fits before the step's deadline, and cuts one that does not", () => {
    const deadlineAtMs = NOW_MS + 90_000;

    expect(bashTimeoutMs(30_000, deadlineAtMs, NOW_MS)).toBe(30_000);
    expect(bashTimeoutMs(600_000, deadlineAtMs, NOW_MS)).toBe(90_000);
    // A call that gives no timeout gets the sandbox default, cut the same way.
    expect(bashTimeoutMs(undefined, deadlineAtMs, NOW_MS)).toBe(90_000);
    expect(bashTimeoutMs(undefined, NOW_MS + 3_600_000, NOW_MS)).toBe(
      DEFAULT_BASH_COMMAND_TIMEOUT_MS,
    );
  });
});
