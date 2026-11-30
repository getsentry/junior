import { getAppContext } from "@/app/context";
import { user } from "../../../fixtures/slack-viewer";
import type { User } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { conversationQuestionsReportSchema } from "@/api/schema";
import { getConversationStore } from "@/chat/db";
import { createAskUserQuestionTool } from "@/chat/inbox-items/tools/ask-user-question";
import { ask } from "../../../fixtures/questions";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { getConversation } from "@/chat/task-execution/store";
import { juniorConversationParticipants, juniorQuestions } from "@/db/schema";
import {
  closeConversationFixture,
  createConversationFixture,
  type ConversationFixture,
} from "../../../fixtures/conversation";
import { createConversationWorkQueueTestAdapter } from "../../../fixtures/conversation-work";
import { measureSql } from "../../../fixtures/sql-budget";

function api(fixture: ConversationFixture, viewer: User) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: getAppContext(),
      conversationWorkQueue: fixture.queue,
    }),
  );
  return {
    act: (id: string, body: unknown) =>
      app.request(`http://localhost/api/inbox-items/${id}/actions`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    get: (path: string) =>
      app.request(`http://localhost/api/inbox-items${path}`),
    questions: (conversationId: string, ids: readonly string[]) =>
      app.request(
        `http://localhost/api/conversations/${conversationId}/questions?ids=${ids.join(",")}`,
      ),
  };
}

async function pendingMessages(conversationId: string) {
  const conversation = await getConversation({
    state: getAppContext().state,
    conversationId,
  });
  return conversation?.execution.pendingMessages ?? [];
}

