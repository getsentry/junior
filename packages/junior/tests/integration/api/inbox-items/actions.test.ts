import { user } from "../../../fixtures/slack-viewer";
import type { User } from "@sentry/junior-plugin-api";
import { seedDashboardScale } from "../../../fixtures/dashboard-scale";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import webPush from "web-push";
import { createAndEnqueueThread } from "@/threads/web-input";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { useConfig } from "../../../fixtures/config";
import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { defineJuniorPlugins } from "@/app";
import { recordCodeChange } from "@/chat/code/store";
import { getInboxItem, insertInboxItem } from "@/inbox/store";
import { closeInboxItem } from "@/inbox/close";
import { juniorIdentities, juniorQuestions } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import {
  createTestAppContext,
  useAppContext,
} from "../../../fixtures/app-context";
import { createTestApp } from "../../../fixtures/test-app";
import { avatarPath } from "../../../fixtures/avatar";
import { createThreadFixture } from "../../../fixtures/thread";
import {
  REQUEST,
  addItem,
  inboxItemsApi,
  pendingMessages,
  slackConversation,
} from "./fixture";

const testApp = useAppContext();

async function pendingTexts(conversationId: string): Promise<string[]> {
  return (await pendingMessages(testApp(), conversationId)).map(
    (message) => message.input.text,
  );
}

