import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { McpMessage } from "@/api/mcp/conversation";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { juniorConversations } from "@/db/schema";
import { storeConversationMetadataFixture } from "../../../../fixtures/conversation-metadata";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  seedMcpConversation,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

const CONVERSATION_ID = "slack:C123:1700000000.000300";

describe("getConversation MCP tool", () => {
  it("returns the metadata, the summary, and only the last assistant reply", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), CONVERSATION_ID, [
      { role: "user", text: "What broke?" },
      { role: "assistant", text: "The relay deploy broke ingestion." },
      { role: "user", text: "Roll it back." },
      { role: "assistant", text: "The rollback is done." },
    ]);
    await storeConversationMetadataFixture(testApp().sql.db(), {
      conversationId: CONVERSATION_ID,
      summary: "Relay was rolled back.",
    });
    const call = await connectMcpTools();

    const result = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });

    expect(result.structuredContent).toEqual({
      conversation: expect.objectContaining({
        conversationId: CONVERSATION_ID,
        summary: "Relay was rolled back.",
        title: "Viewer incident",
      }),
      lastReply: expect.objectContaining({
        messageId: "message-3",
        role: "assistant",
        text: "The rollback is done.",
      }),
      pendingMessages: [],
      cursor: expect.any(String),
    });
  });

  it("reports a running Turn apart from the status", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const call = await connectMcpTools();
    const idle = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ executionStatus: "running" })
      .where(eq(juniorConversations.conversationId, CONVERSATION_ID));
    const running = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });

    expect(idle.structuredContent).toMatchObject({
      conversation: { turnActive: false },
    });
    expect(running.structuredContent).toMatchObject({
      conversation: { turnActive: true },
    });
  });

  it("returns the tree roll-up apart from the status", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const childConversationId = "agent:mcp-asking-child";
    await testApp().stores.conversations.createChild({
      childConversationId,
      kind: "task",
      parentConversationId: CONVERSATION_ID,
    });
    await setConversationStatus(testApp().sql.db(), [CONVERSATION_ID], {
      status: "done",
    });
    await setConversationStatus(testApp().sql.db(), [childConversationId], {
      status: "needs_input",
    });
    const call = await connectMcpTools();

    const result = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });
    const list = await call("searchConversations");

    expect(result.structuredContent).toMatchObject({
      conversation: { status: "done", treeState: "needs_input" },
    });
    expect(list.structuredContent).toMatchObject({
      conversations: [
        { conversationId: CONVERSATION_ID, treeState: "needs_input" },
      ],
    });
  });

  it("returns Event summaries in live updates and in history", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), CONVERSATION_ID, [
      { role: "user", text: "What broke?" },
      { role: "assistant", text: "The relay deploy broke ingestion." },
    ]);
    const call = await connectMcpTools();
    const { cursor } = (
      await call("getConversation", { conversationId: CONVERSATION_ID })
    ).structuredContent as { cursor: string };
    await appendMcpMessages(testApp(), CONVERSATION_ID, [
      {
        role: "user",
        text: "Check output: the relay is down.",
        meta: {
          eventType: "alert.triggered",
          trustedSummary: "Relay alert triggered",
        },
      },
      {
        role: "user",
        text: "Two checks completed.",
        meta: {
          eventType: "checks.failed",
          trustedSummary: "Checks failed",
          events: [
            { eventType: "checks.failed", trustedSummary: "Checks failed" },
            { eventType: "checks.passed" },
          ],
        },
      },
      {
        role: "user",
        text: "I found the bad deploy.",
        meta: { eventType: "agent.message" },
      },
      {
        role: "user",
        text: "Roll it back.",
        meta: {
          eventType: "inbox_item.submitted",
          reviewItemChanges: [{ kind: "submitted", reviewItemId: "rollback" }],
        },
      },
      { role: "assistant", text: "The rollback is done." },
    ]);

    const newer = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      after: cursor,
    });
    const next = (newer.structuredContent as { cursor: string }).cursor;
    const caughtUp = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      after: next,
    });
    const invalid = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      after: "not-a-cursor",
    });

    const history = await call("listConversationMessages", {
      conversationId: CONVERSATION_ID,
      limit: 5,
    });
    const { messages } = newer.structuredContent as { messages: McpMessage[] };
    expect(
      messages.map(({ text, eventSummaries }) => [text, eventSummaries]),
    ).toEqual([
      ["Check output: the relay is down.", ["Relay alert triggered"]],
      ["Two checks completed.", ["Checks failed", "checks.passed"]],
      ["I found the bad deploy.", undefined],
      ["Roll it back.", undefined],
      ["The rollback is done.", undefined],
    ]);
    expect(history.structuredContent).toMatchObject({ messages });
    expect(newer.structuredContent).not.toHaveProperty("lastReply");
    expect(caughtUp.structuredContent).toMatchObject({
      cursor: next,
      messages: [],
    });
    expect(invalid).toMatchObject({ isError: true });
  });

  it("reports another person's Conversation as not found", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const result = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Conversation not found." }],
    });
  });
});
