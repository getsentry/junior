import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb } from "@/chat/db";
import { createSlackConversationMessageSearchTool } from "@/chat/slack/tools/conversation-message-search";
import { parseSlackTeamId } from "@/chat/slack/ids";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { chatGetPermalinkOk } from "../fixtures/slack/factories/api";
import { queueSlackApiResponse } from "../msw/handlers/slack-api";
import { patchConfig } from "../fixtures/config";

const teamId = parseSlackTeamId("T123");
if (!teamId) {
  throw new Error("test Slack team id did not parse");
}

async function executeTool<TInput>(tool: any, input: TInput) {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  return await tool.execute(input, {} as any);
}

describe("searchConversationMessages", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("searches the authorized public workspace and returns cross-channel permalinks", async () => {
    const conversations = getAppContext().stores.conversations;
    const events = getAppContext().stores.events;
    await conversations.recordActivity({
      conversationId: "slack:CARCHIVE:1700000000.100000",
      channelName: "archive",
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "CARCHIVE",
      },
      nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
      source: "slack",
      visibility: "public",
    });
    await events.append("slack:CARCHIVE:1700000000.100000", [
      {
        data: {
          type: "message",
          messageId: "1700000000.100001",
          role: "user",
          text: "We decided the launch checklist needs a rollback owner.",
        },
        createdAtMs: Date.parse("2026-07-01T12:00:00.000Z"),
      },
    ]);
    queueSlackApiResponse("chat.getPermalink", {
      body: chatGetPermalinkOk({
        permalink:
          "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
      }),
    });
    queueSlackApiResponse("chat.getPermalink", {
      body: chatGetPermalinkOk({
        permalink:
          "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
      }),
    });
    const tool = createSlackConversationMessageSearchTool(
      getAppContext(),
      teamId,
      "slack:CREQUEST:1700000000.900000",
    );

    const result = await executeTool(tool, {
      query: "launch checklist",
      channel_id: null,
      limit: null,
    });

    expect(result).toEqual({
      query: "launch checklist",
      count: 1,
      matches: [
        {
          conversation_id: "slack:CARCHIVE:1700000000.100000",
          thread_ts: "1700000000.100000",
          message_id: "1700000000.100001",
          message_role: "user",
          message_timestamp: "2026-07-01T12:00:00.000Z",
          excerpt: expect.stringContaining("rollback owner"),
          channel_id: "CARCHIVE",
          channel_name: "archive",
          url: "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
        },
      ],
    });

    const filtered = await executeTool(tool, {
      after: null,
      annotation: null,
      before: null,
      channel_id: "CARCHIVE",
      query: null,
      limit: null,
    });
    expect(filtered).toEqual({
      channel_id: "CARCHIVE",
      count: 1,
      matches: [
        expect.objectContaining({
          channel_id: "CARCHIVE",
          conversation_id: "slack:CARCHIVE:1700000000.100000",
        }),
      ],
    });

    // With the dashboard, its link replaces the Slack thread link.
    const dashboardApp = patchConfig({
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    const dashboardTool = createSlackConversationMessageSearchTool(
      dashboardApp,
      teamId,
      "slack:CREQUEST:1700000000.900000",
    );
    const withDashboard = await executeTool(dashboardTool, {
      query: "launch checklist",
    });
    expect(withDashboard.matches[0]).toMatchObject({
      url: `https://junior.example.com/conversations/${encodeURIComponent("slack:CARCHIVE:1700000000.100000")}`,
    });

    await expect(
      executeTool(tool, {
        after: null,
        annotation: null,
        before: null,
        channel_id: null,
        query: null,
        limit: null,
      }),
    ).rejects.toBeInstanceOf(ToolInputError);

    await expect(
      executeTool(tool, {
        after: null,
        annotation: null,
        before: null,
        channel_id: "not-a-channel",
        query: null,
        limit: null,
      }),
    ).rejects.toBeInstanceOf(ToolInputError);

    await expect(
      executeTool(tool, {
        after: "2024-13-01T00:00:00.000Z",
        annotation: null,
        before: null,
        channel_id: "CARCHIVE",
        query: null,
        limit: null,
      }),
    ).rejects.toBeInstanceOf(ToolInputError);
  });
});
