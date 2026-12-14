import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readThreadDetail } from "@/threads/detail";
import { readThreadFeed, readThreadFeedFromSql } from "@/threads/list";
import type { JuniorApiEnv } from "@/api/route";
import {
  apiErrorSchema,
  archiveThreadsResponseSchema,
  threadDetailReportSchema,
} from "@/api/schema";
import { webActorFromUser } from "@/threads/web-input";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
import { and, eq, isNotNull } from "drizzle-orm";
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

async function addParticipant(args: {
  conversationId: string;
  email: string;
  lastMessageAt: Date;
}) {
  const viewer = await resolveViewerUser(testApp(), args.email);
  if (!viewer) throw new Error(`missing viewer for ${args.email}`);
  await testApp().sql.db().insert(juniorThreadParticipants).values({
    lastMessageAt: args.lastMessageAt,
    rootConversationId: args.conversationId,
    userId: viewer.id,
  });
  return viewer;
}

async function archivedAtOf(response: Response): Promise<string | null> {
  const [row] = archiveThreadsResponseSchema.parse(
    await response.json(),
  ).threads;
  if (!row) throw new Error("The archive changed no conversation.");
  return row.archivedAt;
}

describe("conversation archive API", () => {
  it("archives a conversation for everyone and exposes archivedAt on detail", async () => {
    const conversationId = "local:test:archive-route";
    const lastSeenAt = "1970-01-01T00:00:01.000Z";
    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      conversationId,
      nowMs: Date.parse(lastSeenAt),
      source: "internal",
      title: "Archive route",
    });
    const viewer = await addParticipant({
      conversationId,
      email: "viewer@example.com",
      lastMessageAt: new Date(lastSeenAt),
    });
    const otherViewer = await addParticipant({
      conversationId,
      email: "other@example.com",
      lastMessageAt: new Date(lastSeenAt),
    });
    const { app } = await authenticatedApi(viewer.email);

    const archive = await app.request("http://localhost/api/threads/archive", {
      body: JSON.stringify({
        archived: true,
        threads: [{ threadId: conversationId, lastSeenAt }],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(archive.status).toBe(200);
    expect(archiveThreadsResponseSchema.parse(await archive.json())).toEqual({
      threads: [{ archivedAt: expect.any(String), threadId: conversationId }],
    });
    for (const feedViewer of [viewer, otherViewer]) {
      await expect(
        readThreadFeed(testApp(), { viewer: feedViewer }),
      ).resolves.toMatchObject({ threads: [] });
      expect(
        threadDetailReportSchema.parse(
          await readThreadDetail(testApp(), conversationId, {
            viewer: feedViewer,
          }),
        ).archivedAt,
      ).toEqual(expect.any(String));
    }

    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      conversationId,
      nowMs: Date.parse(lastSeenAt) + 1_000,
      source: "internal",
    });
    const restore = await app.request("http://localhost/api/threads/archive", {
      body: JSON.stringify({
        archived: false,
        threads: [{ threadId: conversationId, lastSeenAt }],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(restore.status).toBe(200);
    expect(archiveThreadsResponseSchema.parse(await restore.json())).toEqual({
      threads: [{ archivedAt: null, threadId: conversationId }],
    });
    await expect(
      readThreadFeed(testApp(), { viewer: otherViewer }),
    ).resolves.toMatchObject({
      threads: [expect.objectContaining({ threadId: conversationId })],
    });
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), conversationId, {
          viewer,
        }),
      ).archivedAt,
    ).toBeNull();
  });

  it("archives a Conversation and its children for everyone", async () => {
    const rootId = "local:test:thread-archive-root";
    const threadId = "agent:thread-archive-thread";
    const taskId = "agent:thread-archive-task";
    const taskThreadId = "agent:thread-archive-task-thread";
    const taskThreadTaskId = "agent:thread-archive-task-thread-task";
    const taskChain = Array.from(
      { length: 12 },
      (_, index) => `agent:thread-archive-task-${index}`,
    );
    const deepTaskId = taskChain.at(-1)!;
    const lastSeenAt = "1970-01-01T00:00:01.000Z";
    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId: rootId },
      conversationId: rootId,
      nowMs: Date.parse(lastSeenAt),
      source: "internal",
      title: "Thread archive",
    });
    for (const [childConversationId, parentConversationId, kind, nowMs] of [
      [threadId, rootId, "thread", 2_000],
      [taskId, rootId, "task", 3_000],
      ...taskChain.map(
        (id, index) =>
          [id, taskChain[index - 1] ?? taskId, "task", 3_000] as const,
      ),
      [taskThreadId, deepTaskId, "thread", 4_000],
      [taskThreadTaskId, taskThreadId, "task", 4_000],
    ] as const) {
      await testApp().stores.conversations.createChild({
        childConversationId,
        kind,
        nowMs,
        parentConversationId,
      });
    }
    const viewer = await addParticipant({
      conversationId: rootId,
      email: "thread-viewer@example.com",
      lastMessageAt: new Date(lastSeenAt),
    });
    const otherViewer = await addParticipant({
      conversationId: rootId,
      email: "thread-other@example.com",
      lastMessageAt: new Date(lastSeenAt),
    });
    const { app } = await authenticatedApi(viewer.email);
    const archive = (
      conversationId: string,
      archived: boolean,
      at: string,
      applyToChildren?: boolean,
    ) =>
      app.request("http://localhost/api/threads/archive", {
        body: JSON.stringify({
          applyToChildren,
          archived,
          threads: [{ threadId: conversationId, lastSeenAt: at }],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
    const feedThreads = async (feedViewer: typeof viewer) =>
      (await readThreadFeed(testApp(), { viewer: feedViewer })).threads.map(
        (conversation) => ({
          conversationId: conversation.threadId,
          threads: conversation.threads?.map((thread) => ({
            conversationId: thread.threadId,
            kind: thread.kind,
            parentConversationId: thread.parentThreadId,
            archivedAt: thread.archivedAt,
          })),
        }),
      );

    const visibleThreads = [
      {
        conversationId: taskThreadId,
        kind: "thread",
        parentConversationId: deepTaskId,
        archivedAt: null,
      },
      {
        conversationId: threadId,
        kind: "thread",
        parentConversationId: rootId,
        archivedAt: null,
      },
    ];
    await expect(feedThreads(viewer)).resolves.toEqual([
      { conversationId: rootId, threads: visibleThreads },
    ]);

    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ title: "Thread secret plan" })
      .where(eq(juniorThreads.conversationId, threadId));
    const outsider = await resolveViewerUser(
      testApp(),
      "thread-outsider@example.com",
    );
    if (!outsider) throw new Error("missing outsider viewer");
    const feedTitles = async (
      options: Parameters<typeof readThreadFeedFromSql>[1],
    ) =>
      (await readThreadFeedFromSql(testApp(), options)).threads.map(
        (conversation) => ({
          displayTitle: conversation.displayTitle,
          threads: conversation.threads?.map((thread) => thread.displayTitle),
        }),
      );
    await expect(feedTitles({ viewer })).resolves.toEqual([
      {
        displayTitle: "Thread archive",
        threads: [expect.any(String), "Thread secret plan"],
      },
    ]);
    await expect(feedTitles({ viewer: outsider })).resolves.toEqual([]);
    await expect(feedTitles({ actorEmail: viewer.email })).resolves.toEqual([
      {
        displayTitle: "Private Thread",
        threads: ["Private Thread", "Private Thread"],
      },
    ]);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          viewer: outsider,
        }),
      ).displayTitle,
    ).toBe("Private Thread");

    const lastSeen = async (conversationId: string) =>
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), conversationId, {
          viewer,
        }),
      ).lastSeenAt;
    const readChildRows = () =>
      testApp()
        .sql.db()
        .select({
          archivedAt: juniorThreads.archivedAt,
          conversationId: juniorThreads.conversationId,
          detailVersion: juniorThreads.detailVersion,
        })
        .from(juniorThreads)
        .where(
          and(
            eq(juniorThreads.rootConversationId, rootId),
            isNotNull(juniorThreads.parentConversationId),
          ),
        )
        .orderBy(juniorThreads.conversationId);
    const archivedChildIds = async () =>
      (await readChildRows())
        .filter((row) => row.archivedAt)
        .map((row) => row.conversationId)
        .sort();
    const taskSubtree = [
      taskId,
      ...taskChain,
      taskThreadId,
      taskThreadTaskId,
    ].sort();

    expect((await archive(threadId, true, lastSeenAt)).status).toBe(409);
    const refusedTask = await archive(taskId, true, await lastSeen(taskId));
    expect(refusedTask.status).toBe(409);
    await expect(refusedTask.json()).resolves.toEqual({
      error:
        "14 child conversations are not archived. Pass applyToChildren to archive them too.",
    });
    await expect(archivedChildIds()).resolves.toEqual([]);

    const archivedThread = await archive(
      threadId,
      true,
      await lastSeen(threadId),
    );
    expect(archivedThread.status).toBe(200);
    const threadArchivedAt = await archivedAtOf(archivedThread);
    expect(threadArchivedAt).toEqual(expect.any(String));
    for (const feedViewer of [viewer, otherViewer]) {
      await expect(feedThreads(feedViewer)).resolves.toEqual([
        { conversationId: rootId, threads: [visibleThreads[0]] },
      ]);
    }
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          viewer: otherViewer,
        }),
      ),
    ).toMatchObject({
      archivedAt: threadArchivedAt,
      kind: "thread",
      parentThreadId: rootId,
    });

    const archivedLeaf = await archive(
      taskThreadTaskId,
      true,
      await lastSeen(taskThreadTaskId),
    );
    expect(archivedLeaf.status).toBe(200);
    const leafArchivedAt = await archivedAtOf(archivedLeaf);
    const leafArchiveTime = async () =>
      (await readChildRows())
        .find((row) => row.conversationId === taskThreadTaskId)
        ?.archivedAt?.toISOString();
    const archivedTask = await archive(
      taskId,
      true,
      await lastSeen(taskId),
      true,
    );
    expect(archivedTask.status).toBe(200);
    const taskArchivedAt = await archivedAtOf(archivedTask);
    await expect(archivedChildIds()).resolves.toEqual(
      [threadId, ...taskSubtree].sort(),
    );
    const subtreeTimes = new Set(
      (await readChildRows())
        .filter(
          (row) =>
            taskSubtree.includes(row.conversationId) &&
            row.conversationId !== taskThreadTaskId,
        )
        .map((row) => row.archivedAt?.toISOString()),
    );
    expect([...subtreeTimes]).toEqual([taskArchivedAt]);
    await expect(leafArchiveTime()).resolves.toBe(leafArchivedAt);
    for (const feedViewer of [viewer, otherViewer]) {
      await expect(feedThreads(feedViewer)).resolves.toEqual([
        { conversationId: rootId, threads: undefined },
      ]);
    }

    const refusedRestore = await archive(deepTaskId, false, lastSeenAt);
    expect(refusedRestore.status).toBe(409);
    await expect(refusedRestore.json()).resolves.toEqual({
      error: `Conversation ${taskId} above this one is archived. Restore it first.`,
    });
    expect((await archive(taskId, false, lastSeenAt)).status).toBe(200);
    await expect(archivedChildIds()).resolves.toEqual(
      [threadId, ...taskSubtree.filter((id) => id !== taskId)].sort(),
    );
    await expect(feedThreads(viewer)).resolves.toEqual([
      { conversationId: rootId, threads: undefined },
    ]);
    expect((await archive(taskChain[0]!, false, lastSeenAt, true)).status).toBe(
      200,
    );
    await expect(archivedChildIds()).resolves.toEqual(
      [threadId, taskThreadTaskId].sort(),
    );
    await expect(leafArchiveTime()).resolves.toBe(leafArchivedAt);
    await expect(feedThreads(viewer)).resolves.toEqual([
      { conversationId: rootId, threads: [visibleThreads[0]] },
    ]);

    const refusedRoot = await archive(rootId, true, lastSeenAt);
    expect(refusedRoot.status).toBe(409);
    await expect(refusedRoot.json()).resolves.toEqual({
      error:
        "14 child conversations are not archived. Pass applyToChildren to archive them too.",
    });
    expect((await archive(rootId, true, lastSeenAt, true)).status).toBe(200);
    for (const feedViewer of [viewer, otherViewer]) {
      await expect(feedThreads(feedViewer)).resolves.toEqual([]);
    }
    expect((await archive(rootId, false, lastSeenAt, true)).status).toBe(200);
    await expect(archivedChildIds()).resolves.toEqual(
      [threadId, taskThreadTaskId].sort(),
    );
    for (const feedViewer of [viewer, otherViewer]) {
      await expect(feedThreads(feedViewer)).resolves.toEqual([
        { conversationId: rootId, threads: [visibleThreads[0]] },
      ]);
    }

    const startTurn = (
      conversationId: string,
      messageId: string,
      message: {
        authorIdentityId?: string | undefined;
        meta?: Record<string, unknown>;
        text: string;
      },
      createdAtMs: number,
    ) =>
      testApp().stores.events.append(conversationId, [
        {
          createdAtMs,
          data: { ...message, messageId, role: "user", type: "message" },
          idempotencyKey: `message:${messageId}`,
        },
        {
          createdAtMs,
          data: {
            inputMessageIds: [messageId],
            surface: "api",
            turnId: `${messageId}:turn`,
            type: "turn_started",
          },
          idempotencyKey: `turn:${messageId}:started`,
        },
      ]);
    expect((await archive(rootId, true, lastSeenAt, true)).status).toBe(200);
    const archivedTree = [threadId, ...taskSubtree].sort();
    await expect(archivedChildIds()).resolves.toEqual(archivedTree);

    await startTurn(
      taskThreadId,
      "thread-archive-invocation",
      { meta: { agentInvocationId: "invocation-1" }, text: "Keep going." },
      5_000,
    );
    await expect(archivedChildIds()).resolves.toEqual(archivedTree);
    await expect(feedThreads(viewer)).resolves.toEqual([]);

    await startTurn(
      taskThreadId,
      "thread-archive-message",
      {
        authorIdentityId: await resolveActorIdentityId(
          testApp(),
          testApp().sql,
          webActorFromUser(otherViewer),
        ),
        text: "picking this back up",
      },
      6_000,
    );
    await expect(archivedChildIds()).resolves.toEqual(
      [threadId, taskThreadTaskId].sort(),
    );
    for (const feedViewer of [viewer, otherViewer]) {
      await expect(feedThreads(feedViewer)).resolves.toEqual([
        { conversationId: rootId, threads: [visibleThreads[0]] },
      ]);
    }

    const lateTaskId = "agent:thread-archive-late-task";
    await testApp().stores.conversations.createChild({
      childConversationId: lateTaskId,
      kind: "task",
      nowMs: 7_000,
      parentConversationId: rootId,
    });
    expect(
      (await archive(lateTaskId, true, await lastSeen(lateTaskId))).status,
    ).toBe(200);
    await testApp().stores.conversations.createChild({
      childConversationId: "agent:thread-archive-late-thread",
      kind: "thread",
      nowMs: 8_000,
      parentConversationId: lateTaskId,
    });
    await expect(feedThreads(viewer)).resolves.toEqual([
      { conversationId: rootId, threads: [visibleThreads[0]] },
    ]);
  });

  it("makes a root Actor a Participant when their Identity gets its User later", async () => {
    const conversationId = "local:test:archive-root-actor";
    const lastSeenAt = "1970-01-01T00:00:02.000Z";
    const email = "root-actor@example.com";
    const slackActor = {
      platform: "slack" as const,
      slackUserId: "UROOT",
      teamId: "T1",
    };
    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      actor: slackActor,
      conversationId,
      nowMs: Date.parse(lastSeenAt),
      source: "slack",
      title: "Root actor archive",
    });
    await testApp().stores.conversations.recordActivity({
      destination: {
        platform: "local" as const,
        conversationId: "local:test:archive-root-actor-later",
      },
      actor: { ...slackActor, email },
      conversationId: "local:test:archive-root-actor-later",
      nowMs: Date.parse(lastSeenAt),
      source: "slack",
      title: "Later root",
    });

    const viewer = (await resolveViewerUser(testApp(), email))!;
    const { app } = await authenticatedApi(email);
    const archive = await app.request("http://localhost/api/threads/archive", {
      body: JSON.stringify({
        archived: true,
        threads: [{ threadId: conversationId, lastSeenAt }],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(archive.status).toBe(200);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), conversationId, {
          viewer,
        }),
      ).archivedAt,
    ).toEqual(expect.any(String));
  });

  it("requires a viewer and rejects stale activity", async () => {
    const conversationId = "local:test:archive-conflict";
    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      conversationId,
      nowMs: 1_000,
      source: "internal",
    });
    await addParticipant({
      conversationId,
      email: "viewer@example.com",
      lastMessageAt: new Date(1_000),
    });

    const unauthenticated = await createJuniorApi({
      app: testApp(),
    }).request("http://localhost/api/threads/archive", {
      body: JSON.stringify({
        archived: true,
        threads: [
          { threadId: conversationId, lastSeenAt: "1970-01-01T00:00:01.000Z" },
        ],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(unauthenticated.status).toBe(401);

    const { app } = await authenticatedApi("viewer@example.com");
    const stale = await app.request("http://localhost/api/threads/archive", {
      body: JSON.stringify({
        archived: true,
        threads: [
          { threadId: conversationId, lastSeenAt: "1970-01-01T00:00:00.999Z" },
        ],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(stale.status).toBe(409);
    expect(apiErrorSchema.parse(await stale.json())).toEqual({
      error: "Conversation received new activity.",
    });
  });
});