describe("inbox item actions API", () => {
  it("lists each waiting conversation once, with its items newest first", async () => {
    const fixture = await createThreadFixture(testApp());
    await slackConversation(testApp(), "slack:CPUB:1.000001");
    const ana = await user(testApp(), "ana@example.com");
    const acmeId = await addItem(testApp(), {
      kind: "action",
      title: "Review acme entry",
      body: "The acme entry changed its license.",
      assignees: ["ana@example.com"],
      request: REQUEST,
    });
    await new Promise((resolve) => setTimeout(resolve, 2));
    await addItem(testApp(), {
      kind: "action",
      title: "Review globex entry",
      body: "The globex entry changed its license.",
      assignees: ["ana@example.com"],
      request: REQUEST,
    });

    await slackConversation(testApp(), "slack:CPUB:1.000004");
    await testApp().stores.conversations.createChild({
      childConversationId: "agent:child-of-4",
      kind: "task",
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      parentConversationId: "slack:CPUB:1.000004",
    });
    await insertInboxItem(testApp(), testApp().sql.db(), {
      subject: { id: "fair-source:entry:initech", kind: "question" },
      owner: { id: "agent:child-of-4", kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [ana.id],
      body: "The initech entry changed its license.",
      conversationIds: ["agent:child-of-4"],
      kind: "action",
      nowMs: Date.now(),
      request: {
        fields: [
          {
            id: "decision",
            kind: "choice",
            label: "Decision",
            options: [{ label: "Approve" }, { label: "Reject" }],
          },
        ],
        question: "Approve or reject this entry?",
      },
      title: "Review initech entry",
    });

    expect(
      await (
        await expectSqlBudget(
          () => inboxItemsApi(testApp(), fixture, ana).get("/waiting-threads"),
          { statements: 1, serialRounds: 1 },
        )
      ).json(),
    ).toEqual({
      threads: [
        {
          threadId: "slack:CPUB:1.000001",
          items: [
            { title: "Review globex entry" },
            { title: "Review acme entry" },
          ],
          waitingSince: (await getInboxItem(
            testApp().sql.db(),
            acmeId,
          ))!.createdAt.toISOString(),
        },
        {
          threadId: "slack:CPUB:1.000004",
          items: [{ title: "Review initech entry" }],
          waitingSince: expect.any(String),
        },
      ],
    });
  });

  it("names the people that an item mentions, with their photos", async () => {
    const fixture = await createThreadFixture(testApp());
    const ana = await user(testApp(), "ana@example.com");
    await testApp().stores.conversations.recordActivity({
      actor: {
        email: "bea@example.com",
        fullName: "Bea Owner",
        platform: "slack",
        slackUserId: "UBEA1",
        teamId: "T123",
      },
      conversationId: "slack:CPUB:1.000001",
      destination: { platform: "slack", teamId: "T123", channelId: "CPUB" },
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      source: "slack",
      visibility: "public",
    });
    const [bea] = await testApp()
      .sql.db()
      .update(juniorIdentities)
      .set({ avatarUrl: "https://avatars.slack-edge.com/bea_512.png" })
      .where(
        and(
          eq(juniorIdentities.provider, "slack"),
          eq(juniorIdentities.providerSubjectId, "UBEA1"),
        ),
      )
      .returning({ id: juniorIdentities.id });
    await addItem(testApp(), {
      kind: "action",
      title: "Ask <@UBEA1> about acme",
      body: "<@UBEA1> owns the acme entry.",
      assignees: ["ana@example.com"],
      request: { ...REQUEST, question: "Did <@UBEA1> approve it?" },
    });

    await seedDashboardScale(testApp());
    const { items } = await (
      await expectSqlBudget(
        () => inboxItemsApi(testApp(), fixture, ana).get("?for=viewer"),
        {
          statements: 6,
          serialRounds: 4,
        },
      )
    ).json();
    expect(items).toMatchObject([
      {
        mentions: [
          {
            avatarUrl: avatarPath(bea!.id),
            email: "bea@example.com",
            fullName: "Bea Owner",
            slackUserId: "UBEA1",
          },
        ],
        title: "Ask <@UBEA1> about acme",
      },
    ]);
  });

  it("closes an action item for every assignee on the first submit", async () => {
    const fixture = await createThreadFixture(testApp());
    await slackConversation(testApp(), "slack:CPUB:1.000001");
    await slackConversation(testApp(), "slack:CPUB:1.000002");
    await slackConversation(testApp(), "slack:CPUB:1.000003");
    const ana = await user(testApp(), "ana@example.com");
    const ben = await user(testApp(), "ben@example.com");
    const cal = await user(testApp(), "cal@example.com");
    const id = await addItem(testApp(), {
      kind: "action",
      title: "Review acme entry",
      body: "The acme entry changed its license.",
      assignees: ["ana@example.com", "ben@example.com"],
      conversation_ids: ["slack:CPUB:1.000002"],
      request: REQUEST,
    });
    const noticeId = await addItem(testApp(), {
      kind: "notice",
      title: "Weekly report is ready",
      body: "Read it when you have time.",
      assignees: ["ana@example.com"],
      conversation_ids: ["slack:CPUB:1.000003"],
    });

    await seedDashboardScale(testApp());
    const anaCount = await (
      await expectSqlBudget(
        () => inboxItemsApi(testApp(), fixture, ana).get("/count"),
        {
          statements: 1,
          serialRounds: 1,
        },
      )
    ).json();
    expect(anaCount).toEqual({
      decisions: 1,
      needsViewer: 1,
      codeChanges: 0,
      snoozed: 0,
      todos: 0,
    });
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, ana).get("/waiting-threads")
      ).json(),
    ).toEqual({
      threads: [
        {
          threadId: "slack:CPUB:1.000001",
          items: [{ title: "Review acme entry" }],
          waitingSince: expect.any(String),
        },
        {
          threadId: "slack:CPUB:1.000002",
          items: [{ title: "Review acme entry" }],
          waitingSince: expect.any(String),
        },
      ],
    });
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, cal).get("/waiting-threads")
      ).json(),
    ).toEqual({ threads: [] });
    const calList = await (
      await inboxItemsApi(testApp(), fixture, cal).get("")
    ).json();
    expect(calList.items).toHaveLength(2);
    expect(calList.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "notice" }),
        expect.objectContaining({ id, canAct: false, canAnswer: true }),
      ]),
    );
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, cal).get("?for=viewer")
        ).json()
      ).items,
    ).toEqual([]);
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, ana).get("?for=viewer")
        ).json()
      ).items,
    ).toHaveLength(2);
    const outsider = { ...cal, identities: [] };
    expect(
      (await (await inboxItemsApi(testApp(), fixture, outsider).get("")).json())
        .items,
    ).toEqual([]);
    expect(
      (
        await inboxItemsApi(testApp(), fixture, cal).act(noticeId, {
          action: "dismiss",
        })
      ).status,
    ).toBe(403);

    const submitted = await inboxItemsApi(testApp(), fixture, ana).act(id, {
      action: "submit",
      answer: { values: { decision: ["Reject"], reason: ["Not fair source"] } },
    });
    expect(submitted.status).toBe(200);
    const submittedItem = await submitted.json();
    expect(submittedItem).toMatchObject({
      status: "done",
      canAct: false,
      answeredBy: { email: "ana@example.com" },
      closedBy: { email: "ana@example.com" },
      answer: { values: { decision: ["Reject"], reason: ["Not fair source"] } },
    });
    expect(submittedItem).toEqual(
      await (await inboxItemsApi(testApp(), fixture, ana).get(`/${id}`)).json(),
    );
    const answered = (await getInboxItem(testApp().sql.db(), id))!;
    expect(
      await testApp()
        .sql.db()
        .select({
          answer: juniorQuestions.answer,
          at: juniorQuestions.answeredAt,
          by: juniorQuestions.answeredByUserId,
        })
        .from(juniorQuestions)
        .where(eq(juniorQuestions.id, answered.subject.id)),
    ).toEqual([{ answer: answered.answer, at: answered.closedAt, by: ana.id }]);

    const retry = await inboxItemsApi(testApp(), fixture, ana).act(id, {
      action: "submit",
      answer: { values: { decision: ["Reject"] } },
    });
    expect(retry.status).toBe(200);
    for (const conversationId of [
      "slack:CPUB:1.000001",
      "slack:CPUB:1.000002",
    ]) {
      const texts = await pendingTexts(conversationId);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain("ana@example.com answered inbox item");
      expect(texts[0]).toContain("Not fair source");
      expect(
        (await pendingMessages(testApp(), conversationId))[0]?.input
          .reviewItemChange,
      ).toEqual({ kind: "submitted", reviewItemId: id });
    }

    expect(
      (
        await inboxItemsApi(testApp(), fixture, ben).act(id, {
          action: "dismiss",
        })
      ).status,
    ).toBe(409);
    expect(
      await (await inboxItemsApi(testApp(), fixture, ben).get("/count")).json(),
    ).toEqual({
      decisions: 0,
      needsViewer: 0,
      codeChanges: 0,
      snoozed: 0,
      todos: 0,
    });
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, ben).get("/waiting-threads")
      ).json(),
    ).toEqual({ threads: [] });
    expect(
      (await (await inboxItemsApi(testApp(), fixture, ben).get("")).json())
        .items,
    ).toMatchObject([{ kind: "notice" }]);
    const found = await (
      await inboxItemsApi(testApp(), fixture, ben).get("?q=acme")
    ).json();
    expect(found.items).toMatchObject([{ id, status: "done" }]);
    const all = await (
      await inboxItemsApi(testApp(), fixture, ben).get("?include=archived")
    ).json();
    expect(all.items).toMatchObject([
      { kind: "notice" },
      { id, status: "done" },
    ]);

    await new Promise((resolve) => setTimeout(resolve, 2));
    const notice = calList.items.find((item: any) => item.kind === "notice");
    const dismissed = await inboxItemsApi(testApp(), fixture, ana).act(
      notice.id,
      { action: "dismiss" },
    );
    expect(dismissed.status).toBe(200);
    expect(await dismissed.json()).toEqual(
      await (
        await inboxItemsApi(testApp(), fixture, ana).get(`/${notice.id}`)
      ).json(),
    );
    const closedPage = await (
      await inboxItemsApi(testApp(), fixture, ana).get(
        "?status=done,dismissed&limit=1",
      )
    ).json();
    expect(closedPage.items).toMatchObject([
      { id: notice.id, status: "dismissed" },
    ]);
    const closedCursor = encodeURIComponent(closedPage.nextCursor);
    const nextClosed = await (
      await inboxItemsApi(testApp(), fixture, ana).get(
        `?status=done,dismissed&limit=1&cursor=${closedCursor}`,
      )
    ).json();
    expect(nextClosed.items).toMatchObject([{ id, status: "done" }]);
    expect(nextClosed.nextCursor).toBeUndefined();
    expect(
      (
        await inboxItemsApi(testApp(), fixture, ana).get(
          `?limit=1&cursor=${closedCursor}`,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, ana).get("?status=dismissed")
        ).json()
      ).items,
    ).toMatchObject([{ id: notice.id }]);
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, outsider).get(
            "?status=done,dismissed",
          )
        ).json()
      ).items,
    ).toEqual([]);
    expect(
      (await inboxItemsApi(testApp(), fixture, ana).get("?status=open,done"))
        .status,
    ).toBe(400);
    const benOutside = { ...ben, identities: [] };
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, benOutside).get(
            "?status=done,dismissed",
          )
        ).json()
      ).items,
    ).toMatchObject([{ id, status: "done" }]);
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, benOutside).get("?q=acme")
        ).json()
      ).items,
    ).toMatchObject([{ id, status: "done" }]);
    expect(
      await (await inboxItemsApi(testApp(), fixture, ana).get("/count")).json(),
    ).toEqual({
      decisions: 0,
      needsViewer: 0,
      codeChanges: 0,
      snoozed: 0,
      todos: 0,
    });
  });

  it("keeps only the first close when two assignees act at once", async () => {
    const fixture = await createThreadFixture(testApp());
    await slackConversation(testApp(), "slack:CPUB:1.000001");
    const ana = await user(testApp(), "ana@example.com");
    const ben = await user(testApp(), "ben@example.com");
    const id = await addItem(testApp(), {
      kind: "action",
      title: "Review acme entry",
      body: "The acme entry changed its license.",
      assignees: ["ana@example.com", "ben@example.com"],
      request: REQUEST,
    });

    const [answered, dismissed] = await Promise.all([
      inboxItemsApi(testApp(), fixture, ana).act(id, {
        action: "submit",
        answer: { values: { decision: ["Approve"] } },
      }),
      inboxItemsApi(testApp(), fixture, ben).act(id, { action: "dismiss" }),
    ]);
    expect([answered.status, dismissed.status].sort()).toEqual([200, 409]);
    const won = answered.status === 200 ? answered : dismissed;
    const winner = answered.status === 200 ? ana : ben;
    const item = (await getInboxItem(testApp().sql.db(), id))!;
    expect(item).toMatchObject({
      closedBy: { userId: winner.id },
      status: winner === ana ? "done" : "dismissed",
    });
    expect(await won.json()).toEqual(
      await (
        await inboxItemsApi(testApp(), fixture, winner).get(`/${id}`)
      ).json(),
    );
    expect(
      await testApp()
        .sql.db()
        .select({
          by: juniorQuestions.answeredByUserId,
          closedAt: juniorQuestions.closedAt,
        })
        .from(juniorQuestions)
        .where(eq(juniorQuestions.id, item.subject.id)),
    ).toEqual([
      { by: winner === ana ? ana.id : null, closedAt: item.closedAt },
    ]);
  });

  it("answers the item of a dashboard Conversation within its SQL budget", async () => {
    const keys = webPush.generateVAPIDKeys();
    const app = useConfig(testApp(), {
      webPush: {
        privateKey: keys.privateKey,
        publicKey: keys.publicKey,
        subject: "mailto:junior@example.com",
      },
    });
    const fixture = await createThreadFixture(app);
    const viewer = (await resolveViewerUser(app, fixture.actor.email))!;
    const { threadId: conversationId } = await createAndEnqueueThread(
      app,
      {
        actor: { ...fixture.actor, userId: viewer.id },
        idempotencyKey: "acme",
        message: "Check the acme entry.",
      },
      { queue: fixture.queue },
    );
    const item = await insertInboxItem(app, app.sql.db(), {
      assignedToEveryone: false,
      assigneeUserIds: [viewer.id],
      body: "The acme entry changed its license.",
      conversationIds: [conversationId],
      kind: "action",
      nowMs: Date.now(),
      owner: { id: conversationId, kind: "conversation" },
      request: REQUEST,
      subject: { id: "ask:acme", kind: "question" },
      title: "Review acme entry",
    });

    await seedDashboardScale(app);
    const submitted = await expectSqlBudget(
      () =>
        inboxItemsApi(app, fixture, viewer).act(item!.id, {
          action: "submit",
          answer: { values: { decision: ["Approve"] } },
        }),
      { statements: 28, serialRounds: 21 },
    );
    expect(submitted.status).toBe(200);
    expect(
      (await pendingMessages(app, conversationId)).map(
        (message) => message.input.reviewItemChange,
      ),
    ).toContainEqual({ kind: "submitted", reviewItemId: item!.id });
  });

  it("names the root and the child that added an item the viewer can see", async () => {
    const fixture = await createThreadFixture(testApp());
    const ana = await user(testApp(), "ana@example.com");
    const nowMs = Date.parse("2026-10-01T12:00:00.000Z");
    await slackConversation(testApp(), "slack:CPUB:1.000005");
    await testApp().stores.conversations.createChild({
      childConversationId: "agent:thread-of-5",
      kind: "thread",
      nowMs,
      parentConversationId: "slack:CPUB:1.000005",
      title: "Check the release notes",
    });
    await testApp().stores.conversations.createChild({
      childConversationId: "agent:task-of-thread-of-5",
      kind: "task",
      nowMs,
      parentConversationId: "agent:thread-of-5",
      title: "Read the canary logs",
    });
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:CPRIV:1.000006",
      destination: { platform: "slack", teamId: "T123", channelId: "CPRIV" },
      nowMs,
      source: "slack",
      visibility: "private",
    });
    await testApp().stores.conversations.createChild({
      childConversationId: "agent:thread-of-6",
      kind: "thread",
      nowMs,
      parentConversationId: "slack:CPRIV:1.000006",
      title: "Rotate the private key",
    });
    const add = async (conversationId: string, title: string) => {
      const created = await insertInboxItem(testApp(), testApp().sql.db(), {
        subject: { id: `roll-up:${conversationId}`, kind: "question" },
        owner: { id: conversationId, kind: "conversation" },
        assignedToEveryone: false,
        assigneeUserIds: [ana.id],
        body: `${title}.`,
        conversationIds: [conversationId],
        kind: "notice",
        nowMs,
        title,
      });
      if (!created) throw new Error(`${title} was not added`);
      return created.id;
    };
    const rootItem = await add("slack:CPUB:1.000005", "Root notice");
    const threadItem = await add("agent:thread-of-5", "Thread notice");
    const taskItem = await add("agent:task-of-thread-of-5", "Task notice");
    const hiddenItem = await add("agent:thread-of-6", "Private notice");

    const list = await (
      await expectSqlBudget(
        () =>
          inboxItemsApi(testApp(), fixture, ana).get(
            "?for=viewer&sort=waiting",
          ),
        { statements: 9, serialRounds: 6 },
      )
    ).json();
    const byId = new Map<string, Record<string, unknown>>(
      list.items.map((item: { id: string }) => [item.id, item]),
    );
    const root = (id: string) => ({
      addedByLabel: byId.get(id)?.["addedByLabel"],
      rootThreadId: byId.get(id)?.["rootThreadId"],
    });
    expect(root(rootItem)).toEqual({
      addedByLabel: undefined,
      rootThreadId: "slack:CPUB:1.000005",
    });
    expect(root(threadItem)).toEqual({
      addedByLabel: "Check the release notes",
      rootThreadId: "slack:CPUB:1.000005",
    });
    expect(root(taskItem)).toEqual({
      addedByLabel: "Read the canary logs",
      rootThreadId: "slack:CPUB:1.000005",
    });
    expect(root(hiddenItem)).toEqual({
      addedByLabel: undefined,
      rootThreadId: "agent:thread-of-6",
    });
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, ana).get(`/${taskItem}`)
        ).json()
      )["rootThreadId"],
    ).toBe("slack:CPUB:1.000005");
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, ana).act(threadItem, {
            action: "dismiss",
          })
        ).json()
      )["rootThreadId"],
    ).toBe("slack:CPUB:1.000005");
  });

  it("pages what waits on the viewer first with the waiting sort", async () => {
    const fixture = await createThreadFixture(testApp());
    await slackConversation(testApp(), "slack:CPUB:1.000001");
    const ana = await user(testApp(), "ana@example.com");
    const base = Date.parse("2026-10-01T12:00:00.000Z");
    const item = async (
      index: number,
      kind: "action" | "notice",
      nowMs: number,
    ) => {
      const created = await insertInboxItem(testApp(), testApp().sql.db(), {
        subject: { id: `waiting-sort:${index}`, kind: "question" },
        owner: { id: "slack:CPUB:1.000001", kind: "conversation" },
        assignedToEveryone: false,
        assigneeUserIds: [ana.id],
        body: `Item ${index}.`,
        conversationIds: ["slack:CPUB:1.000001"],
        ...(kind === "action"
          ? {
              kind,
              request: {
                fields: [
                  {
                    id: "decision",
                    kind: "choice" as const,
                    label: "Decision",
                    options: [{ label: "Approve" }, { label: "Reject" }],
                  },
                ],
                question: "Approve or reject this entry?",
              },
            }
          : { kind }),
        nowMs,
        title: `Item ${index}`,
      });
      if (!created) throw new Error(`item ${index} was not added`);
      return created.id;
    };
    const notices: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      notices.push(
        await item(index, "notice", base + Math.floor(index / 2) * 1_000),
      );
    }
    const ask = await item(30, "action", base + 60_000);

    const first = await (
      await expectSqlBudget(
        () =>
          inboxItemsApi(testApp(), fixture, ana).get(
            "?for=viewer&sort=waiting&limit=25",
          ),
        { statements: 5, serialRounds: 4 },
      )
    ).json();
    expect(first.items[0]).toMatchObject({ id: ask, kind: "action" });
    expect(first.items).toHaveLength(25);
    const cursor = encodeURIComponent(first.nextCursor);
    const second = await (
      await inboxItemsApi(testApp(), fixture, ana).get(
        `?for=viewer&sort=waiting&limit=25&cursor=${cursor}`,
      )
    ).json();
    expect(second.nextCursor).toBeUndefined();
    const rest = [...first.items, ...second.items].slice(1) as {
      createdAt: string;
      id: string;
    }[];
    expect(rest.map((notice) => notice.id).sort()).toEqual([...notices].sort());
    const times = rest.map((notice) => Date.parse(notice.createdAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    expect(
      (
        await inboxItemsApi(testApp(), fixture, ana).get(
          `?for=viewer&limit=25&cursor=${cursor}`,
        )
      ).status,
    ).toBe(400);
  });

  it("counts each Inbox bundle across every page", async () => {
    createTestAppContext();
    const { context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const fixture = await createThreadFixture(appContext);
    await slackConversation(appContext, "slack:CPUB:1.000001");
    const ana = await user(appContext, "ana@example.com");
    const ben = await user(appContext, "ben@example.com");
    const base = Date.parse("2026-10-01T12:00:00.000Z");
    const item = async (
      index: number,
      input: {
        assignee?: User;
        kind: "decision" | "notice" | "pr" | "prQuestion";
      },
    ) => {
      const pr = { id: `${1000 + index}`, kind: "github:pull_request" };
      const prUrl = `https://github.com/getsentry/junior/pull/${index}`;
      if (input.kind === "pr" || input.kind === "notice") {
        await recordCodeChange(appContext.sql.db(), "github", {
          threadIds: [],
          number: index,
          openedAt: new Date(base),
          providerId: pr.id,
          repository: { name: "getsentry/junior", providerId: "repository-1" },
          state: "open",
          title: `Change ${index}`,
          updatedAt: new Date(base),
        });
        await appContext.sql
          .db()
          .execute(
            sql`insert into junior_github_pull_request_requesters (repository_full_name, number, identity_id, conversation_id, pull_request_id, created_at, updated_at) values ('getsentry/junior', ${index}, 'identity:opener', 'slack:CPUB:1.000001', ${pr.id}, now(), now())`,
          );
      }
      const created = await insertInboxItem(appContext, appContext.sql.db(), {
        owner: { id: "slack:CPUB:1.000001", kind: "conversation" },
        assignedToEveryone: false,
        assigneeUserIds: [(input.assignee ?? ana).id],
        body: `Item ${index}.`,
        conversationIds: ["slack:CPUB:1.000001"],
        ...(input.kind === "decision"
          ? {
              kind: "action",
              request: index % 2 ? { fields: REQUEST.fields } : REQUEST,
              subject: { id: `bundles:${index}`, kind: "question" },
            }
          : input.kind === "pr"
            ? { kind: "action", subject: pr }
            : input.kind === "prQuestion"
              ? {
                  kind: "action",
                  request: {
                    ...REQUEST,
                    related: [{ label: "The pull request", url: prUrl }],
                  },
                  subject: { id: `bundles:${index}`, kind: "question" },
                }
              : { kind: "notice", subject: pr }),
        nowMs: base + index * 1_000,
        title: `Item ${index}`,
      });
      if (!created) throw new Error(`item ${index} was not added`);
      return created.id;
    };
    for (let index = 0; index < 27; index += 1) {
      await item(index, { kind: "decision" });
    }
    await item(27, { kind: "pr" });
    await item(28, { kind: "prQuestion" });
    await item(29, { kind: "notice" });
    await item(30, { assignee: ben, kind: "pr" });
    const closed = await item(31, { kind: "decision" });
    await closeInboxItem(appContext.sql.db(), {
      id: closed,
      nowMs: base + 40_000,
      status: "done",
    });
    const first = await (
      await inboxItemsApi(appContext, fixture, ana).get(
        "?for=viewer&sort=waiting&limit=25",
      )
    ).json();
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toBeDefined();
    expect(
      first.items
        .slice(0, 3)
        .map(
          (listed: { subject: { objectType?: string } }) =>
            listed.subject.objectType,
        ),
    ).toEqual([undefined, "code_change", undefined]);

    expect(
      await (
        await inboxItemsApi(appContext, fixture, ana).get("/count")
      ).json(),
    ).toEqual({
      decisions: 28,
      needsViewer: 29,
      codeChanges: 1,
      snoozed: 0,
      todos: 0,
    });
    expect(
      await (
        await inboxItemsApi(appContext, fixture, ben).get("/count")
      ).json(),
    ).toEqual({
      decisions: 0,
      needsViewer: 1,
      codeChanges: 1,
      snoozed: 0,
      todos: 0,
    });
  });
});
