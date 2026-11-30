import { getAppContext } from "@/app/context";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { conversationTodosReportSchema } from "@/api/schema";
import { closeDb, getConversationStore } from "@/chat/db";
import { changeTodos } from "@/chat/todos/store";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorConversationParticipants } from "@/db/schema";

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(getAppContext(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: getAppContext() }));
  return { app, viewer };
}

async function readTodos(app: Hono<JuniorApiEnv>, conversationId: string) {
  const response = await app.request(
    `http://localhost/api/conversations/${conversationId}/todos`,
  );
  expect(response.status).toBe(200);
  return conversationTodosReportSchema.parse(await response.json()).todos;
}

describe("conversation To-dos API", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("shows To-do content only to viewers who can see the Conversation", async () => {
    const conversationId = "local:test:todos";
    await getConversationStore().recordActivity({
      conversationId,
      destination: { platform: "local", conversationId },
      nowMs: 1_000,
      source: "internal",
      visibility: "private",
    });
    const owner = await authenticatedApi("owner@example.com");
    const outsider = await authenticatedApi("outsider@example.com");
    await getAppContext()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date(1_000),
        rootConversationId: conversationId,
        userId: owner.viewer.id,
      });
    const self = { conversationId };
    const {
      todos: [draft, approve],
    } = await changeTodos(getAppContext(), getAppContext().sql, {
      conversationId,
      nowMs: 1_000,
      change: {
        add: [
          {
            title: "Draft the brief",
            notes: "Use the release notes.",
            status: "open",
            assignee: self,
          },
          {
            title: "Approve the brief",
            status: "open",
            assignee: { userId: owner.viewer.id },
          },
        ],
        update: [],
        remove: [],
      },
    });

    // Titles and notes are conversation content.
    expect(await readTodos(outsider.app, conversationId)).toEqual([
      {
        id: draft!.id,
        status: "open",
        assignee: { kind: "self" },
        redacted: true,
        updatedAt: new Date(1_000).toISOString(),
      },
      {
        id: approve!.id,
        status: "open",
        assignee: { kind: "user" },
        redacted: true,
        updatedAt: new Date(1_000).toISOString(),
      },
    ]);
    expect(await readTodos(owner.app, conversationId)).toEqual([
      expect.objectContaining({
        title: "Draft the brief",
        notes: "Use the release notes.",
      }),
      expect.objectContaining({
        title: "Approve the brief",
        // The viewer's own To-do says so, so the dashboard can show "You".
        assignee: { kind: "user", name: "owner@example.com", viewer: true },
      }),
    ]);
  });
});
