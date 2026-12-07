import type { AppContext } from "@/app/context";
import { CONVERSATION_DETAIL_VERSION_HEADER } from "@/api/schema";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { createJuniorApi } from "@/api";
import { updateUserSettings } from "@/api/user-settings";
import { readConversationDetail } from "@/conversations/detail";
import { readConversationFeedFromSql } from "@/conversations/list";
import type { JuniorApiEnv } from "@/api/route";
import {
  archiveConversationsResponseSchema,
  updateConversationParticipantResponseSchema,
  conversationDetailReportSchema,
} from "@/api/schema";
import { setConversationStatus } from "@/conversations/sql/stored-status";
import {
  saveHeldInput,
  stopConversationTree,
} from "@/conversations/session-stop";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { getSpaceRoot } from "@/chat/spaces/root";
import { createSpace } from "@/chat/spaces/store";
import { changeTodos } from "@/chat/todos/store";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { insertInboxItem } from "@/inbox/store";
import { closeInboxItem } from "@/inbox/close";
import {
  juniorConversationParticipants,
  juniorConversations,
} from "@/db/schema";
import { JUNIOR_AUTO_ARCHIVE_ROUTE } from "@/deployment";
import { defineJuniorPlugins } from "@/plugins";
import { eq, isNotNull } from "drizzle-orm";
import {
  REQUEST,
  SLACK_VIEWER,
  lastSeq,
  recordAnswer,
} from "../../../fixtures/conversation-status";
import { useAppContext } from "../../../fixtures/app-context";
import { createTestApp } from "../../../fixtures/test-app";

const testApp = useAppContext();

async function authenticatedApi(app: AppContext, email: string) {
  const viewer = await resolveViewerUser(app, email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app }));
  return { app: api, viewer };
}

async function addParticipant(args: {
  conversationId: string;
  email: string;
  lastMessageAt: Date;
}) {
  const viewer = await resolveViewerUser(testApp(), args.email);
  if (!viewer) throw new Error(`missing viewer for ${args.email}`);
  await testApp().sql.db().insert(juniorConversationParticipants).values({
    lastMessageAt: args.lastMessageAt,
    rootConversationId: args.conversationId,
    userId: viewer.id,
  });
  return viewer;
}

