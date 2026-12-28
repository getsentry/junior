import { describe, expect, it } from "vitest";
import { buildTurnLimitResponse } from "@/chat/tool-runtime/turn-limit";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("turn execution limit", () => {
  it("gives users an actionable response without internal implementation details", () => {
    const response = buildTurnLimitResponse(testApp(), "abc123");

    expect(response).toContain("reached its execution limit");
    expect(response).toContain("smaller or more specific request");
    expect(response).toContain("event_id=abc123");
    expect(response).not.toContain("continuation");
  });
});
