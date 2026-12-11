import { describe, expect, it } from "vitest";
import { createSlackChannelJoinTool } from "@/chat/slack/tools/channel-join";
import { createSlackChannelListMessagesTool } from "@/chat/slack/tools/channel-list-messages";
import { createSlackMessageAddReactionTool } from "@/chat/slack/tools/message-add-reaction";
import { createSlackSendFilesTool } from "@/chat/slack/tools/send-files";
import type {
  SlackPostTarget,
  SlackToolContext,
} from "@/chat/slack/tool-support/context";
import { readSandboxFileUpload } from "@/chat/sandbox/file-uploads";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { ToolState } from "@/chat/tool-support/types";
import { parseSlackChannelId, parseSlackTeamId } from "@/chat/slack/ids";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import {
  conversationsHistoryPage,
  conversationsInfoOk,
  conversationsJoinOk,
  reactionsAddOk,
} from "../fixtures/slack/factories/api";
import {
  getCapturedSlackApiCalls,
  queueSlackApiError,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

function createToolState(): ToolState {
  const operationResultCache = new Map<string, unknown>();

  return {
    getOperationResult: <T>(operationKey: string): T | undefined =>
      operationResultCache.get(operationKey) as T | undefined,
    setOperationResult: async (operationKey, result) => {
      operationResultCache.set(operationKey, result);
    },
  };
}

type ContextOverrides = Omit<
  Partial<SlackToolContext>,
  | "destinationChannelId"
  | "messageChannelId"
  | "messageTs"
  | "locationChannelId"
  | "teamId"
  | "threadTs"
> & {
  destinationChannelId?: string;
  messageChannelId?: string;
  messageTs?: string;
  locationChannelId?: string;
  teamId?: string;
  threadTs?: string;
};

function requireSlackChannelId(value: string) {
  const channelId = parseSlackChannelId(value);
  if (!channelId) {
    throw new Error(`Invalid test Slack channel ID: ${value}`);
  }
  return channelId;
}

function requireSlackTeamId(value: string) {
  const teamId = parseSlackTeamId(value);
  if (!teamId) {
    throw new Error(`Invalid test Slack team ID: ${value}`);
  }
  return teamId;
}

function requireSlackMessageTs(value: string) {
  const timestamp = parseSlackMessageTs(value);
  if (!timestamp) {
    throw new Error(`Invalid test Slack timestamp: ${value}`);
  }
  return timestamp;
}

function createContext(
  _userText: string,
  overrides: ContextOverrides = {},
): SlackToolContext & SlackPostTarget {
  const locationChannelId = requireSlackChannelId(
    overrides.locationChannelId ?? "C123",
  );
  const destinationChannelId =
    overrides.destinationChannelId !== undefined
      ? requireSlackChannelId(overrides.destinationChannelId)
      : locationChannelId;
  const teamId = requireSlackTeamId(overrides.teamId ?? "T123");
  const {
    locationChannelId: _locationChannelId,
    destinationChannelId: _destinationChannelId,
    messageChannelId: overrideMessageChannelId,
    messageTs: overrideMessageTs,
    teamId: _teamId,
    threadTs: overrideThreadTs,
    ...rest
  } = overrides;
  const messageTs = requireSlackMessageTs(
    overrideMessageTs ?? "1700000000.321",
  );
  const threadTs = overrideThreadTs
    ? requireSlackMessageTs(overrideThreadTs)
    : undefined;
  return {
    destinationChannelId,
    locationChannelId,
    messageChannelId: requireSlackChannelId(
      overrideMessageChannelId ?? locationChannelId,
    ),
    messageTs,
    teamId,
    ...(threadTs ? { threadTs } : undefined),
    ...rest,
  };
}

function createSandbox(files: Record<string, Buffer> = {}): SandboxWorkspace {
  return {
    readFileToBuffer: async ({ path }) => files[path] ?? null,
    runCommand: async () => ({
      exitCode: 0,
      stdout: "text/plain\n",
      stderr: "",
    }),
    writeFiles: async () => undefined,
  };
}

function createMaterializeFile(files: Record<string, Buffer> = {}) {
  const sandbox = createSandbox(files);
  return (input: { path: string; filename?: string; mimeType?: string }) =>
    readSandboxFileUpload(sandbox, input);
}

async function executeTool<TInput>(
  tool: any,
  input: TInput,
  options: { toolCallId?: string } = {},
) {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  return await tool.execute(input, options as any);
}

describe("slack channel tools", () => {
  it("uses Location for sendFiles and Destination for channel reads", async () => {
    const context = createContext("share this in the current channel", {
      locationChannelId: "D123",
      destinationChannelId: "C0SHARED",
    });
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.113", text: "shared", user: "U1" }],
      }),
    });

    await executeTool(
      createSlackSendFilesTool(
        testApp(),
        context,
        createToolState(),
        createMaterializeFile({
          "/tmp/shared.txt": Buffer.from("shared update"),
        }),
        "conversation-test",
      ),
      { files: [{ path: "/tmp/shared.txt" }] },
    );
    await executeTool(createSlackChannelListMessagesTool(testApp(), context), {
      limit: 10,
    });

    expect(
      getCapturedSlackApiCalls("files.completeUploadExternal")[0]?.params,
    ).toMatchObject({
      channel_id: "D123",
      thread_ts: "1700000000.321",
    });
    expect(
      getCapturedSlackApiCalls("conversations.history")[0]?.params,
    ).toMatchObject({
      channel: "C0SHARED",
    });
  });

  it("lists channel messages across history parameters and forwards filters", async () => {
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.300", text: "hello", user: "U1" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    const result = await executeTool(tool, {
      channel_id: null,
      limit: 150,
      cursor: null,
      oldest: "1690000000.000",
      latest: "1710000000",
      inclusive: null,
      max_pages: 3,
    });

    expect(result).toMatchObject({
      channel_id: "C123",
      count: 1,
    });
    expect(result).not.toHaveProperty("next_cursor");
    expect(result.messages).toMatchObject([
      { slack_ts: "1700000000.300", text: "hello", user: "U1" },
    ]);

    const historyCalls = getCapturedSlackApiCalls("conversations.history");
    expect(historyCalls).toHaveLength(1);
    expect(historyCalls[0]?.params).toMatchObject({
      channel: "C123",
      oldest: "1690000000.000",
      latest: "1710000000",
    });
    expect(String(historyCalls[0]?.params["limit"])).toBe("150");
  });

  it("reads 25 messages by default and returns only the message fields that the model reads", async () => {
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [
          {
            type: "message",
            ts: "1700000000.300",
            user: "U1",
            text: "deploy is done",
            team: "T123",
            client_msg_id: "c0ffee",
            blocks: [{ type: "rich_text", elements: [] }],
            user_profile: { real_name: "Pat", image_72: "https://example.com" },
            thread_ts: "1700000000.300",
            reply_count: 3,
            reply_users: ["U2"],
            latest_reply: "1700000000.400",
            files: [
              {
                id: "F1",
                name: "log.txt",
                mimetype: "text/plain",
                size: 12,
                url_private: "https://files.slack.com/F1",
              },
            ],
          },
        ],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    const result = await executeTool(tool, {});

    expect(result.messages).toEqual([
      {
        slack_ts: "1700000000.300",
        user: "U1",
        text: "deploy is done",
        thread_ts: "1700000000.300",
        type: "message",
        reply_count: 3,
        files: [
          { id: "F1", name: "log.txt", mimetype: "text/plain", size: 12 },
        ],
      },
    ]);
    expect(
      String(
        getCapturedSlackApiCalls("conversations.history")[0]?.params["limit"],
      ),
    ).toBe("25");
  });

  it("normalizes Slack thread references before listing channel messages", async () => {
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.300000", text: "hello", user: "U1" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    const result = await executeTool(tool, {
      oldest: "slack:C123:1690000000.000000",
      latest: " slack:C123:1710000000.000000 ",
    });

    expect(result).toMatchObject({
      channel_id: "C123",
      count: 1,
    });
    expect(
      getCapturedSlackApiCalls("conversations.history")[0]?.params,
    ).toMatchObject({
      channel: "C123",
      oldest: "1690000000.000000",
      latest: "1710000000.000000",
    });
  });

  it("normalizes numeric channel history timestamps before calling Slack", async () => {
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.300000", text: "hello", user: "U1" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    const result = await executeTool(tool, {
      oldest: 1690000000.123456,
      latest: 1710000000.654321,
    });

    expect(result).toMatchObject({
      channel_id: "C123",
      count: 1,
    });
    expect(
      getCapturedSlackApiCalls("conversations.history")[0]?.params,
    ).toMatchObject({
      channel: "C123",
      oldest: "1690000000.123456",
      latest: "1710000000.654321",
    });
  });

  it("rejects invalid channel history timestamps before calling Slack", async () => {
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    await expect(
      executeTool(tool, { latest: "slack:C123:not-a-timestamp" }),
    ).rejects.toThrow("Invalid `latest` Slack timestamp");
    expect(getCapturedSlackApiCalls("conversations.history")).toHaveLength(0);
  });

  it("rejects blank channel history timestamps before calling Slack", async () => {
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    await expect(executeTool(tool, { oldest: "   " })).rejects.toThrow(
      "Invalid `oldest` Slack timestamp",
    );
    expect(getCapturedSlackApiCalls("conversations.history")).toHaveLength(0);
  });

  it("rejects channel history timestamp references for other channels", async () => {
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    await expect(
      executeTool(tool, {
        oldest: "slack:C0OTHER:1710000000.000000",
      }),
    ).rejects.toThrow("Invalid `oldest` Slack timestamp");
    expect(getCapturedSlackApiCalls("conversations.history")).toHaveLength(0);
  });

  it("traverses conversation history pagination up to the requested limit", async () => {
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.500", text: "page-1", user: "U1" }],
        nextCursor: "cursor-next",
      }),
    });
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.501", text: "page-2", user: "U2" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    const result = await executeTool(tool, {
      limit: 2,
      max_pages: 3,
    });

    expect(result).toMatchObject({
      channel_id: "C123",
      count: 2,
    });
    expect(result).not.toHaveProperty("next_cursor");
    expect(result.messages).toMatchObject([
      { slack_ts: "1700000000.500", text: "page-1", user: "U1" },
      { slack_ts: "1700000000.501", text: "page-2", user: "U2" },
    ]);

    const historyCalls = getCapturedSlackApiCalls("conversations.history");
    expect(historyCalls).toHaveLength(2);
    expect(String(historyCalls[0]?.params["limit"])).toBe("2");
    expect(historyCalls[1]?.params).toMatchObject({
      channel: "C123",
      cursor: "cursor-next",
    });
    expect(String(historyCalls[1]?.params["limit"])).toBe("1");
  });

  it("returns a recoverable tool error when Slack rejects a stale history cursor", async () => {
    queueSlackApiError("conversations.history", {
      error: "invalid_cursor",
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list channel messages"),
    );

    await expect(
      executeTool(tool, { cursor: "expired-cursor", limit: 10 }),
    ).rejects.toThrow("supplied Slack history cursor is no longer valid");

    const historyCalls = getCapturedSlackApiCalls("conversations.history");
    expect(historyCalls).toHaveLength(1);
    expect(historyCalls[0]?.params).toMatchObject({
      channel: "C123",
      cursor: "expired-cursor",
    });
  });

  it("lists history for another public channel when channel_id is provided", async () => {
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0OTHER",
        isPrivate: false,
      }),
    });
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.700", text: "other-channel", user: "U3" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list other channel", {
        locationChannelId: "C123",
      }),
    );

    const result = await executeTool(tool, {
      channel_id: "C0OTHER",
      limit: 5,
    });

    expect(result).toMatchObject({
      channel_id: "C0OTHER",
      count: 1,
    });
    expect(getCapturedSlackApiCalls("conversations.info")).toHaveLength(1);
    expect(
      getCapturedSlackApiCalls("conversations.history")[0]?.params,
    ).toMatchObject({
      channel: "C0OTHER",
    });
  });

  it("blocks history for a private channel_id outside the current conversation", async () => {
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0PRIVATE",
        isPrivate: true,
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list private channel"),
    );

    await expect(
      executeTool(tool, { channel_id: "C0PRIVATE" }),
    ).rejects.toThrow("private");
    expect(getCapturedSlackApiCalls("conversations.history")).toHaveLength(0);
  });

  it("adds a reaction to the implicitly targeted inbound message", async () => {
    queueSlackApiResponse("reactions.add", {
      body: reactionsAddOk(),
    });
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      createContext("yep"),
      createToolState(),
    );

    const result = await executeTool(tool, {
      emoji: ":wave:",
    });

    expect(result).toMatchObject({
      channel_id: "C123",
      message_ts: "1700000000.321",
      emoji: "wave",
    });
    const reactionCalls = getCapturedSlackApiCalls("reactions.add");
    expect(reactionCalls).toHaveLength(1);
    expect(reactionCalls[0]?.params).toMatchObject({
      channel: "C123",
      timestamp: "1700000000.321",
      name: "wave",
    });
  });

  it("treats already_reacted as a safe reaction success", async () => {
    queueSlackApiError("reactions.add", {
      error: "already_reacted",
    });
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      createContext("yep"),
      createToolState(),
    );

    const result = await executeTool(tool, {
      emoji: ":wave:",
    });

    expect(result).toMatchObject({
      channel_id: "C123",
      message_ts: "1700000000.321",
      emoji: "wave",
    });
    expect(getCapturedSlackApiCalls("reactions.add")).toHaveLength(1);
  });

  it("passes Slack skin-tone aliases through to reactions.add", async () => {
    queueSlackApiResponse("reactions.add", {
      body: reactionsAddOk(),
    });
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      createContext("yep"),
      createToolState(),
    );

    const result = await executeTool(tool, {
      emoji: ":thumbsup::skin-tone-6:",
    });

    expect(result).toMatchObject({
      emoji: "thumbsup::skin-tone-6",
    });
    const reactionCalls = getCapturedSlackApiCalls("reactions.add");
    expect(reactionCalls).toHaveLength(1);
    expect(reactionCalls[0]?.params).toMatchObject({
      name: "thumbsup::skin-tone-6",
    });
  });

  it("deduplicates repeated reactions to the same message in one turn", async () => {
    queueSlackApiResponse("reactions.add", {
      body: reactionsAddOk(),
    });
    const tool = createSlackMessageAddReactionTool(
      testApp(),
      createContext("ack"),
      createToolState(),
    );

    const first = await executeTool(tool, {
      emoji: "thumbsup",
    });
    const second = await executeTool(tool, {
      emoji: "thumbsup",
    });

    expect(first).toMatchObject({
      emoji: "thumbsup",
    });
    expect(second).toMatchObject({
      emoji: "thumbsup",
      deduplicated: true,
    });
    expect(getCapturedSlackApiCalls("reactions.add")).toHaveLength(1);
  });

  it("lists history when channel_id is a Slack mention", async () => {
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0PROJ",
        name: "proj-foo",
        isPrivate: false,
        isMember: true,
      }),
    });
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.710", text: "named-id", user: "U3" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list by mention in channel_id"),
    );
    const result = await executeTool(tool, {
      channel_id: "<#C0PROJ|proj-foo>",
      limit: 5,
    });
    expect(result).toMatchObject({
      channel_id: "C0PROJ",
      channel_name: "proj-foo",
      count: 1,
    });
    expect(getCapturedSlackApiCalls("conversations.list")).toHaveLength(0);
  });

  it("lists history when channel_id is a known destination name", async () => {
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:C0KNOWN:1700000000.100",
      channelName: "proj-foo",
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "C0KNOWN",
      },
      nowMs: Date.parse("2026-08-16T00:00:00.000Z"),
      source: "slack",
      visibility: "public",
    });
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0KNOWN",
        name: "proj-foo",
        isPrivate: false,
        isMember: true,
      }),
    });
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.720", text: "known-name", user: "U3" }],
      }),
    });

    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("list by known destination name"),
    );
    const result = await executeTool(tool, {
      channel_id: "#proj-foo",
      limit: 5,
    });
    expect(result).toMatchObject({
      channel_id: "C0KNOWN",
      channel_name: "proj-foo",
      count: 1,
    });
    expect(getCapturedSlackApiCalls("conversations.list")).toHaveLength(0);
  });

  it("rejects unknown plain channel names without scanning Slack", async () => {
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("reject unknown plain channel name"),
    );
    const call = executeTool(tool, {
      channel_id: "#never-seen-channel",
      limit: 5,
    });
    await expect(call).rejects.toThrow(/Unknown `channel_id`/i);
    // Public search is not available in every Turn, such as automation runs.
    await expect(call).rejects.not.toThrow(/search/i);
    expect(getCapturedSlackApiCalls("conversations.list")).toHaveLength(0);
    expect(getCapturedSlackApiCalls("conversations.history")).toHaveLength(0);
  });

  it("joins a public channel on demand", async () => {
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0JOIN",
        name: "announce",
        isPrivate: false,
        isMember: false,
      }),
    });
    queueSlackApiResponse("conversations.join", {
      body: conversationsJoinOk({ channelId: "C0JOIN", name: "announce" }),
    });
    const tool = createSlackChannelJoinTool(
      testApp(),
      createContext("join channel"),
    );
    const result = await executeTool(tool, { channel_id: "C0JOIN" });
    expect(result).toMatchObject({
      channel_id: "C0JOIN",
      channel_name: "announce",
      joined: true,
      already_member: false,
    });
    expect(getCapturedSlackApiCalls("conversations.join")).toHaveLength(1);
  });

  it("joins a public channel when channel_id is a Slack mention", async () => {
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0JOINNAME",
        name: "join-me",
        isPrivate: false,
        isMember: false,
      }),
    });
    queueSlackApiResponse("conversations.join", {
      body: conversationsJoinOk({ channelId: "C0JOINNAME", name: "join-me" }),
    });
    const tool = createSlackChannelJoinTool(
      testApp(),
      createContext("join by mention"),
    );
    const result = await executeTool(tool, {
      channel_id: "<#C0JOINNAME|join-me>",
    });
    expect(result).toMatchObject({
      channel_id: "C0JOINNAME",
      channel_name: "join-me",
      joined: true,
    });
    expect(getCapturedSlackApiCalls("conversations.list")).toHaveLength(0);
  });

  it("joins then retries channel history when not in channel", async () => {
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({
        channelId: "C0JOINME",
        name: "joinme",
        isPrivate: false,
        isMember: false,
      }),
    });
    queueSlackApiError("conversations.history", { error: "not_in_channel" });
    queueSlackApiResponse("conversations.join", {
      body: conversationsJoinOk({ channelId: "C0JOINME", name: "joinme" }),
    });
    queueSlackApiResponse("conversations.history", {
      body: conversationsHistoryPage({
        messages: [{ ts: "1700000000.900", text: "after-join", user: "U4" }],
      }),
    });
    const tool = createSlackChannelListMessagesTool(
      testApp(),
      createContext("history after join"),
    );
    const result = await executeTool(tool, {
      channel_id: "C0JOINME",
      limit: 5,
    });
    expect(result).toMatchObject({
      channel_id: "C0JOINME",
      joined_channel: true,
      count: 1,
    });
    expect(getCapturedSlackApiCalls("conversations.join")).toHaveLength(1);
    expect(getCapturedSlackApiCalls("conversations.history")).toHaveLength(2);
  });
});
