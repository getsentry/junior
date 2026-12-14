import type { User } from "@sentry/junior-plugin-api";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { stopThread } from "@/threads/stop";
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  threadAncestors,
  threadDescendants,
  readThreadTrees,
  setArchivedAt,
} from "@/threads/sql/thread-tree";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
import { throwApiError } from "@/api/http";
import type * as z from "zod";
import type {
  ArchiveThreadsResponse,
  archiveThreadsBodySchema,
} from "./schema/archive";
import { readThreadAccessFromSql } from "./access";
import { archiveViewerDoneThreads } from "./auto-archive";
import { markThreadRead } from "./read-position";

type ArchiveResult =
  | { status: "conflict" | "missing" }
  | { archivedAncestorId: string; status: "archived_ancestor" }
  | { status: "unarchived_children"; unarchivedChildCount: number }
  | { archivedAt: string; status: "archived" }
  | { status: "restored" };

export async function setThreadArchive(
  app: Pick<AppContext, "sql">,
  args: { applyToChildren: boolean; conversationId: string } & (
    | { archived: true; lastSeenAt?: string }
    | { archived: false; userId: string }
  ),
): Promise<ArchiveResult> {
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    const [target] = await db
      .select({
        archivedAt: juniorThreads.archivedAt,
        lastActivityAt: juniorThreads.lastActivityAt,
        rootConversationId: juniorThreads.rootConversationId,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, args.conversationId))
      .limit(1)
      .for("update");
    if (!target) return { status: "missing" as const };
    const rootThreadId = target.rootConversationId ?? args.conversationId;
    const tree = await readThreadTrees(db, [rootThreadId]);
    const descendants = threadDescendants(tree, args.conversationId);
    if (args.archived) {
      if (
        !target.archivedAt &&
        args.lastSeenAt !== undefined &&
        target.lastActivityAt.getTime() !== Date.parse(args.lastSeenAt)
      ) {
        return { status: "conflict" as const };
      }
      const unarchived = descendants.filter((node) => !node.archivedAt);
      if (unarchived.length > 0 && !args.applyToChildren) {
        return {
          status: "unarchived_children" as const,
          unarchivedChildCount: unarchived.length,
        };
      }
      const archivedAt = target.archivedAt ?? new Date();
      await setArchivedAt(
        db,
        [
          ...(target.archivedAt ? [] : [args.conversationId]),
          ...unarchived.map((node) => node.conversationId),
        ],
        archivedAt,
      );
      return {
        archivedAt: archivedAt.toISOString(),
        status: "archived" as const,
      };
    }
    const archivedAncestor = threadAncestors(tree, args.conversationId)
      .filter((node) => node.archivedAt)
      .at(-1);
    if (archivedAncestor) {
      return {
        archivedAncestorId: archivedAncestor.conversationId,
        status: "archived_ancestor" as const,
      };
    }
    const archivedAt = tree.get(args.conversationId)?.archivedAt?.getTime();
    await setArchivedAt(
      db,
      [
        args.conversationId,
        ...(args.applyToChildren && archivedAt !== undefined
          ? descendants
              .filter((node) => node.archivedAt?.getTime() === archivedAt)
              .map((node) => node.conversationId)
          : []),
      ],
      null,
    );
    if (args.conversationId === rootThreadId) {
      // oxlint-disable-next-line junior/touch-conversation-detail -- the detail ETag reads the auto-archive choice on each request.
      await db
        .insert(juniorThreadParticipants)
        .values({
          autoArchive: false,
          lastMessageAt: target.lastActivityAt,
          rootConversationId: rootThreadId,
          userId: args.userId,
        })
        .onConflictDoUpdate({
          target: [
            juniorThreadParticipants.userId,
            juniorThreadParticipants.rootConversationId,
          ],
          set: { autoArchive: false, leftAt: null },
        });
    }
    return { status: "restored" as const };
  });
}

