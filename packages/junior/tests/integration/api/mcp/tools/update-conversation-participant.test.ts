import { describe, expect, it } from "vitest";
import { createConversationWorkQueueTestAdapter } from "../../../../fixtures/conversation-work";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  seedMcpConversation,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

const CONVERSATION_ID = "slack:C123:1700000000.000300";

describe("updateConversationParticipant MCP tool", () => {
  it("pins, sets auto-archive, and marks read in one call, then unpins", async () => {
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
    const { messages } = (
      await call("listConversationMessages", {
        conversationId: CONVERSATION_ID,
      })
    ).structuredContent as { messages: { seq: number }[] };

    const updated = await call("updateConversationParticipant", {
      autoArchive: false,
      conversationId: CONVERSATION_ID,
      markAllRead: true,
      pinned: true,
    });
    const listed = await call("searchConversations");
    const older = await call("updateConversationParticipant", {
      conversationId: CONVERSATION_ID,
      lastReadSeq: messages[0]!.seq,
      pinned: false,
    });

    expect(updated.structuredContent).toEqual({
      autoArchive: false,
      lastReadSeq: messages.at(-1)!.seq,
      pinnedAt: expect.any(String),
    });
    const { pinnedAt } = updated.structuredContent as { pinnedAt: string };
    expect(listed.structuredContent).toEqual({
      conversations: [
        expect.objectContaining({ conversationId: CONVERSATION_ID, pinnedAt }),
      ],
    });
    // The read position does not move back.
    expect(older.structuredContent).toEqual({
      lastReadSeq: messages.at(-1)!.seq,
      pinnedAt: null,
    });
  });

  it("refuses a call that changes nothing, pins and unsubscribes, or marks read two ways", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const call = await connectMcpTools();

    for (const args of [
      {},
      { pinned: true, subscribed: false },
      { lastReadSeq: 0, markAllRead: true },
    ]) {
      expect(
        await call("updateConversationParticipant", {
          conversationId: CONVERSATION_ID,
          ...args,
        }),
      ).toMatchObject({ isError: true });
    }
  });

  it("unsubscribes the viewer and cannot reach another person's Conversation", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000400",
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000500",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
      visibility: "private",
    });
    const call = await connectMcpTools();

    const own = await call("updateConversationParticipant", {
      conversationId: "slack:C123:1700000000.000400",
      subscribed: false,
    });
    const other = await call("updateConversationParticipant", {
      conversationId: "slack:C123:1700000000.000500",
      markAllRead: true,
    });

    expect(own.structuredContent).toEqual({
      archivedAt: expect.any(String),
      subscribed: false,
    });
    expect(await call("searchConversations")).toMatchObject({
      structuredContent: { conversations: [] },
    });
    expect(other).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Conversation not found." }],
    });
  });

  it("joins a public root, and only then can the caller send a Message", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000600",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Shared incident",
    });
    const queue = createConversationWorkQueueTestAdapter();
    const call = await connectMcpTools(MCP_TEST_VIEWER, "", {
      conversationWorkQueue: () => queue,
    });
    const send = () =>
      call("sendMessage", {
        conversationId: "slack:C123:1700000000.000600",
        message: "Can I help?",
      });

    expect(await send()).toMatchObject({ isError: true });
    const joined = await call("updateConversationParticipant", {
      conversationId: "slack:C123:1700000000.000600",
      subscribed: true,
    });

    expect(joined.structuredContent).toEqual({
      archivedAt: null,
      subscribed: true,
    });
    expect((await send()).structuredContent).toMatchObject({
      status: "accepted",
    });
  });
});
