import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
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
import { signedInViewer } from "../../../../fixtures/user";

const testApp = useAppContext();

/**
 * Call the REST routes of the Thread views like MCP tools. The reasoning,
 * linked work, cards, and Event counts are only in the REST API.
 */
function connectThreadRoutes() {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(testApp(), MCP_TEST_VIEWER));
    await next();
  });
  api.route("/", createJuniorApi({ app: testApp(), waitUntil: () => {} }));
  return async (
    tool: "getThread" | "listThreadMessages",
    { threadId, ...args }: { threadId: string } & Record<string, unknown>,
  ) => {
    const query = new URLSearchParams(
      Object.entries(args).map(([key, value]) => [key, String(value)]),
    );
    const response = await api.request(
      `http://localhost/api/threads/${encodeURIComponent(threadId)}/${tool === "getThread" ? "state" : "messages"}?${query}`,
    );
    return {
      status: response.status,
      structuredContent: await response.json(),
    };
  };
}

const THREAD_ID = "slack:C123:1700000000.000300";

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
    const call = connectThreadRoutes();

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
    // MCP is for agents: it has no linked work or cards.
    const mcp = await (
      await connectMcpTools()
    )("getThread", { threadId: THREAD_ID });
    expect(mcp.structuredContent).not.toHaveProperty("linkedWork");
    expect(mcp.structuredContent).toMatchObject({
      lastReply: { text: "I opened the rollback." },
    });
    expect(
      (mcp.structuredContent as { lastReply: object }).lastReply,
    ).not.toHaveProperty("cards");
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
    const call = connectThreadRoutes();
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
    const childThreadId = "agent:mcp-asking-child";
    await testApp().stores.conversations.createChild({
      childConversationId: childThreadId,
      kind: "task",
      parentConversationId: THREAD_ID,
    });
    await setThreadStatus(testApp().sql.db(), [THREAD_ID], {
      status: "done",
    });
    await setThreadStatus(testApp().sql.db(), [childThreadId], {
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
    const call = connectThreadRoutes();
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
    expect(invalid.status).toBe(400);

    // MCP is for agents: its messages have no Event counts.
    const mcpHistory = await (
      await connectMcpTools()
    )("listThreadMessages", { threadId: THREAD_ID, limit: 5 });
    const mcpMessages = (mcpHistory.structuredContent as { messages: object[] })
      .messages;
    expect(mcpMessages).toHaveLength(5);
    expect(mcpMessages.filter((message) => "events" in message)).toEqual([]);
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
