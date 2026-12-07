import { describe, expect, it } from "vitest";
import { createSlackMessageAddReactionTool } from "@/chat/slack/tools/message-add-reaction";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { SlackToolContext } from "@/chat/slack/tool-support/context";
import { parseSlackChannelId, parseSlackTeamId } from "@/chat/slack/ids";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";

// The emoji names that reached Slack.
const reactedEmoji = () =>
  slackApiOutbox.reactionAdds().map((call) => call.params["name"]);

const TEST_MESSAGE_TS = parseSlackMessageTs("1700000000.100");
if (!TEST_MESSAGE_TS) {
  throw new Error("Test message timestamp must be a valid Slack ts");
}
const TEST_CHANNEL_ID = parseSlackChannelId("C123");
if (!TEST_CHANNEL_ID) {
  throw new Error("Test Slack channel ID must be valid");
}
const TEST_TEAM_ID = parseSlackTeamId("T123");
if (!TEST_TEAM_ID) {
  throw new Error("Test Slack team ID must be valid");
}

const TEST_SLACK_CONTEXT: SlackToolContext = {
  destinationChannelId: TEST_CHANNEL_ID,
  locationChannelId: TEST_CHANNEL_ID,
  messageChannelId: TEST_CHANNEL_ID,
  messageTs: TEST_MESSAGE_TS,
  teamId: TEST_TEAM_ID,
};

function createState() {
  const cache = new Map<string, unknown>();
  return {
    getOperationResult: <T>(key: string): T | undefined =>
      cache.get(key) as T | undefined,
    setOperationResult: async (key: string, value: unknown): Promise<void> => {
      cache.set(key, value);
    },
  };
}

const testApp = useAppContext();

describe("addReaction tool", () => {
  it("always bypasses action review", () => {
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      TEST_SLACK_CONTEXT,
      createState(),
    );

    expect(tool.approvalMode).toBe("approve");
  });

  it("rejects non-alias emoji input", async () => {
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      TEST_SLACK_CONTEXT,
      createState(),
    );
    if (!tool.execute) {
      throw new Error("Expected executable tool");
    }

    await expect(tool.execute({ emoji: "✅" }, {} as any)).rejects.toThrow(
      ToolInputError,
    );
    expect(reactedEmoji()).toEqual([]);
  });

  it("normalizes valid alias emoji names", async () => {
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      TEST_SLACK_CONTEXT,
      createState(),
    );
    if (!tool.execute) {
      throw new Error("Expected executable tool");
    }

    const result = await tool.execute({ emoji: ":Thumbs_Up:" }, {});
    expect(result).toEqual(
      expect.objectContaining({
        emoji: "thumbs_up",
      }),
    );
    expect(reactedEmoji()).toEqual(["thumbs_up"]);
  });

  it("preserves documented Slack skin-tone modifiers", async () => {
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      TEST_SLACK_CONTEXT,
      createState(),
    );
    if (!tool.execute) {
      throw new Error("Expected executable tool");
    }

    const result = await tool.execute({ emoji: ":thumbsup::skin-tone-6:" }, {});
    expect(result).toEqual(
      expect.objectContaining({
        emoji: "thumbsup::skin-tone-6",
      }),
    );
    expect(reactedEmoji()).toEqual(["thumbsup::skin-tone-6"]);
  });
});
