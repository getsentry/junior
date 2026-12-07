import { describe, expect, it } from "vitest";
import { createConversationWorkQueueTestAdapter } from "../../../../fixtures/conversation-work";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpConversation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("joinConversation and leaveConversation MCP tools", () => {
  it("leave acts on the viewer and cannot reach another person's Conversation", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000400",
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000500",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const own = await call("leaveConversation", {
      conversationId: "slack:C123:1700000000.000400",
    });
    const other = await call("leaveConversation", {
      conversationId: "slack:C123:1700000000.000500",
    });

    expect(own.structuredContent).toEqual({ archivedAt: expect.any(String) });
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
    const joined = await call("joinConversation", {
      conversationId: "slack:C123:1700000000.000600",
    });

    expect(joined.structuredContent).toEqual({ archivedAt: null });
    expect((await send()).structuredContent).toMatchObject({
      status: "accepted",
    });
  });
});
