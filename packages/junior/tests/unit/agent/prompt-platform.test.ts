import { describe, expect, it } from "vitest";
import { promptPlatform } from "@/chat/agent/prompt";

const slackRun = {
  delivery: async () => {},
  location: {
    id: "location-1",
    provider: "slack" as const,
    teamId: "T123",
    channelId: "C123",
    threadTs: "1712345.0001",
  },
};

describe("promptPlatform", () => {
  it("keeps a child Turn local when it has a Delivery and a Slack Location", () => {
    expect(promptPlatform(slackRun, "child_agent")).toBe("local");
    expect(promptPlatform(slackRun, "conversation")).toBe("slack");
  });

  it.each(["thread", "automation"] as const)(
    "gives every Turn of a %s its Location's platform",
    (mode) => {
      const { delivery: _delivery, ...runWithoutDelivery } = slackRun;
      expect(promptPlatform(slackRun, mode)).toBe("slack");
      expect(promptPlatform(runWithoutDelivery, mode)).toBe("slack");
      expect(promptPlatform({}, mode)).toBe("local");
    },
  );
});
