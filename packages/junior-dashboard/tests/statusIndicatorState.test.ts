import { describe, expect, it } from "vitest";
import { statusIndicatorState } from "../src/client/conversations/StatusIndicator";

const ARCHIVED = "2026-08-07T10:00:00.000Z";

describe("statusIndicatorState", () => {
  it("orders a wait on the viewer, then a failed Turn, then work, then nothing", () => {
    expect(
      statusIndicatorState({ treeState: "needs_you", turnActive: true }),
    ).toBe("needs_you");
    expect(
      statusIndicatorState({ latestTurnFailed: true, waitsOnViewer: true }),
    ).toBe("needs_you");
    expect(
      statusIndicatorState({
        awaitingAuthorization: true,
        latestTurnFailed: true,
      }),
    ).toBe("needs_you");
    expect(
      statusIndicatorState({ latestTurnFailed: true, treeState: "needs_you" }),
    ).toBe("failed");
    expect(
      statusIndicatorState({ latestTurnFailed: true, treeState: "working" }),
    ).toBe("failed");
    expect(
      statusIndicatorState({ treeState: "done", waitsOnViewer: true }),
    ).toBe("needs_you");
    expect(statusIndicatorState({ treeState: "working" })).toBe("working");
    expect(statusIndicatorState({ turnActive: true })).toBe("working");
    expect(statusIndicatorState({ treeState: "done" })).toBeUndefined();
    expect(statusIndicatorState({})).toBeUndefined();
  });

  it("shows nothing for an archived row", () => {
    expect(
      statusIndicatorState({ archivedAt: ARCHIVED, treeState: "needs_you" }),
    ).toBeUndefined();
  });
});
