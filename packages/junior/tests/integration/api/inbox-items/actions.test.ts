import { user } from "../../../fixtures/slack-viewer";
import type { User } from "@sentry/junior-plugin-api";
import { seedDashboardScale } from "../../../fixtures/dashboard-scale";
import {
  expectSqlBudget,
  expectWithinSqlBudget,
  measureSql,
  type SqlBudget,
} from "../../../fixtures/sql-budget";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import webPush from "web-push";
import { createAndEnqueueConversation } from "@/chat/conversations/web-input";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { useConfig } from "../../../fixtures/config";
import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { defineJuniorPlugins } from "@/app";
import { recordCodeChange } from "@/chat/code/store";
import { getInboxItem, insertInboxItem } from "@/chat/inbox-items/store";
import { closeInboxItem } from "@/chat/inbox-items/close";
import { juniorIdentities, juniorQuestions } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import {
  createTestAppContext,
  useAppContext,
} from "../../../fixtures/app-context";
import { createTestApp } from "../../../fixtures/test-app";
import { avatarPath } from "../../../fixtures/avatar";
import { createConversationFixture } from "../../../fixtures/conversation";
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
    const fixture = await createConversationFixture(testApp());
    await slackConversation(testApp(), "slack:CPUB:1.000001");
    const ana = await user(testApp(), "ana@example.com");
    const acmeId = await addItem(testApp(), {
      kind: "action",
      title: "Review acme entry",
      body: "The acme entry changed its license.",
      assignees: ["ana@example.com"],
      request: REQUEST,
    });
    // Created later, so it is the newest item.
    await new Promise((resolve) => setTimeout(resolve, 2));
    await addItem(testApp(), {
      kind: "action",
      title: "Review globex entry",
      body: "The globex entry changed its license.",
      assignees: ["ana@example.com"],
      request: REQUEST,
    });

    // A child agent links its items to its own conversation. The root waits
    // on Ana.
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
          () =>
            inboxItemsApi(testApp(), fixture, ana).get(
              "/waiting-conversations",
            ),
          { statements: 1, serialRounds: 1 },
        )
      ).json(),
    ).toEqual({
      conversations: [
        {
          conversationId: "slack:CPUB:1.000001",
          items: [
            { title: "Review globex entry" },
            { title: "Review acme entry" },
          ],
          // The wait began with the oldest item.
          waitingSince: (await getInboxItem(
            testApp().sql.db(),
            acmeId,
          ))!.createdAt.toISOString(),
        },
        {
          conversationId: "slack:CPUB:1.000004",
          items: [{ title: "Review initech entry" }],
          waitingSince: expect.any(String),
        },
      ],
    });
  });

  it("names the people that an item mentions, with their photos", async () => {
    const fixture = await createConversationFixture(testApp());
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

    // The names and photos come with the items, in one more statement.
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
    const fixture = await createConversationFixture(testApp());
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
    // A notice does not need Ana, so it does not count.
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
    // The Conversations of the action item wait on Ana, but not on Cal.
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, ana).get(
          "/waiting-conversations",
        )
      ).json(),
    ).toEqual({
      conversations: [
        {
          conversationId: "slack:CPUB:1.000001",
          items: [{ title: "Review acme entry" }],
          waitingSince: expect.any(String),
        },
        {
          conversationId: "slack:CPUB:1.000002",
          items: [{ title: "Review acme entry" }],
          waitingSince: expect.any(String),
        },
      ],
    });
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, cal).get(
          "/waiting-conversations",
        )
      ).json(),
    ).toEqual({ conversations: [] });
    const calList = await (
      await inboxItemsApi(testApp(), fixture, cal).get("")
    ).json();
    expect(calList.items).toHaveLength(2);
    expect(calList.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "notice" }),
        // Cal can see the public question, so he can answer it.
        expect.objectContaining({ id, canAct: false, canAnswer: true }),
      ]),
    );
    // The inbox list drops the items that are assigned only to others.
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
    // A person outside the Slack workspace does not see the public item.
    const outsider = { ...cal, identities: [] };
    expect(
      (await (await inboxItemsApi(testApp(), fixture, outsider).get("")).json())
        .items,
    ).toEqual([]);
    // Only a public question opens to its readers. Cal cannot dismiss a
    // notice for Ana.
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
    // The close returns the item without a read, the same as a read of it.
    expect(submittedItem).toEqual(
      await (await inboxItemsApi(testApp(), fixture, ana).get(`/${id}`)).json(),
    );
    // The question holds the answer, who gave it, and when.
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

    // Both linked Conversations hear from Ana, once, even after a retry.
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
      // The message records the answer, so the dashboard shows it as one.
      expect(
        (await pendingMessages(testApp(), conversationId))[0]?.input
          .reviewItemChange,
      ).toEqual({ kind: "submitted", reviewItemId: id });
    }

    // Ben is too late, and the item leaves the open views.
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
        await inboxItemsApi(testApp(), fixture, ben).get(
          "/waiting-conversations",
        )
      ).json(),
    ).toEqual({ conversations: [] });
    // The list still shows every open item that Ben can see.
    expect(
      (await (await inboxItemsApi(testApp(), fixture, ben).get("")).json())
        .items,
    ).toMatchObject([{ kind: "notice" }]);
    // A search still finds the closed item.
    const found = await (
      await inboxItemsApi(testApp(), fixture, ben).get("?q=acme")
    ).json();
    expect(found.items).toMatchObject([{ id, status: "done" }]);
    // The inbox asks for archived items without a search.
    const all = await (
      await inboxItemsApi(testApp(), fixture, ben).get("?include=archived")
    ).json();
    expect(all.items).toMatchObject([
      { kind: "notice" },
      { id, status: "done" },
    ]);

    // The Done list pages the closed items, newest closed first, with the
    // same visibility as open items.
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
    // A cursor pages only its own list.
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
    // Outside Slack, only Ben's assignment shows him the closed item.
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
    // Closed items never count.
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
    const fixture = await createConversationFixture(testApp());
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
    // The question holds the answer only when the answer won.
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
    const fixture = await createConversationFixture(app);
    const viewer = (await resolveViewerUser(app, fixture.actor.email))!;
    const { conversationId } = await createAndEnqueueConversation(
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
    // The card and the push run beside the message, so they get their own
    // budget, and the action's rounds do not depend on which ends first.
    const show = createInboxItemShow(app, () => app.slackAdapter());
    const shows: SqlBudget[] = [];
    const api = inboxItemsApi(app, fixture, viewer, {
      show: async (itemId, shown) => {
        const { sql } = await measureSql(() => show(itemId, shown), {
          apart: true,
        });
        shows.push(sql);
      },
    });
    // One read of the item before the close and one after. The card and
    // the push reuse the second.
    const submitted = await expectSqlBudget(
      () =>
        api.act(item!.id, {
          action: "submit",
          answer: { values: { decision: ["Approve"] } },
        }),
      { statements: 23, serialRounds: 18 },
    );
    expect(submitted.status).toBe(200);
    // The item check beside the card rows, the card thread, and the push.
    expect(shows).toHaveLength(1);
    expectWithinSqlBudget(shows[0]!, { statements: 4, serialRounds: 3 });
    expect(
      (await pendingMessages(app, conversationId)).map(
        (message) => message.input.reviewItemChange,
      ),
    ).toContainEqual({ kind: "submitted", reviewItemId: item!.id });
  });

  it("names the root and the child that added an item the viewer can see", async () => {
    const fixture = await createConversationFixture(testApp());
    const ana = await user(testApp(), "ana@example.com");
    const nowMs = Date.parse("2026-10-01T12:00:00.000Z");
    // A public root with a Thread, and a Task under the Thread.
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
    // A private root where Ana takes no part, with a Thread.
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
    // Ana sees this item as its assignee, but not the tree that added it.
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
      rootConversationId: byId.get(id)?.["rootConversationId"],
    });
    // Every item names its root, a root item its own Conversation.
    expect(root(rootItem)).toEqual({
      addedByLabel: undefined,
      rootConversationId: "slack:CPUB:1.000005",
    });
    expect(root(threadItem)).toEqual({
      addedByLabel: "Check the release notes",
      rootConversationId: "slack:CPUB:1.000005",
    });
    // A child at any depth rolls up to its root.
    expect(root(taskItem)).toEqual({
      addedByLabel: "Read the canary logs",
      rootConversationId: "slack:CPUB:1.000005",
    });
    // Ana cannot see that root, so the item's own Conversation stands in.
    expect(root(hiddenItem)).toEqual({
      addedByLabel: undefined,
      rootConversationId: "agent:thread-of-6",
    });
    // One item's own read names its root too, as does an action's result.
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, ana).get(`/${taskItem}`)
        ).json()
      )["rootConversationId"],
    ).toBe("slack:CPUB:1.000005");
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, ana).act(threadItem, {
            action: "dismiss",
          })
        ).json()
      )["rootConversationId"],
    ).toBe("slack:CPUB:1.000005");
  });

  it("pages what waits on the viewer first with the waiting sort", async () => {
    const fixture = await createConversationFixture(testApp());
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
    // 30 old notices, two at each time so the id breaks the tie, then one
    // new ask. Oldest first, the ask would be on the second page.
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
    // The rest page newest first, with no item twice and none skipped.
    const rest = [...first.items, ...second.items].slice(1) as {
      createdAt: string;
      id: string;
    }[];
    expect(rest.map((notice) => notice.id).sort()).toEqual([...notices].sort());
    const times = rest.map((notice) => Date.parse(notice.createdAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    // A cursor pages only the order it came from.
    expect(
      (
        await inboxItemsApi(testApp(), fixture, ana).get(
          `?for=viewer&limit=25&cursor=${cursor}`,
        )
      ).status,
    ).toBe(400);
  });

  it("counts each Inbox bundle across every page", async () => {
    // createApp installs its plugins; the next test starts without them.
    createTestAppContext();
    // The GitHub plugin's link types recognize pull request subjects.
    const { context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const fixture = await createConversationFixture(appContext);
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
          conversationIds: [],
          number: index,
          openedAt: new Date(base),
          providerId: pr.id,
          repository: { name: "getsentry/junior", providerId: "repository-1" },
          state: "open",
          title: `Change ${index}`,
          updatedAt: new Date(base),
        });
        // The opener's row names the Conversation that owns the item.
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
              // askUserQuestion stores no shared question, only fields.
              request: index % 2 ? { fields: REQUEST.fields } : REQUEST,
              subject: { id: `bundles:${index}`, kind: "question" },
            }
          : input.kind === "pr"
            ? { kind: "action", subject: pr }
            : input.kind === "prQuestion"
              ? {
                  // A question about a pull request links it.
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
    // 27 decisions and 2 pull requests wait on Ana: more than one page.
    for (let index = 0; index < 27; index += 1) {
      await item(index, { kind: "decision" });
    }
    await item(27, { kind: "pr" });
    await item(28, { kind: "prQuestion" });
    // A notice and Ben's pull request do not wait on Ana.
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
    // Newest first. The question that cites a pull request has no card of
    // it: its related links do not decide its card.
    expect(
      first.items
        .slice(0, 3)
        .map(
          (listed: { subject: { objectType?: string } }) =>
            listed.subject.objectType,
        ),
    ).toEqual([undefined, "code_change", undefined]);

    // The counts cover every page.
    // The question that cites a pull request counts as a decision only:
    // pull requests count a code change's own asks.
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
