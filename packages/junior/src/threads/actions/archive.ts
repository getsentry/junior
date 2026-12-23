import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { User } from "@sentry/junior-plugin-api";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { stopThread } from "@/threads/actions/stop";
import { mapBounded } from "@/fan-out";
import {
  threadAncestors,
  threadDescendants,
  readThreadTrees,
  setArchivedAt,
} from "@/threads/sql/thread-tree";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
import { throwApiError } from "@/operations/http";
import type * as z from "zod";
import type {
  ArchiveThreadsResponse,
  archiveThreadsBodySchema,
} from "@/threads/schema/archive";
import { readThreadAccessFromSql } from "@/threads/access";
import { archiveViewerDoneThreads } from "@/threads/auto-archive";
import { markThreadRead } from "@/threads/actions/read";

type ArchiveResult =
  | { status: "conflict" | "missing" }
  | { archivedAncestorId: string; status: "archived_ancestor" }
  | { status: "unarchived_children"; unarchivedChildCount: number }
  | { archivedAt: string; status: "archived" }
  | { status: "restored" };

export async function setThreadArchive(
  app: Pick<BaseContext, "sql">,
  args: { applyToChildren: boolean; threadId: string } & (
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
        rootThreadId: juniorThreads.rootThreadId,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, args.threadId))
      .limit(1)
      .for("update");
    if (!target) return { status: "missing" as const };
    const rootThreadId = target.rootThreadId ?? args.threadId;
    const tree = await readThreadTrees(db, [rootThreadId]);
    const descendants = threadDescendants(tree, args.threadId);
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
          ...(target.archivedAt ? [] : [args.threadId]),
          ...unarchived.map((node) => node.threadId),
        ],
        archivedAt,
      );
      return {
        archivedAt: archivedAt.toISOString(),
        status: "archived" as const,
      };
    }
    const archivedAncestor = threadAncestors(tree, args.threadId)
      .filter((node) => node.archivedAt)
      .at(-1);
    if (archivedAncestor) {
      return {
        archivedAncestorId: archivedAncestor.threadId,
        status: "archived_ancestor" as const,
      };
    }
    const archivedAt = tree.get(args.threadId)?.archivedAt?.getTime();
    await setArchivedAt(
      db,
      [
        args.threadId,
        ...(args.applyToChildren && archivedAt !== undefined
          ? descendants
              .filter((node) => node.archivedAt?.getTime() === archivedAt)
              .map((node) => node.threadId)
          : []),
      ],
      null,
    );
    if (args.threadId === rootThreadId) {
      // oxlint-disable-next-line junior/touch-conversation-detail -- the detail ETag reads the auto-archive choice on each request.
      await db
        .insert(juniorThreadParticipants)
        .values({
          autoArchive: false,
          lastMessageAt: target.lastActivityAt,
          rootThreadId,
          userId: args.userId,
        })
        .onConflictDoUpdate({
          target: [
            juniorThreadParticipants.userId,
            juniorThreadParticipants.rootThreadId,
          ],
          set: { autoArchive: false, leftAt: null },
        });
    }
    return { status: "restored" as const };
  });
}

export async function stopArchivedWork(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  const [target] = await db
    .select({ rootThreadId: juniorThreads.rootThreadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  if (!target) return;
  const tree = await readThreadTrees(db, [target.rootThreadId ?? threadId]);
  const archivedIds = [
    tree.get(threadId),
    ...threadDescendants(tree, threadId),
  ].flatMap((node) => (node?.archivedAt ? [node.threadId] : []));
  if (archivedIds.length === 0) return;
  const stops = await db
    .select({ threadId: juniorThreads.threadId })
    .from(juniorThreads)
    .where(
      and(
        inArray(juniorThreads.threadId, archivedIds),
        or(
          eq(juniorThreads.threadId, threadId),
          isNull(juniorThreads.agentConfig),
        ),
      ),
    );
  await mapBounded(stops, ({ threadId }) =>
    stopThread(app, {
      threadId,
      sentAtMs: tree.get(threadId)?.archivedAt?.getTime(),
    }),
  );
}

type ArchiveApp = Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
  ThreadsContext &
  Pick<PluginsContext, "pluginServices" | "catalog" | "plugins"> &
  Pick<AttachmentsContext, "attachmentStorage"> &
  GatewayProvidersContext &
  CoreHooksContext;

async function archiveThread(
  app: ArchiveApp,
  viewer: User,
  threadId: string,
  body: { applyToChildren: boolean; archived: boolean; lastSeenAt: string },
): Promise<{ archivedAt: string | null }> {
  const db = app.sql.db();
  const access = await readThreadAccessFromSql(db, [threadId], viewer);
  if (!access.get(threadId)?.isParticipant) {
    throwApiError(404, "Thread not found.");
  }
  const { applyToChildren } = body;
  const result = await setThreadArchive(
    app,
    body.archived
      ? {
          applyToChildren,
          archived: true,
          threadId,
          lastSeenAt: body.lastSeenAt,
        }
      : {
          applyToChildren,
          archived: false,
          threadId,
          userId: viewer.id,
        },
  );
  switch (result.status) {
    case "archived":
      await stopArchivedWork(app, threadId);
      await markThreadRead(app, viewer, threadId, {
        lastReadSeq: Number.MAX_SAFE_INTEGER,
      });
      return { archivedAt: result.archivedAt };
    case "restored":
      return { archivedAt: null };
    case "missing":
      throwApiError(404, "Thread not found.");
    case "conflict":
      throwApiError(409, "Thread received new activity.");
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
        `Thread ${result.archivedAncestorId} above this one is archived. Restore it first.`,
      );
  }
}

export async function archiveThreads(
  app: ArchiveApp,
  viewer: User,
  body: z.output<typeof archiveThreadsBodySchema>,
): Promise<ArchiveThreadsResponse> {
  if (body.filter === "done") {
    return await archiveViewerDoneThreads(app, viewer);
  }
  const threads: ArchiveThreadsResponse["threads"] = [];
  for (const { threadId, lastSeenAt } of body.threads ?? []) {
    // oxlint-disable-next-line no-await-in-loop -- Threads change in order, so a failure leaves the ones before it changed.
    const { archivedAt } = await archiveThread(app, viewer, threadId, {
      applyToChildren: body.applyToChildren ?? false,
      archived: body.archived,
      lastSeenAt,
    });
    threads.push({ threadId, archivedAt });
  }
  return { threads };
}
