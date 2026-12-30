import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { McpMessage } from "@/threads/operations/mcp-thread";
import type { JuniorApiEnv } from "@/operations/route-env";
import { createPluginAnnotations } from "@/threads/annotations";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { juniorTurns } from "@/db/schema";
import { storeThreadMetadataFixture } from "../../../../fixtures/thread-metadata";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  appendMcpReasoning,
  deliverMcpFile,
  seedMcpThread,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";
import { recordTurnStart } from "../../../../fixtures/turn-start";
import { signedInViewer } from "../../../../fixtures/user";

const testApp = useAppContext();

function restApi() {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(testApp(), MCP_TEST_VIEWER));
    await next();
  });
  api.route("/", createJuniorApi({ app: testApp(), waitUntil: () => {} }));
  return api;
}

const THREAD_ID = "slack:C123:1700000000.000300";

describe("getThread MCP tool", () => {
  it("returns the metadata, the summary, and only the last assistant reply", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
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
      threadId: THREAD_ID,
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

  it("leaves cards and the linked work that has a link to the REST API", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const annotations = createPluginAnnotations({
      threadId: THREAD_ID,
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
    const rest = await (
      await restApi().request(
        `http://localhost/api/threads/${encodeURIComponent(THREAD_ID)}/state`,
      )
    ).json();

    expect(result.structuredContent).toMatchObject({
      lastReply: { text: "I opened the rollback." },
    });
    expect(
      (result.structuredContent as { lastReply: object }).lastReply,
    ).not.toHaveProperty("cards");
    expect(result.structuredContent).not.toHaveProperty("linkedWork");
    expect(rest).toMatchObject({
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
          plugin: "github",
          key: "getsentry/junior#36",
          objectType: "item",
          label: "github.com",
          url: "https://github.com/getsentry/junior/issues/36",
        },
      ]),
    });
  });

  it("reports a running Turn apart from the status, and leaves reasoning to the REST API", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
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
    const state = `http://localhost/api/threads/${encodeURIComponent(THREAD_ID)}/state?includeReasoning=true`;
    const readRest = async () =>
      (await (await restApi().request(state)).json()) as Record<
        string,
        unknown
      >;
    const idle = await readRest();
    await testApp().sql.db().insert(juniorTurns).values({
      id: randomUUID(),
      threadId: THREAD_ID,
      state: "queued",
      priority: 0,
    });
    const running = await readRest();
    const overMcp = await call("getThread", { threadId: THREAD_ID });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { messageId: "message-progress", role: "assistant", text: "Reverting." },
    ]);
    const afterMessage = await readRest();

    expect(idle).toMatchObject({ thread: { turnActive: false } });
    expect(idle).not.toHaveProperty("reasoning");
    expect(running).toMatchObject({
      thread: { turnActive: true },
      reasoning: "Revert it.",
    });
    expect(overMcp.structuredContent).toMatchObject({
      thread: { turnActive: true },
    });
    expect(overMcp.structuredContent).not.toHaveProperty("reasoning");
    expect(afterMessage).not.toHaveProperty("reasoning");
  });

  it("returns the tree roll-up apart from the status", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const childThreadId = "agent:mcp-asking-child";
    await testApp().stores.threads.createChild({
      childThreadId,
      kind: "task",
      parentThreadId: THREAD_ID,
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

  it("leaves Event counts to the REST API", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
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
    const rest = (await (
      await restApi().request(
        `http://localhost/api/threads/${encodeURIComponent(THREAD_ID)}/state?after=${encodeURIComponent(cursor)}`,
      )
    ).json()) as { messages: { text: string; events?: number }[] };
    const { messages } = newer.structuredContent as { messages: McpMessage[] };
    expect(messages.map(({ text }) => text)).toEqual([
      "Check output: the relay is down.",
      "Two checks completed.",
      "I found the bad deploy.",
      "Roll it back.",
      "The rollback is done.",
    ]);
    for (const message of messages)
      expect(message).not.toHaveProperty("events");
    expect(history.structuredContent).toMatchObject({ messages });
    expect(rest.messages.map(({ text, events }) => [text, events])).toEqual([
      ["Check output: the relay is down.", 1],
      ["Two checks completed.", 2],
      ["I found the bad deploy.", undefined],
      ["Roll it back.", undefined],
      ["The rollback is done.", undefined],
    ]);
    expect(newer.structuredContent).not.toHaveProperty("lastReply");
    expect(caughtUp.structuredContent).toMatchObject({
      cursor: next,
      messages: [],
    });
    expect(invalid).toMatchObject({ isError: true });
  });

  it.each<{ name: string; reply: string; steps: string[] }>([
    {
      name: "before its reply",
      reply: "Here is the patch.",
      steps: ["file", "reply"],
    },
    {
      name: "after its reply",
      reply: "Here is the patch.",
      steps: ["reply", "file"],
    },
    {
      name: "before a user message that joined the Turn",
      reply: "Here is the patch.",
      steps: ["file", "steer", "reply"],
    },
    { name: "without a reply", reply: "", steps: ["file"] },
  ])(
    "returns only the files of the last Turn when Junior sent them $name",
    async ({ reply, steps }) => {
      await seedMcpThread(testApp(), {
        threadId: THREAD_ID,
        email: MCP_TEST_VIEWER,
        title: "Viewer incident",
      });
      await recordTurnStart(testApp(), THREAD_ID, "turn-1");
      await deliverMcpFile(testApp(), THREAD_ID, "error.log");
      await appendMcpMessages(testApp(), THREAD_ID, [
        { messageId: "log", role: "assistant", text: "Here is the log." },
      ]);
      await recordTurnStart(testApp(), THREAD_ID, "turn-2");
      for (const step of steps) {
        if (step === "file") {
          await deliverMcpFile(testApp(), THREAD_ID, "fix.patch");
        } else {
          await appendMcpMessages(testApp(), THREAD_ID, [
            step === "reply"
              ? { messageId: "reply", role: "assistant", text: reply }
              : { messageId: "steer", role: "user", text: "Add a test too." },
          ]);
        }
      }
      const call = await connectMcpTools();

      const result = await call("getThread", { threadId: THREAD_ID });

      expect(result.structuredContent).toMatchObject({
        lastReply: {
          role: "assistant",
          text: reply,
          attachments: [
            { bytes: 42, contentType: "text/x-diff", filename: "fix.patch" },
          ],
        },
      });
    },
  );

  it("returns each file once to a client that follows a running Turn", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { messageId: "ask", role: "user", text: "Send me the patch." },
    ]);
    const call = await connectMcpTools();
    const follow = async (after?: string) =>
      (await call("getThread", { threadId: THREAD_ID, after }))
        .structuredContent as { cursor: string; messages: McpMessage[] };
    const { cursor } = await follow();

    await deliverMcpFile(testApp(), THREAD_ID, "fix.patch");
    const files = await follow(cursor);
    await appendMcpMessages(testApp(), THREAD_ID, [
      { messageId: "reply", role: "assistant", text: "Here is the patch." },
    ]);
    const reply = await follow(files.cursor);

    expect(files.messages).toEqual([
      expect.objectContaining({
        role: "assistant",
        text: "",
        attachments: [
          { bytes: 42, contentType: "text/x-diff", filename: "fix.patch" },
        ],
      }),
    ]);
    expect(reply.messages).toHaveLength(1);
    expect(reply.messages[0]).toMatchObject({ text: "Here is the patch." });
    expect(reply.messages[0]).not.toHaveProperty("attachments");
  });

  it("reports another person's Conversation as not found", async () => {
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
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
