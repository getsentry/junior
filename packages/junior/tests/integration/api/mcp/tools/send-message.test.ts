import { describe, expect, it } from "vitest";
import { createThreadWorkQueueTestAdapter } from "../../../../fixtures/thread-work";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  seedMcpThread,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("sendMessage MCP tool", () => {
  it("queues a follow-up that joins the running Turn", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    const call = await connectMcpTools(MCP_TEST_VIEWER, "", {
      conversationWorkQueue: () => queue,
    });
    const { threadId } = (
      await call("createThread", { message: "Is ingestion healthy?" })
    ).structuredContent as { threadId: string };

    const sent = await call("sendMessage", {
      threadId,
      message: "Did the relay deploy finish?",
      delivery: "interrupt",
    });
    const { cursor, messageId } = sent.structuredContent as {
      cursor: string;
      messageId: string;
    };
    // No Turn ran, so both messages still wait in the mailbox.
    const read = await call("getThread", {
      threadId,
      after: cursor,
    });
    const cancelled = await call("cancelQueuedMessages", { threadId });

    const pendingMessages = [
      expect.objectContaining({
        delivery: "defer",
        text: "Is ingestion healthy?",
      }),
      {
        author: MCP_TEST_VIEWER,
        createdAt: expect.any(String),
        delivery: "interrupt",
        messageId,
        text: "Did the relay deploy finish?",
      },
    ];
    expect(sent.structuredContent).toEqual({
      threadId,
      cursor: expect.any(String),
      messageId: expect.any(String),
      pendingMessages,
      status: "accepted",
      url: expect.stringContaining("/conversations/"),
    });
    expect(read.structuredContent).toMatchObject({
      thread: { status: "working", turnActive: true },
      messages: [],
      pendingMessages,
    });
    expect(cancelled.structuredContent).toMatchObject({ cancelledCount: 2 });
  });

  it("returns a cursor before the reply on a retry after the Turn", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    const call = await connectMcpTools(MCP_TEST_VIEWER, "", {
      conversationWorkQueue: () => queue,
    });
    const { threadId } = (
      await call("createThread", { message: "Is ingestion healthy?" })
    ).structuredContent as { threadId: string };
    const send = {
      threadId,
      idempotencyKey: "retry-key",
      message: "Did the relay deploy finish?",
    };
    const { messageId } = (await call("sendMessage", send))
      .structuredContent as { messageId: string };
    // A Turn reads the message and replies before the client retries.
    await appendMcpMessages(testApp(), threadId, [
      { messageId, role: "user", text: send.message },
      { role: "assistant", text: "Yes, it finished." },
    ]);

    const retried = await call("sendMessage", send);
    const read = await call("getThread", {
      threadId,
      after: (retried.structuredContent as { cursor: string }).cursor,
    });

    expect(retried.structuredContent).toMatchObject({
      messageId,
      status: "duplicate",
    });
    expect(read.structuredContent).toMatchObject({
      messages: [
        { messageId, role: "user", text: send.message },
        { role: "assistant", text: "Yes, it finished." },
      ],
    });
  });

  it("reports another person's Conversation as not found", async () => {
    await seedMcpThread(testApp(), {
      conversationId: "slack:C123:1700000000.000400",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const result = await call("sendMessage", {
      threadId: "slack:C123:1700000000.000400",
      message: "Hello",
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Thread not found." }],
    });
  });
});