// Who sees and answers the items of one Conversation on the dashboard.
describe("inbox items of a Conversation", () => {
  afterEach(async () => {
    await closeConversationFixture();
  });

  it("shows a Conversation's items to the people in it", async () => {
    const fixture = await createConversationFixture();
    const ana = await user("ana@example.com");
    const cal = await user("cal@example.com");
    const ben = await user("ben@example.com");
    // A public dashboard Conversation that Ben started. Ana joined and then
    // unsubscribed, so she is an inactive Participant.
    await getConversationStore().recordActivity({
      actor: { email: "ben@example.com" },
      conversationId: "local:web:shared",
      destination: { platform: "local", conversationId: "local:web:shared" },
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      source: "web",
      visibility: "public",
    });
    await getAppContext()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date(1),
        rootConversationId: "local:web:shared",
        unsubscribedAt: new Date(2),
        userId: ana.id,
      });
    // An event Turn asks without naming anyone, so the item goes to the
    // active Participants: only Ben.
    const tool = createAskUserQuestionTool(
      {
        app: getAppContext(),
        conversationId: "local:web:shared",
        resolveActorIdentity: async () => undefined,
        source: { kind: "event" } as any,
      },
      createSlackInboxItemToolServices(
        getAppContext(),
        createConversationWorkQueueTestAdapter,
      ),
    );
    const { item } = await (tool as any).execute(
      (tool as any).prepareArguments({
        questions: ask("Close the tracking issue?"),
      }),
      {},
    );
    const { item: other } = await (tool as any).execute(
      (tool as any).prepareArguments({
        questions: ask("Delete the release branch?"),
      }),
      {},
    );
    const ids = async (viewer: User, path: string) =>
      (await (await api(fixture, viewer).get(path)).json()).items.map(
        (listed: any) => listed.id,
      );

    // Ana is not assigned, so the item is not in her Inbox. She is
    // still a Participant, so the Conversation view shows it.
    expect(await ids(ana, "")).toEqual([]);
    expect(await ids(ana, "?conversationId=local:web:shared")).toEqual(
      expect.arrayContaining([item.id, other.id]),
    );
    expect((await api(fixture, ana).get(`/${item.id}`)).status).toBe(200);
    // Cal can view the public Conversation but does not take part in it.
    // He sees its public questions and can answer or dismiss them, like an
    // assignee. They still do not wait on him, and only an assignee takes.
    const calView = await (
      await api(fixture, cal).get("?conversationId=local:web:shared")
    ).json();
    expect(calView.items).toEqual(
      expect.arrayContaining(
        [item.id, other.id].map((id) =>
          expect.objectContaining({
            id,
            canAct: false,
            canAnswer: true,
            canTake: false,
          }),
        ),
      ),
    );
    expect(
      (await api(fixture, cal).act(item.id, { action: "take" })).status,
    ).toBe(403);
    // A waiting question carries the viewer's rights on its item, so the
    // transcript card knows whether a reply from them answers it.
    const rights = async (viewer: User) =>
      conversationQuestionsReportSchema
        .parse(
          await (
            await api(fixture, viewer).questions("local:web:shared", [
              item.subject.id,
            ])
          ).json(),
        )
        .questions.map(({ assignedToEveryone, canAct, canAnswer }) => ({
          assignedToEveryone,
          canAct,
          canAnswer,
        }));
    expect(await rights(ben)).toEqual([
      { assignedToEveryone: false, canAct: true, canAnswer: true },
    ]);
    expect(await rights(cal)).toEqual([
      { assignedToEveryone: false, canAct: false, canAnswer: true },
    ]);
    const dismissed = await api(fixture, cal).act(other.id, {
      action: "dismiss",
    });
    expect(dismissed.status).toBe(200);
    expect(await dismissed.json()).toMatchObject({
      closedBy: { email: "cal@example.com" },
      status: "dismissed",
    });
    const answered = await api(fixture, cal).act(item.id, {
      action: "submit",
      answer: { values: { q1: ["Yes"] } },
    });
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({
      closedBy: { email: "cal@example.com" },
      status: "done",
    });
    // The transcript reads the asked questions and their answers from the
    // Conversation alone, newest first. It sends no SQL to the Inbox.
    await getAppContext()
      .sql.db()
      .update(juniorQuestions)
      .set({ createdAt: new Date("2026-10-01T12:01:00.000Z") })
      .where(eq(juniorQuestions.id, item.subject.id));
    const read = await measureSql(() =>
      api(fixture, ana).questions("local:web:shared", [
        item.subject.id,
        other.subject.id,
        "not-asked-here",
      ]),
    );
    expect(read.result.status).toBe(200);
    expect(
      conversationQuestionsReportSchema.parse(await read.result.json())
        .questions,
    ).toEqual([
      // A dismissed question closes with no answer.
      {
        body: "Delete the release branch?",
        closedAt: expect.any(String),
        createdAt: expect.any(String),
        id: other.subject.id,
        request: expect.objectContaining({ fields: expect.any(Array) }),
        title: "Delete the release branch?",
        updatedAt: expect.any(String),
      },
      expect.objectContaining({
        answer: expect.objectContaining({ values: { q1: ["Yes"] } }),
        answeredAt: expect.any(String),
        // Cal has no display name, and the read still names him.
        answeredBy: { email: "cal@example.com", userId: cal.id },
        closedAt: expect.any(String),
        id: item.subject.id,
        title: "Close the tracking issue?",
      }),
    ]);
    const tables = read.statements.flatMap(
      (statement) => statement.text.match(/"junior_\w+"/g) ?? [],
    );
    expect(tables).toContain('"junior_questions"');
    expect(tables.filter((table) => table.includes("inbox"))).toEqual([]);
    // It reads only the ids that the client asks for.
    const one = await api(fixture, ana).questions("local:web:shared", [
      item.subject.id,
    ]);
    expect(
      conversationQuestionsReportSchema
        .parse(await one.json())
        .questions.map((question) => question.id),
    ).toEqual([item.subject.id]);
    expect(
      (
        await api(fixture, ana).questions("local:web:missing", [
          item.subject.id,
        ])
      ).status,
    ).toBe(404);
    // The answer reaches the Conversation as Cal's own message, so his
    // Turn runs as him.
    const [message] = await pendingMessages("local:web:shared");
    expect(message?.input.text).toContain("cal@example.com answered");
    expect(message?.input.authorId).toBe(cal.id);
  });

  it("reads a private Conversation's questions only for its people", async () => {
    const fixture = await createConversationFixture();
    const ana = await user("ana@example.com");
    const ben = await user("ben@example.com");
    await getConversationStore().recordActivity({
      actor: { email: "ben@example.com" },
      conversationId: "local:web:private",
      destination: { platform: "local", conversationId: "local:web:private" },
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      source: "web",
      visibility: "private",
    });
    const tool = createAskUserQuestionTool(
      {
        app: getAppContext(),
        conversationId: "local:web:private",
        resolveActorIdentity: async () => undefined,
        source: { kind: "event" } as any,
      },
      createSlackInboxItemToolServices(
        getAppContext(),
        createConversationWorkQueueTestAdapter,
      ),
    );
    const { item } = await (tool as any).execute(
      (tool as any).prepareArguments({ questions: ask("Rotate the key?") }),
      {},
    );
    const read = (viewer: User) =>
      api(fixture, viewer).questions("local:web:private", [item.subject.id]);

    const own = await read(ben);
    expect(own.status).toBe(200);
    expect(
      conversationQuestionsReportSchema
        .parse(await own.json())
        .questions.map((question) => question.id),
    ).toEqual([item.subject.id]);
    // Ana does not take part, so the read looks like a missing
    // Conversation.
    expect((await read(ana)).status).toBe(404);
  });
});
