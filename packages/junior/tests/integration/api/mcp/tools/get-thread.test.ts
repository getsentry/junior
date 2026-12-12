import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { McpMessage } from "@/api/mcp/thread";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { juniorThreads } from "@/db/schema";
import { storeThreadMetadataFixture } from "../../../../fixtures/thread-metadata";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  appendMcpReasoning,
  seedMcpThread,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1700000000.000300";

const PATCH_FILE = {
  id: "attachment-patch",
  filename: "fix.patch",
  contentType: "text/x-diff",
  bytes: 42,
};

describe("getThread MCP tool", () => {
  it("returns the metadata, the summary, and only the last assistant reply", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "user", text: "What broke?" },
      { role: "assistant", text: "The relay deploy broke ingestion." },
      { role: "user", text: "Roll it back." },
      { role: "assistant", text: "The rollback is done." },
    ]);
    await storeThreadMetadataFixture(testApp().sql.db(), {
      conversationId: THREAD_ID,
      summary: "Relay was rolled back.",
    });
    const call = await connectMcpTools();

    const result = await call("getThread", {
      threadId: THREAD_ID,
    });

    expect(result.structuredContent).toEqual({
      thread: expect.objectContaining({
        threadId: THREAD_ID,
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
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const annotations = createPluginAnnotations({
      conversationId: THREAD_ID,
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
    await appendMcpMessages(testApp(), THREAD_ID, [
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

    const result = await call("getThread", {
      threadId: THREAD_ID,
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
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpReasoning(testApp(), THREAD_ID, "Read the old step.");
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "user", text: "Roll it back." },
    ]);
    await appendMcpReasoning(testApp(), THREAD_ID, "Find the deploy.");
    await appendMcpReasoning(testApp(), THREAD_ID, "Revert it.");
    const call = await connectMcpTools();
    const idle = await call("getThread", {
      threadId: THREAD_ID,
      includeReasoning: true,
    });
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ executionStatus: "running" })
      .where(eq(juniorThreads.conversationId, THREAD_ID));
    const running = await call("getThread", {
      threadId: THREAD_ID,
      includeReasoning: true,
    });
    const withoutReasoning = await call("getThread", {
      threadId: THREAD_ID,
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { messageId: "message-progress", role: "assistant", text: "Reverting." },
    ]);
    const afterMessage = await call("getThread", {
      threadId: THREAD_ID,
      includeReasoning: true,
    });

    expect(idle.structuredContent).toMatchObject({
      thread: { turnActive: false },
    });
    expect(idle.structuredContent).not.toHaveProperty("reasoning");
    expect(running.structuredContent).toMatchObject({
      thread: { turnActive: true },
      reasoning: "Revert it.",
    });
    expect(withoutReasoning.structuredContent).not.toHaveProperty("reasoning");
    expect(afterMessage.structuredContent).not.toHaveProperty("reasoning");
  });

  it("returns the tree roll-up apart from the status", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const childConversationId = "agent:mcp-asking-child";
    await testApp().stores.conversations.createChild({
      childConversationId,
      kind: "task",
      parentConversationId: THREAD_ID,
    });
    await setThreadStatus(testApp().sql.db(), [THREAD_ID], {
      status: "done",
    });
    await setThreadStatus(testApp().sql.db(), [childConversationId], {
      status: "needs_input",
    });
    const call = await connectMcpTools();

    const result = await call("getThread", {
      threadId: THREAD_ID,
    });
    const list = await call("searchThreads");

    expect(result.structuredContent).toMatchObject({
      thread: { status: "done", treeState: "needs_input" },
    });
    expect(list.structuredContent).toMatchObject({
      threads: [{ threadId: THREAD_ID, treeState: "needs_input" }],
    });
  });

  it("marks Event messages in live updates and in history", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "user", text: "What broke?" },
      { role: "assistant", text: "The relay deploy broke ingestion." },
    ]);
    const call = await connectMcpTools();
    const { cursor } = (await call("getThread", { threadId: THREAD_ID }))
      .structuredContent as { cursor: string };
    await appendMcpMessages(testApp(), THREAD_ID, [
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

    const newer = await call("getThread", {
      threadId: THREAD_ID,
      after: cursor,
    });
    const next = (newer.structuredContent as { cursor: string }).cursor;
    const caughtUp = await call("getThread", {
      threadId: THREAD_ID,
      after: next,
    });
    const invalid = await call("getThread", {
      threadId: THREAD_ID,
      after: "not-a-cursor",
    });

    const history = await call("listThreadMessages", {
      threadId: THREAD_ID,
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

  it("returns the files that a reply delivered, with their ids", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "user", text: "Send me the patch." },
    ]);
    const call = await connectMcpTools();
    const { cursor } = (await call("getThread", { threadId: THREAD_ID }))
      .structuredContent as { cursor: string };
    await testApp().stores.events.append(THREAD_ID, [
      {
        createdAtMs: Date.now(),
        data: {
          attachments: [PATCH_FILE],
          toolCallId: "tool-send-files",
          type: "attachments_delivered",
        },
      },
      {
        createdAtMs: Date.now() + 1,
        data: {
          messageId: "reply-1",
          role: "assistant",
          text: "Here is the patch.",
          type: "message",
        },
      },
    ]);

    const current = await call("getThread", { threadId: THREAD_ID });
    const newer = await call("getThread", {
      threadId: THREAD_ID,
      after: cursor,
    });

    const reply = {
      messageId: "reply-1",
      role: "assistant",
      text: "Here is the patch.",
      attachments: [PATCH_FILE],
    };
    expect(current.structuredContent).toMatchObject({ lastReply: reply });
    expect(
      (newer.structuredContent as { messages: McpMessage[] }).messages,
    ).toEqual([expect.objectContaining(reply)]);
  });

  it("returns files that a running Turn delivered before its reply once", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "user", text: "Send me the patch." },
    ]);
    const call = await connectMcpTools();
    const { cursor } = (await call("getThread", { threadId: THREAD_ID }))
      .structuredContent as { cursor: string };
    await testApp().stores.events.append(THREAD_ID, [
      {
        createdAtMs: Date.now(),
        data: { attachments: [PATCH_FILE], type: "attachments_delivered" },
      },
    ]);

    const files = await call("getThread", {
      threadId: THREAD_ID,
      after: cursor,
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { messageId: "reply-1", role: "assistant", text: "Here is the patch." },
    ]);
    const reply = await call("getThread", {
      threadId: THREAD_ID,
      after: (files.structuredContent as { cursor: string }).cursor,
    });

    expect(files.structuredContent).toMatchObject({
      messages: [{ role: "assistant", text: "", attachments: [PATCH_FILE] }],
    });
    const [message, ...rest] = (
      reply.structuredContent as { messages: McpMessage[] }
    ).messages;
    expect(rest).toEqual([]);
    expect(message).toMatchObject({ text: "Here is the patch." });
    expect(message).not.toHaveProperty("attachments");
  });

  it("reports another person's Conversation as not found", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const result = await call("getThread", {
      threadId: THREAD_ID,
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Thread not found." }],
    });
  });
});
