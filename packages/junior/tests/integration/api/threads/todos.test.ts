import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/operations/route-env";
import { threadTodosReportSchema } from "@/api/schema";
import { changeTodos } from "@/chat/todos/store";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { juniorThreadParticipants } from "@/db/schema";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return { app, viewer };
}

async function readTodos(app: Hono<JuniorApiEnv>, threadId: string) {
  const response = await app.request(
    `http://localhost/api/threads/${threadId}/todos`,
  );
  expect(response.status).toBe(200);
  return threadTodosReportSchema.parse(await response.json()).todos;
}

describe("conversation To-dos API", () => {
  it("shows To-do content only to viewers who can see the Conversation", async () => {
    const threadId = "local:test:todos";
    await testApp().stores.threads.recordActivity({
      threadId,
      destination: { platform: "local", threadId },
      nowMs: 1_000,
      source: "internal",
      visibility: "private",
    });
    const owner = await authenticatedApi("owner@example.com");
    const outsider = await authenticatedApi("outsider@example.com");
    await testApp()
      .sql.db()
      .insert(juniorThreadParticipants)
      .values({
        lastMessageAt: new Date(1_000),
        rootThreadId: threadId,
        userId: owner.viewer.id,
      });
    const self = { threadId };
    const {
      todos: [draft, approve],
    } = await changeTodos(testApp(), testApp().sql, {
      threadId,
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

    expect(await readTodos(outsider.app, threadId)).toEqual([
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
    expect(await readTodos(owner.app, threadId)).toEqual([
      expect.objectContaining({
        title: "Draft the brief",
        notes: "Use the release notes.",
      }),
      expect.objectContaining({
        title: "Approve the brief",
        assignee: { kind: "user", name: "owner@example.com", viewer: true },
      }),
    ]);
  });
});
