import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getConversationStore, getDb } from "@/chat/db";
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
  appendMcpToolStep,
  seedMcpConversation,
} from "../../../../fixtures/mcp-tools";

mockMcpDashboardConfig();

const CONVERSATION_ID = "slack:C123:1700000000.000300";

describe("getConversation MCP tool", () => {
  it("returns the metadata, the summary, and only the last assistant reply", async () => {
    await seedMcpConversation({
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(CONVERSATION_ID, [
      { role: "user", text: "What broke?" },
      { role: "assistant", text: "The relay deploy broke ingestion." },
      { role: "user", text: "Roll it back." },
      { role: "assistant", text: "The rollback is done." },
    ]);
    await storeConversationMetadataFixture(getDb(), {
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
    await seedMcpConversation({
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const call = await connectMcpTools();
    const idle = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });
    await getDb()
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
    await seedMcpConversation({
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const childConversationId = "agent:mcp-asking-child";
    await getConversationStore().createChild({
      childConversationId,
      kind: "task",
      parentConversationId: CONVERSATION_ID,
    });
    await setConversationStatus(getDb(), [CONVERSATION_ID], {
      status: "done",
    });
    await setConversationStatus(getDb(), [childConversationId], {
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

  it("returns the messages after a cursor and a cursor to continue from", async () => {
    await seedMcpConversation({
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(CONVERSATION_ID, [
      { role: "user", text: "What broke?" },
      { role: "assistant", text: "The relay deploy broke ingestion." },
    ]);
    const call = await connectMcpTools();
    const { cursor } = (
      await call("getConversation", { conversationId: CONVERSATION_ID })
    ).structuredContent as { cursor: string };
    await appendMcpMessages(CONVERSATION_ID, [
      { messageId: "message-2", role: "user", text: "Roll it back." },
    ]);
    await appendMcpToolStep(CONVERSATION_ID, {
      reasoning: "Roll back the relay deploy.",
      toolCallId: "call-rollback",
      toolName: "rollback",
    });
    await appendMcpMessages(CONVERSATION_ID, [
      {
        messageId: "message-3",
        role: "assistant",
        text: "The rollback is done.",
      },
    ]);

    const newer = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      after: cursor,
      includeActivity: true,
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

    expect(newer.structuredContent).toMatchObject({
      messages: [
        { role: "user", text: "Roll it back." },
        { role: "assistant", text: "The rollback is done." },
      ],
      activity: [
        {
          parts: [
            { type: "reasoning", text: "Roll back the relay deploy." },
            { name: "rollback", status: "running" },
          ],
        },
        { parts: [{ name: "rollback", status: "completed" }] },
      ],
    });
    expect(newer.structuredContent).not.toHaveProperty("lastReply");
    expect(caughtUp.structuredContent).toMatchObject({
      cursor: next,
      messages: [],
    });
    expect(caughtUp.structuredContent).not.toHaveProperty("activity");
    expect(invalid).toMatchObject({ isError: true });
  });

  it("reports another person's Conversation as not found", async () => {
    await seedMcpConversation({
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
