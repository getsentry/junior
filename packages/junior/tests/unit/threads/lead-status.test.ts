import { describe, it, expect } from "vitest";
import type { LiveAnnotation } from "@sentry/junior-plugin-api";
import { openChangeStatus } from "@/lead/report";

const pending = { passed: 1, failed: 0, pending: 1 };
const passing = { passed: 2, failed: 0, pending: 0 };

function pull(
  key: string,
  checks?: typeof pending | "pending",
  status = "open",
): LiveAnnotation {
  const at = "2026-12-01T00:00:00Z";
  return {
    key,
    label: key,
    plugin: "review",
    status,
    kind: "object",
    url: null,
    objectType: "code_change",
    title: "Upgrade",
    displayType: "Pull request",
    facts: { type: "code_change", ...(checks ? { checks } : undefined) },
    createdAt: at,
    updatedAt: at,
  };
}

describe("Lead status", () => {
  it("counts each open change of the active children once, even on a shared PR", () => {
    const first = pull("#1", passing);
    const second = pull("#2", pending);
    const third = pull("#3", { passed: 3, failed: 1, pending: 0 });
    const closed = pull("#4", passing, "merged");
    const other = pull("#5", passing);
    expect(
      openChangeStatus(
        [first, second, first, third, closed],
        [first, second, third, closed, other],
      ),
    ).toBe("3 PRs open · 1 of 3 green");
  });
  it("does not imply that missing checks passed or count an unrelated change", () => {
    const changes = [
      pull("#1"),
      pull("#2", "pending"),
      pull("#3", { passed: 0, failed: 0, pending: 0 }),
    ];
    expect(openChangeStatus(changes, changes)).toBe("3 PRs open");
    expect(openChangeStatus([], changes)).toBeUndefined();
  });
});
