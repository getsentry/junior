import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { McpMessage } from "@/api/mcp/conversation";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { setConversationStatus } from "@/conversations/sql/stored-status";
import { juniorConversations } from "@/db/schema";
import { storeConversationMetadataFixture } from "../../../../fixtures/conversation-metadata";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  appendMcpReasoning,
  seedMcpConversation,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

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

  it("returns the linked work that has a link and the cards that name it", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const annotations = createPluginAnnotations({
      conversationId: CONVERSATION_ID,
      db: testApp().sql.db(),
      plugin: "github",
    });
    await annotations.upsert({
      kind: "object",
      objectType: "code_change",
      key: "getsentry/junior#35",
      title: "Roll back the relay deploy",
      url: "https://github.com/getsentry/junior/pull/35",
    });
    await annotations.upsert({
      kind: "resource_link",
      key: "getsentry/junior#36",
      url: "https://github.com/getsentry/junior/issues/36",
    });
    await appendMcpMessages(testApp(), CONVERSATION_ID, [
      {
        role: "assistant",
        text: "I opened the rollback.",
        meta: {
          objectCards: [
            { kind: "object", plugin: "github", key: "getsentry/junior#35" },
          ],
        },
      },
    ]);
    const call = await connectMcpTools();

    const result = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });

    expect(result.structuredContent).toMatchObject({
      lastReply: {
        text: "I opened the rollback.",
        cards: [{ plugin: "github", key: "getsentry/junior#35" }],
      },
      linkedWork: expect.arrayContaining([
        {
          plugin: "github",
          key: "getsentry/junior#35",
          objectType: "code_change",
          label: expect.any(String),
          title: "Roll back the relay deploy",
          url: "https://github.com/getsentry/junior/pull/35",
        },
        {
          // No plugin reads the link, so it has no type or title.
          plugin: "github",
          key: "getsentry/junior#36",
          objectType: "item",
          label: "github.com",
          url: "https://github.com/getsentry/junior/issues/36",
        },
      ]),
    });
  });

  it("reports a running Turn apart from the status, with its latest reasoning", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpReasoning(testApp(), CONVERSATION_ID, "Read the old step.");
    await appendMcpMessages(testApp(), CONVERSATION_ID, [
      { role: "user", text: "Roll it back." },
    ]);
    await appendMcpReasoning(testApp(), CONVERSATION_ID, "Find the deploy.");
    await appendMcpReasoning(testApp(), CONVERSATION_ID, "Revert it.");
    const call = await connectMcpTools();
    const idle = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      includeReasoning: true,
    });
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ executionStatus: "running" })
      .where(eq(juniorConversations.conversationId, CONVERSATION_ID));
    const running = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      includeReasoning: true,
    });
    const withoutReasoning = await call("getConversation", {
      conversationId: CONVERSATION_ID,
    });
    await appendMcpMessages(testApp(), CONVERSATION_ID, [
      { messageId: "message-progress", role: "assistant", text: "Reverting." },
    ]);
    const afterMessage = await call("getConversation", {
      conversationId: CONVERSATION_ID,
      includeReasoning: true,
    });

    expect(idle.structuredContent).toMatchObject({
      conversation: { turnActive: false },
    });
    expect(idle.structuredContent).not.toHaveProperty("reasoning");
    expect(running.structuredContent).toMatchObject({
      conversation: { turnActive: true },
      reasoning: "Revert it.",
    });
    expect(withoutReasoning.structuredContent).not.toHaveProperty("reasoning");
    expect(afterMessage.structuredContent).not.toHaveProperty("reasoning");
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

  it("marks Event messages in live updates and in history", async () => {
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
    expect(messages.map(({ text, events }) => [text, events])).toEqual([
      ["Check output: the relay is down.", 1],
      ["Two checks completed.", 2],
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
