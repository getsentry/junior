import { describe, expect, it } from "vitest";
import { createThreadWorkQueueTestAdapter } from "../../../../fixtures/thread-work";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";

describe("createThread MCP tool", () => {
  it("starts a Conversation, queues its Turn, and dedupes a retry", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    const call = await connectMcpTools(MCP_TEST_VIEWER, "", {
      conversationWorkQueue: () => queue,
    });

    const created = await call("createThread", {
      idempotencyKey: "first-question",
      message: "Is ingestion healthy?",
      title: "Ingestion health",
    });
    const retried = await call("createThread", {
      idempotencyKey: "first-question",
      message: "Is ingestion healthy?",
    });
    const { threadId } = created.structuredContent as {
      threadId: string;
    };
    const listed = await call("searchThreads");

    expect(created.structuredContent).toEqual({
      threadId,
      cursor: expect.any(String),
      messageId: expect.any(String),
      pendingMessages: [
        expect.objectContaining({ text: "Is ingestion healthy?" }),
      ],
      status: "accepted",
      url: expect.stringContaining("/conversations/"),
    });
    expect(retried.structuredContent).toEqual({
      ...(created.structuredContent as object),
      status: "duplicate",
    });
    expect(queue.takeMessageFor(threadId)).toBeDefined();
    expect(listed.structuredContent).toEqual({
      // The passed title names the Conversation instead of the message.
      threads: [
        expect.objectContaining({ threadId, title: "Ingestion health" }),
      ],
    });
  });

  it("is not available without the conversations:write scope", async () => {
    const call = await connectMcpTools(MCP_TEST_VIEWER, "conversations:read");

    const result = await call("createThread", { message: "Hello" });

    expect(result).toMatchObject({ isError: true });
  });
});
