import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorIdentities } from "@/db/schema";
import {
  callMcpTool,
  connectMcpClient,
  connectMcpTools,
  createMcpTestApp,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  seedMcpThread,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";
import { signedInViewer } from "../../../../fixtures/user";

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1700000000.000300";
const OTHER_THREAD_ID = "slack:C123:1700000000.000400";

describe("listThreadMessages MCP tool", () => {
  it("pages back from the newest message with a cursor", async () => {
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
    const call = await connectMcpTools();

    const newest = await call("listThreadMessages", {
      threadId: THREAD_ID,
      limit: 3,
    });
    const older = await call("listThreadMessages", {
      before: (newest.structuredContent as { nextCursor: string }).nextCursor,
      threadId: THREAD_ID,
    });

    expect(newest.structuredContent).toEqual({
      messages: [
        expect.objectContaining({ text: "The relay deploy broke ingestion." }),
        expect.objectContaining({ text: "Roll it back." }),
        expect.objectContaining({ text: "The rollback is done." }),
      ],
      nextCursor: expect.any(String),
    });
    expect(older.structuredContent).toEqual({
      messages: [
        expect.objectContaining({ role: "user", text: "What broke?" }),
      ],
    });
  });

  it("shows the agent's reactions on the message, also on a page before the reaction", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await testApp().stores.events.append(THREAD_ID, [
      {
        createdAtMs: Date.now(),
        data: {
          messageId: "person-1",
          role: "user",
          text: "Roll it back.",
          type: "message",
        },
      },
    ]);
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "assistant", text: "The rollback is done." },
    ]);
    await testApp().stores.events.append(
      THREAD_ID,
      ["tada", "eyes"].map((emoji) => ({
        createdAtMs: Date.now(),
        data: { emoji, messageId: "person-1", type: "reaction_added" as const },
      })),
    );
    const call = await connectMcpTools();

    const newest = await call("listThreadMessages", {
      threadId: THREAD_ID,
      limit: 1,
    });
    const older = await call("listThreadMessages", {
      before: (newest.structuredContent as { nextCursor: string }).nextCursor,
      threadId: THREAD_ID,
    });

    expect(newest.structuredContent).toEqual({
      messages: [expect.not.objectContaining({ reactions: expect.anything() })],
      nextCursor: expect.any(String),
    });
    expect(older.structuredContent).toEqual({
      messages: [
        expect.objectContaining({
          messageId: "person-1",
          reactions: ["tada", "eyes"],
        }),
      ],
    });
  });

  it("names each author, and leaves their photo to the REST API", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const viewer = await resolveViewerUser(testApp(), MCP_TEST_VIEWER);
    await testApp()
      .sql.db()
      .insert(juniorIdentities)
      .values({
        avatarUrl: "https://avatars.slack-edge.com/viewer.png",
        createdAt: new Date(1_000),
        displayName: "Viewer Person",
        id: "slack-viewer",
        kind: "user",
        provider: "slack",
        providerSubjectId: "UVIEWER",
        providerTenantId: "T123",
        updatedAt: new Date(1_000),
        userId: viewer!.id,
      });
    await testApp().stores.events.append(THREAD_ID, [
      {
        createdAtMs: Date.now(),
        data: {
          authorIdentityId: "slack-viewer",
          messageId: "viewer-1",
          role: "user",
          text: "What broke?",
          type: "message",
        },
      },
    ]);
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const token = await connectMcpClient(app, MCP_TEST_VIEWER);

    const result = await callMcpTool(app, token, "listThreadMessages", {
      threadId: THREAD_ID,
    });
    const [message] = (
      result.structuredContent as { messages: Record<string, unknown>[] }
    ).messages;

    expect(message).toMatchObject({ author: "Viewer Person" });
    expect(message).not.toHaveProperty("authorAvatarUrl");

    const api = new Hono<JuniorApiEnv>();
    api.use("*", async (context, next) => {
      context.set("viewer", await signedInViewer(testApp(), MCP_TEST_VIEWER));
      await next();
    });
    api.route("/", createJuniorApi({ app: testApp(), waitUntil: () => {} }));
    const page = (await (
      await api.request(
        `http://localhost/api/threads/${encodeURIComponent(THREAD_ID)}/messages`,
      )
    ).json()) as { messages: { authorAvatarUrl?: string }[] };
    expect(page.messages[0]?.authorAvatarUrl).toMatch(
      /^\/api\/people\/avatars\/slack-viewer\?v=[0-9a-f]{16}$/,
    );
  });

  it("lists delivered files and keeps each attachment id", async () => {
    const log = {
      id: "attachment-log",
      filename: "error.log",
      contentType: "text/plain",
      bytes: 10,
    };
    const patch = {
      id: "attachment-patch",
      filename: "fix.patch",
      contentType: "text/x-diff",
      bytes: 42,
    };
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      {
        role: "user",
        text: "Fix this error.",
        meta: { attachments: [log] },
      },
    ]);
    await testApp().stores.events.append(THREAD_ID, [
      {
        createdAtMs: Date.now() + 1,
        data: {
          attachments: [patch],
          toolCallId: "tool-send-files",
          type: "attachments_delivered",
        },
      },
      {
        createdAtMs: Date.now() + 2,
        data: {
          messageId: "reply-1",
          role: "assistant",
          text: "Here is the patch.",
          type: "message",
        },
      },
    ]);
    const call = await connectMcpTools();

    const newest = await call("listThreadMessages", {
      threadId: THREAD_ID,
      limit: 1,
    });
    const older = await call("listThreadMessages", {
      before: (newest.structuredContent as { nextCursor: string }).nextCursor,
      threadId: THREAD_ID,
    });

    expect(newest.structuredContent).toEqual({
      messages: [
        expect.objectContaining({
          text: "Here is the patch.",
          attachments: [patch],
        }),
      ],
      nextCursor: expect.any(String),
    });
    expect(older.structuredContent).toEqual({
      messages: [
        expect.objectContaining({
          text: "Fix this error.",
          attachments: [log],
        }),
      ],
    });
  });

  it("rejects a cursor from another Conversation and hides other Conversations", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await seedMcpThread(testApp(), {
      conversationId: OTHER_THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { role: "user", text: "First." },
      { role: "assistant", text: "Second." },
    ]);
    await seedMcpThread(testApp(), {
      conversationId: "slack:C123:1700000000.000500",
      email: MCP_TEST_VIEWER,
      title: "Second viewer incident",
    });
    await appendMcpMessages(testApp(), "slack:C123:1700000000.000500", [
      { role: "user", text: "Third." },
      { role: "assistant", text: "Fourth." },
    ]);
    const call = await connectMcpTools();
    const page = await call("listThreadMessages", {
      threadId: "slack:C123:1700000000.000500",
      limit: 1,
    });

    const wrongCursor = await call("listThreadMessages", {
      before: (page.structuredContent as { nextCursor: string }).nextCursor,
      threadId: THREAD_ID,
    });
    const hidden = await call("listThreadMessages", {
      threadId: OTHER_THREAD_ID,
    });

    expect(wrongCursor).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "The cursor is not valid. Omit `before` to read the newest messages.",
        },
      ],
    });
    expect(hidden).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Thread not found." }],
    });
  });
});