export async function stopArchivedWork(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  threadId: string,
  queue: ThreadWorkQueue,
): Promise<void> {
  const db = app.sql.db();
  const [target] = await db
    .select({ rootConversationId: juniorThreads.rootConversationId })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, threadId))
    .limit(1);
  if (!target) return;
  const tree = await readThreadTrees(db, [
    target.rootConversationId ?? threadId,
  ]);
  const archivedIds = [
    tree.get(threadId),
    ...threadDescendants(tree, threadId),
  ].flatMap((node) => (node?.archivedAt ? [node.conversationId] : []));
  if (archivedIds.length === 0) return;
  const stops = await db
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        inArray(juniorThreads.conversationId, archivedIds),
        or(
          eq(juniorThreads.conversationId, threadId),
          isNull(juniorThreads.agentConfig),
        ),
      ),
    );
  await mapBounded(stops, ({ conversationId }) =>
    stopThread(app, {
      conversationId,
      queue,
      sentAtMs: tree.get(conversationId)?.archivedAt?.getTime(),
    }),
  );
}

type ArchiveApp = Pick<
  AppContext,
  | "attachmentStorage"
  | "catalog"
  | "config"
  | "conversationTitles"
  | "gatewayProviderCopies"
  | "plugins"
  | "queue"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

async function archiveThread(
  app: ArchiveApp,
  viewer: User,
  threadId: string,
  body: { applyToChildren: boolean; archived: boolean; lastSeenAt: string },
  services: { queue: ThreadWorkQueue },
): Promise<{ archivedAt: string | null }> {
  const db = app.sql.db();
  const access = await readThreadAccessFromSql(db, [threadId], viewer);
  if (!access.get(threadId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const { applyToChildren } = body;
  const result = await setThreadArchive(
    app,
    body.archived
      ? {
          applyToChildren,
          archived: true,
          conversationId: threadId,
          lastSeenAt: body.lastSeenAt,
        }
      : {
          applyToChildren,
          archived: false,
          conversationId: threadId,
          userId: viewer.id,
        },
  );
  switch (result.status) {
    case "archived":
      await stopArchivedWork(app, threadId, services.queue);
      await markThreadRead(db, viewer, threadId, {
        lastReadSeq: Number.MAX_SAFE_INTEGER,
      });
      return { archivedAt: result.archivedAt };
    case "restored":
      return { archivedAt: null };
    case "missing":
      throwApiError(404, "Conversation not found.");
    case "conflict":
      throwApiError(409, "Conversation received new activity.");
    case "unarchived_children":
      throwApiError(
        409,
        result.unarchivedChildCount === 1
          ? "1 child conversation is not archived. Pass applyToChildren to archive it too."
          : `${result.unarchivedChildCount} child conversations are not archived. Pass applyToChildren to archive them too.`,
      );
    case "archived_ancestor":
      throwApiError(
        409,
        `Conversation ${result.archivedAncestorId} above this one is archived. Restore it first.`,
      );
  }
}

export async function archiveThreads(
  app: ArchiveApp,
  viewer: User,
  body: z.output<typeof archiveThreadsBodySchema>,
  services: { queue: ThreadWorkQueue },
): Promise<ArchiveThreadsResponse> {
  if (body.filter === "done") {
    return await archiveViewerDoneThreads(app, viewer);
  }
  const threads: ArchiveThreadsResponse["threads"] = [];
  for (const { threadId: conversationId, lastSeenAt } of body.threads ?? []) {
    // oxlint-disable-next-line no-await-in-loop -- Conversations change in order, so a failure leaves the ones before it changed.
    const { archivedAt } = await archiveThread(
      app,
      viewer,
      conversationId,
      {
        applyToChildren: body.applyToChildren ?? false,
        archived: body.archived,
        lastSeenAt,
      },
      services,
    );
    threads.push({ threadId: conversationId, archivedAt });
  }
  return { threads };
}