describe("conversation auto-archive API", () => {
  afterEach(async () => {
    delete process.env["JUNIOR_SCHEDULER_SECRET"];
  });

  it("auto-archives finished work for everyone after one viewer's grace period and respects per-conversation choices", async () => {
    const nowMs = Date.now();
    const hour = 60 * 60 * 1000;
    const doneId = "local:test:auto-archive-done";
    const unfinishedId = "local:test:auto-archive-unfinished";
    const optedOutId = "local:test:auto-archive-opted-out";
    // Old conversations are swept too; there is no lookback window.
    const oldId = "local:test:auto-archive-old";
    // The root is quiet, but its child had activity inside the grace period.
    const busyChildId = "local:test:auto-archive-busy-child";
    const pinnedId = "local:test:auto-archive-pinned";
    // No plugin reported work, so only the quiet checks decide it.
    const noWorkId = "local:test:auto-archive-no-work";
    // A child agent opened the pull request, so the work is on the child.
    const childDoneId = "local:test:auto-archive-child-done";
    const childOpenId = "local:test:auto-archive-child-open";
    for (const conversationId of [
      doneId,
      unfinishedId,
      optedOutId,
      oldId,
      busyChildId,
      pinnedId,
      noWorkId,
      childDoneId,
      childOpenId,
    ]) {
      await testApp().stores.conversations.recordActivity({
        destination: { platform: "local" as const, conversationId },
        conversationId,
        nowMs: nowMs - (conversationId === oldId ? 30 * 24 : 48) * hour,
        source: "internal",
      });
    }
    await testApp().stores.conversations.createChild({
      kind: "task",
      childConversationId: `${busyChildId}:child`,
      nowMs: nowMs - 2 * hour,
      parentConversationId: busyChildId,
    });
    for (const parentConversationId of [childDoneId, childOpenId]) {
      await testApp().stores.conversations.createChild({
        childConversationId: `${parentConversationId}:child`,
        kind: "task",
        nowMs: nowMs - 48 * hour,
        parentConversationId,
      });
    }
    const viewer = await addParticipant({
      conversationId: doneId,
      email: "auto@example.com",
      lastMessageAt: new Date(nowMs - 48 * hour),
    });
    for (const conversationId of [
      unfinishedId,
      optedOutId,
      oldId,
      busyChildId,
      pinnedId,
      noWorkId,
      childDoneId,
      childOpenId,
    ]) {
      await testApp()
        .sql.db()
        .insert(juniorConversationParticipants)
        .values({
          lastMessageAt: new Date(nowMs - 48 * hour),
          pinnedAt: conversationId === pinnedId ? new Date(nowMs) : null,
          rootConversationId: conversationId,
          userId: viewer.id,
        });
    }
    // This viewer was active 30 hours ago, inside their 36-hour grace period.
    const otherViewer = await addParticipant({
      conversationId: doneId,
      email: "manual@example.com",
      lastMessageAt: new Date(nowMs - 30 * hour),
    });
    await updateUserSettings(testApp(), viewer.id, {
      autoArchiveDefault: true,
    });
    await updateUserSettings(testApp(), otherViewer.id, {
      autoArchiveDefault: true,
      autoArchiveGraceHours: 36,
    });
    const finishedAt = new Date(nowMs - 30 * hour).toISOString();
    process.env["JUNIOR_SCHEDULER_SECRET"] = "auto-archive-secret";
    const { app: juniorApp, context: created } = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "work",
            displayName: "Work",
            description: "Auto-archive work test plugin",
          },
          hooks: {
            unfinishedWork: () => ({
              assignedConversationIds: [
                doneId,
                unfinishedId,
                optedOutId,
                oldId,
                busyChildId,
                pinnedId,
                `${childDoneId}:child`,
                `${childOpenId}:child`,
              ],
              conversationIds: [unfinishedId, `${childOpenId}:child`],
              finishedWorkAtByConversationId: {
                [`${childDoneId}:child`]: finishedAt,
                [busyChildId]: finishedAt,
                [pinnedId]: finishedAt,
                [doneId]: finishedAt,
                [optedOutId]: finishedAt,
                [oldId]: new Date(nowMs - 29 * 24 * hour).toISOString(),
              },
            }),
          },
        }),
      ]),
    });
    const sweep = async () => {
      const response = await juniorApp.request(
        `http://localhost${JUNIOR_AUTO_ARCHIVE_ROUTE}`,
        { headers: { authorization: "Bearer auto-archive-secret" } },
      );
      expect(response.status).toBe(200);
      return await response.json();
    };

    const { app } = await authenticatedApi(created, viewer.email);
    const detailUrl = `http://localhost/api/conversations/${optedOutId}`;
    const beforeEtag = (await app.request(detailUrl)).headers.get(
      CONVERSATION_DETAIL_VERSION_HEADER,
    )!;
    const optOut = await app.request(
      `http://localhost/api/conversations/${optedOutId}/participants/me`,
      {
        body: JSON.stringify({ autoArchive: false }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      },
    );
    expect(optOut.status).toBe(200);
    expect(
      updateConversationParticipantResponseSchema.parse(await optOut.json()),
    ).toEqual({
      autoArchive: false,
    });
    // An open details panel refetches the new choice instead of a 304.
    expect(
      (
        await app.request(detailUrl, {
          headers: { [CONVERSATION_DETAIL_VERSION_HEADER]: beforeEtag },
        })
      ).status,
    ).toBe(200);
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(created, optedOutId, { viewer }),
      ).autoArchive,
    ).toBe(false);

    await expect(sweep()).resolves.toEqual({
      archived: 4,
      scanned: 6,
    });
    const archivedIds = async () =>
      (
        await created.sql
          .db()
          .select({ conversationId: juniorConversations.conversationId })
          .from(juniorConversations)
          .where(isNotNull(juniorConversations.archivedAt))
      )
        .map((row) => row.conversationId)
        .sort();
    await expect(archivedIds()).resolves.toEqual(
      [oldId, doneId, noWorkId, childDoneId].sort(),
    );
    // One viewer's grace period passed, so the root is archived for the
    // other participant too.
    await expect(
      readConversationFeedFromSql(created, { viewer: otherViewer }),
    ).resolves.toMatchObject({ conversations: [] });

    // The other participant's manual restore turns auto-archive off for
    // them, so this viewer's next sweep keeps it for everyone.
    const { app: otherApp } = await authenticatedApi(
      created,
      otherViewer.email,
    );
    const restore = await otherApp.request(
      "http://localhost/api/conversations/archive",
      {
        body: JSON.stringify({
          archived: false,
          conversations: [
            {
              conversationId: doneId,
              lastSeenAt: new Date(nowMs - 48 * hour).toISOString(),
            },
          ],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(restore.status).toBe(200);
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(created, doneId, {
          viewer: otherViewer,
        }),
      ).autoArchive,
    ).toBe(false);
    // The sweep reads only rows on unarchived roots.
    await expect(sweep()).resolves.toEqual({ archived: 0, scanned: 2 });
    await expect(archivedIds()).resolves.toEqual(
      [oldId, noWorkId, childDoneId].sort(),
    );
  });

  it("archives nothing when a plugin cannot report work", async () => {
    const nowMs = Date.now();
    const conversationId = "local:test:archive-done-plugin-failed";
    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      conversationId,
      nowMs: nowMs - 60_000,
      source: "internal",
    });
    const viewer = await addParticipant({
      conversationId,
      email: "archive-failed@example.com",
      lastMessageAt: new Date(nowMs - 60_000),
    });
    const created = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "work",
            displayName: "Work",
            description: "Failing work test plugin",
          },
          hooks: {
            unfinishedWork: () => {
              throw new Error("provider unavailable");
            },
          },
        }),
      ]),
    });

    const { app } = await authenticatedApi(created.context, viewer.email);
    const response = await app.request(
      "http://localhost/api/conversations/archive",
      {
        body: JSON.stringify({ filter: "done" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(
      archiveConversationsResponseSchema.parse(await response.json()),
    ).toEqual({ conversations: [] });
  });

  it("archives the viewer's done conversations once on request", async () => {
    const nowMs = Date.now();
    const doneId = "local:test:archive-done-now";
    const waitingId = "local:test:archive-done-waiting";
    const optedOutId = "local:test:archive-done-opted-out";
    const unfinishedId = "local:test:archive-done-unfinished";
    const recentId = "local:test:archive-done-recent";
    const ids = [doneId, waitingId, optedOutId, unfinishedId, recentId];
    // Past the default 24-hour wait time.
    const staleMs = nowMs - 25 * 60 * 60 * 1000;
    const activityMsById = (id: string) =>
      id === recentId ? nowMs - 60_000 : staleMs;
    for (const conversationId of ids) {
      await testApp().stores.conversations.recordActivity({
        destination: { platform: "local" as const, conversationId },
        conversationId,
        nowMs: activityMsById(conversationId),
        source: "internal",
      });
    }
    const viewer = await addParticipant({
      conversationId: doneId,
      email: "archive-now@example.com",
      lastMessageAt: new Date(staleMs),
    });
    for (const conversationId of ids.slice(1)) {
      await testApp()
        .sql.db()
        .insert(juniorConversationParticipants)
        .values({
          autoArchive: conversationId === optedOutId ? false : null,
          lastMessageAt: new Date(activityMsById(conversationId)),
          rootConversationId: conversationId,
          userId: viewer.id,
        });
    }
    // An open action item for the viewer keeps the conversation in the feed.
    await insertInboxItem(testApp(), testApp().sql.db(), {
      subject: { id: "archive-done:waiting", kind: "question" },
      owner: { id: waitingId, kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [viewer.id],
      body: "Merge or close the follow-up?",
      conversationIds: [waitingId],
      kind: "action",
      nowMs,
      request: {
        fields: [
          {
            id: "decision",
            kind: "choice",
            label: "Decision",
            options: [{ label: "Merge" }, { label: "Close" }],
          },
        ],
        question: "Merge or close the follow-up?",
      },
      title: "Follow-up",
    });
    // The Turn that asked ended waiting on the answer.
    await setConversationStatus(testApp().sql.db(), [waitingId], {
      status: "needs_input",
    });
    // A Space's Lead is not a feed row, so it stays however long it has
    // been quiet.
    const space = await createSpace(testApp(), {
      creator: viewer,
      instructions: null,
      visibility: "public",
      name: "Follow-ups",
    });
    const lead = await getSpaceRoot(testApp(), space.id);
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ lastActivityAt: new Date(staleMs) })
      .where(eq(juniorConversations.conversationId, lead.conversationId));
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date(staleMs),
        rootConversationId: lead.conversationId,
        userId: viewer.id,
      })
      .onConflictDoUpdate({
        set: { lastMessageAt: new Date(staleMs) },
        target: [
          juniorConversationParticipants.userId,
          juniorConversationParticipants.rootConversationId,
        ],
      });
    // The manual run waits the same time as the scheduled sweep. The recent
    // conversation has no work but had activity a minute ago, so it stays.
    const finishedAt = new Date(staleMs).toISOString();
    const created = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "work",
            displayName: "Work",
            description: "Archive-done work test plugin",
          },
          hooks: {
            unfinishedWork: () => ({
              assignedConversationIds: ids,
              conversationIds: [unfinishedId],
              finishedWorkAtByConversationId: {
                [doneId]: finishedAt,
                [optedOutId]: finishedAt,
                [waitingId]: finishedAt,
              },
            }),
          },
        }),
      ]),
    });

    const { app } = await authenticatedApi(created.context, viewer.email);
    const response = await app.request(
      "http://localhost/api/conversations/archive",
      {
        body: JSON.stringify({ filter: "done" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(response.status).toBe(200);
    expect(
      archiveConversationsResponseSchema.parse(await response.json()),
    ).toEqual({
      conversations: [
        { archivedAt: expect.any(String), conversationId: doneId },
      ],
    });
    // The waiting conversation stays in the feed after it falls out of the
    // newest page, so Needs attention can show it.
    const feed = await readConversationFeedFromSql(created.context, {
      limit: 1,
      viewer,
    });
    expect(
      feed.conversations.map((conversation) => conversation.conversationId),
    ).toEqual([recentId, waitingId]);
    const fullFeed = await readConversationFeedFromSql(created.context, {
      viewer,
    });
    expect(
      fullFeed.conversations
        .map((conversation) => conversation.conversationId)
        .sort(),
    ).toEqual([optedOutId, recentId, unfinishedId, waitingId].sort());
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(created.context, doneId, { viewer }),
      ).archivedAt,
    ).toEqual(expect.any(String));
    const [leadRow] = await created.context.sql
      .db()
      .select({ archivedAt: juniorConversations.archivedAt })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, lead.conversationId));
    expect(leadRow?.archivedAt).toBeNull();
  });

  it("keeps a conversation that waits on a person to finish an authorization", async () => {
    const nowMs = Date.now();
    const hour = 60 * 60 * 1000;
    const connectingId = "local:test:archive-auth-connecting";
    // A person's message in a Thread asked for the connection.
    const childConnectingId = "local:test:archive-auth-child-connecting";
    const connectedId = "local:test:archive-auth-connected";
    const ids = [connectingId, childConnectingId, connectedId];
    for (const conversationId of ids) {
      await testApp().stores.conversations.recordActivity({
        destination: { platform: "local" as const, conversationId },
        conversationId,
        nowMs: nowMs - 3 * hour,
        source: "internal",
      });
    }
    await testApp().stores.conversations.createChild({
      childConversationId: `${childConnectingId}:child`,
      kind: "thread",
      nowMs: nowMs - 3 * hour,
      parentConversationId: childConnectingId,
    });
    const requestedIn = async (conversationId: string, createdAtMs: number) => {
      const authorizationId = `${conversationId}:turn:mcp:linear`;
      await testApp().stores.events.append(conversationId, [
        {
          data: {
            type: "turn_started",
            turnId: `${conversationId}:turn`,
            inputMessageIds: [`${conversationId}:message`],
            surface: "api",
          },
          createdAtMs: createdAtMs - 60_000,
        },
        {
          data: {
            type: "authorization_requested",
            kind: "mcp",
            provider: "linear",
            actorId: "identity:archive-auth",
            authorizationId,
            delivery: "private_link_sent",
          },
          createdAtMs,
        },
      ]);
      return authorizationId;
    };
    await requestedIn(connectingId, nowMs - 3 * hour);
    await requestedIn(`${childConnectingId}:child`, nowMs - 3 * hour);
    const connectedAuthorizationId = await requestedIn(
      connectedId,
      nowMs - 3 * hour,
    );
    await testApp().stores.events.append(connectedId, [
      {
        data: {
          type: "authorization_completed",
          kind: "mcp",
          provider: "linear",
          actorId: "identity:archive-auth",
          authorizationId: connectedAuthorizationId,
        },
        createdAtMs: nowMs - 3 * hour + 60_000,
      },
    ]);
    const viewer = await addParticipant({
      conversationId: connectingId,
      email: "archive-auth@example.com",
      lastMessageAt: new Date(nowMs - 3 * hour),
    });
    for (const conversationId of ids.slice(1)) {
      await testApp()
        .sql.db()
        .insert(juniorConversationParticipants)
        .values({
          lastMessageAt: new Date(nowMs - 3 * hour),
          rootConversationId: conversationId,
          userId: viewer.id,
        });
    }
    await updateUserSettings(testApp(), viewer.id, {
      autoArchiveGraceHours: 1,
    });
    const created = await createTestApp({ dashboard: { disabled: true } });

    const { app } = await authenticatedApi(created.context, viewer.email);
    const response = await app.request(
      "http://localhost/api/conversations/archive",
      {
        body: JSON.stringify({ filter: "done" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(
      archiveConversationsResponseSchema.parse(await response.json())
        .conversations,
    ).toHaveLength(1);
    const remaining = await readConversationFeedFromSql(created.context, {
      viewer,
    });
    expect(
      remaining.conversations
        .map((conversation) => conversation.conversationId)
        .sort(),
    ).toEqual([childConnectingId, connectingId].sort());
  });
  it("keeps a conversation whose tree needs a person", async () => {
    const nowMs = Date.now();
    const hour = 60 * 60 * 1000;
    const quietMs = nowMs - 3 * hour;
    // Each case that needs a person has an otherwise identical twin that
    // does not.
    const childItemId = "local:test:archive-needs-child-item";
    const childItemClosedId = "local:test:archive-needs-child-item-closed";
    const todoId = "local:test:archive-needs-todo";
    const todoDoneId = "local:test:archive-needs-todo-done";
    const childTodoId = "local:test:archive-needs-child-todo";
    const childAgentTodoId = "local:test:archive-needs-child-agent-todo";
    // An unread reply is not a status, so it keeps nothing, like its twin.
    const unreadId = "local:test:archive-needs-unread";
    const readId = "local:test:archive-needs-read";
    // Only an action item that the tree added needs a person. An item that
    // another Conversation added and linked here does not keep the tree.
    const linkedItemId = "local:test:archive-needs-linked-item";
    // A stopped tree counts from its stop, even while held input keeps
    // adding Messages. Its twin stopped inside the grace period.
    const stoppedId = "local:test:archive-stopped";
    const stoppedRecentlyId = "local:test:archive-stopped-recently";
    // A failed Turn waits on a person to try again.
    const failedId = "local:test:archive-needs-failed";
    const ids = [
      childItemId,
      childItemClosedId,
      todoId,
      todoDoneId,
      childTodoId,
      childAgentTodoId,
      unreadId,
      readId,
      linkedItemId,
      stoppedId,
      stoppedRecentlyId,
      failedId,
    ];
    for (const conversationId of ids) {
      await testApp().stores.conversations.recordActivity({
        actor: { platform: "slack", ...SLACK_VIEWER },
        conversationId,
        destination: { platform: "local" as const, conversationId },
        nowMs: quietMs,
        source: "local",
        visibility: "public",
      });
    }
    for (const parentConversationId of [
      childItemId,
      childItemClosedId,
      childTodoId,
      childAgentTodoId,
    ]) {
      await testApp().stores.conversations.createChild({
        childConversationId: `${parentConversationId}:child`,
        kind: "thread",
        nowMs: quietMs,
        parentConversationId,
      });
    }
    // The starter's message made them a participant.
    const viewer = await resolveViewerUser(testApp(), SLACK_VIEWER.email);
    if (!viewer) throw new Error("missing starter viewer");
    await updateUserSettings(testApp(), viewer.id, {
      autoArchiveDefault: true,
      autoArchiveGraceHours: 1,
    });

    await setConversationStatus(testApp().sql.db(), [failedId], {
      status: "failed",
    });
    // A question for Everyone waits on a person too. The Turn that asked
    // it ended waiting on the answer.
    await setConversationStatus(testApp().sql.db(), [`${childItemId}:child`], {
      status: "needs_input",
    });
    for (const conversationId of [childItemId, childItemClosedId]) {
      const item = await insertInboxItem(testApp(), testApp().sql.db(), {
        subject: { id: `archive-needs:${conversationId}`, kind: "question" },
        owner: { id: `${conversationId}:child`, kind: "conversation" },
        assignedToEveryone: true,
        assigneeUserIds: [],
        body: "Ship the release now?",
        conversationIds: [`${conversationId}:child`],
        kind: "action",
        nowMs: quietMs,
        request: REQUEST,
        title: "Release",
      });
      if (conversationId === childItemClosedId) {
        await closeInboxItem(testApp().sql.db(), {
          id: item!.id,
          nowMs: quietMs,
          status: "dismissed",
        });
      }
    }
    await insertInboxItem(testApp(), testApp().sql.db(), {
      subject: { id: "archive-needs:linked", kind: "question" },
      owner: { id: `${childItemId}:child`, kind: "conversation" },
      assignedToEveryone: true,
      assigneeUserIds: [],
      body: "Ship the linked release now?",
      conversationIds: [`${childItemId}:child`, linkedItemId],
      kind: "action",
      nowMs: quietMs,
      request: REQUEST,
      title: "Linked release",
    });
    await stopConversationTree(testApp(), [stoppedId], {
      stoppedAtMs: quietMs,
    });
    await stopConversationTree(testApp(), [stoppedRecentlyId], {
      stoppedAtMs: nowMs,
    });
    for (const conversationId of [stoppedId, stoppedRecentlyId]) {
      const inboundMessageId = `${conversationId}:watch-event`;
      await saveHeldInput(testApp(), conversationId, [
        {
          conversationId,
          createdAtMs: nowMs,
          delivery: "defer",
          inboundMessageId,
          input: {
            authorId: "github",
            authorIdentityId: SYSTEM_IDENTITY_ID,
            metadata: {
              event: {
                eventKey: inboundMessageId,
                eventType: "pull_request.merged",
                identifier: "getsentry/junior#1",
                namespace: "github",
                trustedSummary: "The pull request was merged.",
              },
              kind: "event",
            },
            text: "The pull request was merged.",
          },
          receivedAtMs: nowMs,
          source: "event",
        },
      ]);
    }
    const addTodo = async (
      conversationId: string,
      assignee: { conversationId: string } | { userId: string },
      status: "open" | "in_progress" | "done",
    ) =>
      await changeTodos(testApp(), testApp().sql, {
        change: {
          add: [{ assignee, status, title: "Approve the rollout" }],
          remove: [],
          update: [],
        },
        conversationId,
        nowMs: quietMs,
      });
    await addTodo(todoId, { userId: viewer.id }, "open");
    await addTodo(todoDoneId, { userId: viewer.id }, "done");
    await addTodo(`${childTodoId}:child`, { userId: viewer.id }, "in_progress");
    await addTodo(
      `${childAgentTodoId}:child`,
      { conversationId: `${childAgentTodoId}:child` },
      "open",
    );
    for (const conversationId of [unreadId, readId]) {
      await recordAnswer(testApp(), conversationId, 1, quietMs);
    }

    process.env["JUNIOR_SCHEDULER_SECRET"] = "auto-archive-secret";
    const { app: juniorApp, context: created } = await createTestApp({
      dashboard: { disabled: true },
    });
    const { app } = await authenticatedApi(created, viewer.email);
    const read = await app.request(
      `http://localhost/api/conversations/${readId}/participants/me`,
      {
        body: JSON.stringify({
          lastReadSeq: await lastSeq(created, readId),
        }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      },
    );
    expect(read.status).toBe(200);

    const response = await juniorApp.request(
      `http://localhost${JUNIOR_AUTO_ARCHIVE_ROUTE}`,
      { headers: { authorization: "Bearer auto-archive-secret" } },
    );
    expect(response.status).toBe(200);
    // A tree that needs a person is not a candidate.
    await expect(response.json()).resolves.toEqual({
      archived: 7,
      scanned: 7,
    });
    const archived = await created.sql
      .db()
      .select({ conversationId: juniorConversations.conversationId })
      .from(juniorConversations)
      .where(isNotNull(juniorConversations.archivedAt));
    expect(archived.map((row) => row.conversationId).sort()).toEqual(
      [
        childItemClosedId,
        todoDoneId,
        childAgentTodoId,
        readId,
        unreadId,
        linkedItemId,
        stoppedId,
      ].sort(),
    );
  });
});
