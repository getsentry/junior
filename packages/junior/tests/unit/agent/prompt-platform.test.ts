import { describe, expect, it } from "vitest";
import { turnPromptPlatform } from "@/turn-steps/turn-prompt-platform";

const slackLocation = {
  id: "location-1",
  provider: "slack" as const,
  teamId: "T123",
  channelId: "C123",
  threadTs: "1712345.0001",
};

describe("turnPromptPlatform", () => {
  it("keeps a child Turn local when it has a Slack Location", () => {
    expect(turnPromptPlatform(slackLocation, "child_agent")).toBe("local");
  });

  it.each(["conversation", "thread", "automation"] as const)(
    "gives every Turn of a %s its Location's platform",
    (mode) => {
      expect(turnPromptPlatform(slackLocation, mode)).toBe("slack");
      expect(turnPromptPlatform(undefined, mode)).toBe("local");
    },
  );
});
