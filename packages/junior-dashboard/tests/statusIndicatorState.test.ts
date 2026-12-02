import { describe, expect, it } from "vitest";
import { statusIndicatorState } from "../src/client/conversations/StatusIndicator";

const ARCHIVED = "2026-08-07T10:00:00.000Z";

describe("statusIndicatorState", () => {
  it("shows needs_input, failed, and working, and nothing for the rest", () => {
    for (const status of ["needs_input", "failed", "working"] as const) {
      expect(statusIndicatorState({ status })).toBe(status);
    }
    for (const status of ["idle", "done", "stopped"] as const) {
      expect(statusIndicatorState({ status })).toBeUndefined();
    }
    expect(statusIndicatorState({})).toBeUndefined();
  });

  it("shows the roll-up of a row with a tree over its own status", () => {
    expect(
      statusIndicatorState({ status: "done", treeState: "needs_input" }),
    ).toBe("needs_input");
    expect(
      statusIndicatorState({ status: "working", treeState: "working" }),
    ).toBe("working");
  });

  it("shows nothing for an archived row", () => {
    expect(
      statusIndicatorState({ archivedAt: ARCHIVED, treeState: "needs_input" }),
    ).toBeUndefined();
  });
});
