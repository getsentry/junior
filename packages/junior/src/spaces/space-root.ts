import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { User } from "@sentry/junior-plugin-api";
import { throwApiError } from "@/operations/http";
import { requireMemberSpace } from "@/spaces/access";
import { readThreadAccessFromSql } from "@/threads/access";
import type { ThreadsContext } from "@/threads/context";
import { canBecomeSpaceRoot, isSpaceRootThread } from "@/threads/kind-behavior";
import { getSpaceRoot } from "@/threads/sql/spaces";
import type { BaseContext } from "@/base-context";
import { threadKindSql } from "@/threads/sql/thread-row";
import { nextDetailVersion } from "@/db/thread-detail-version";
import { withThreadMutationLock } from "@/threads/sql/store";
import { juniorThreads, juniorSpaces } from "@/db/schema";
import type { SpaceKind } from "./schema/space";

export async function makeSpaceRoot(
  app: Pick<BaseContext, "sql">,
  args: {
    threadId: string;
    creatorUserId: string;
    instructions?: string | null;
    kind?: SpaceKind | undefined;
    name?: string;
  },
): Promise<string | undefined> {
  const executor = app.sql;
  return await withThreadMutationLock(executor, args.threadId, async () => {
    const db = executor.db();
    const id = randomUUID();
    const now = new Date();
    await db.insert(juniorSpaces).values({
      id,
      instructions: args.instructions ?? null,
      createdByUserId: args.creatorUserId,
      createdAt: now,
      updatedAt: now,
    });
    const [root] = await db
      .update(juniorThreads)
      .set({
        spaceId: id,
        ...(args.name ? { title: args.name } : undefined),
        ...(args.kind ? { kind: args.kind } : undefined),
        detailVersion: nextDetailVersion,
      })
      .where(
        and(
          eq(juniorThreads.threadId, args.threadId),
          eq(threadKindSql(juniorThreads), "thread"),
          isNull(juniorThreads.parentThreadId),
          isNull(juniorThreads.spaceId),
          isNull(juniorThreads.archivedAt),
        ),
      )
      .returning({ id: juniorThreads.threadId });
    if (root) return id;
    await db.delete(juniorSpaces).where(eq(juniorSpaces.id, id));
    return undefined;
  });
}

async function removeSpaceFromRoot(
  app: Pick<BaseContext, "sql">,
  args: { threadId: string; spaceId: string },
): Promise<boolean> {
  const executor = app.sql;
  return await withThreadMutationLock(executor, args.threadId, async () => {
    const db = executor.db();
    const [root] = await db
      .update(juniorThreads)
      .set({ spaceId: null, detailVersion: nextDetailVersion })
      .where(
        and(
          eq(juniorThreads.threadId, args.threadId),
          eq(juniorThreads.spaceId, args.spaceId),
        ),
      )
      .returning({ id: juniorThreads.threadId });
    if (!root) return false;
    await db.delete(juniorSpaces).where(eq(juniorSpaces.id, args.spaceId));
    return true;
  });
}

export async function makeThreadSpaceForViewer(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  viewer: User,
  threadId: string,
  body: { name?: string | undefined; instructions?: string | null | undefined },
): Promise<string> {
  const [conversation, access] = await Promise.all([
    app.stores.threads.get({ threadId }),
    readThreadAccessFromSql(app.sql.db(), [threadId], viewer).then((byId) =>
      byId.get(threadId),
    ),
  ]);
  if (!conversation || !access?.isParticipant) {
    throwApiError(404, "Thread not found.");
  }
  if (isSpaceRootThread(conversation) && conversation.spaceId) {
    return conversation.spaceId;
  }
  if (!canBecomeSpaceRoot(conversation)) {
    throwApiError(
      409,
      "Only a top-level conversation that is in no Space can become a Space.",
    );
  }
  if (conversation.archivedAtMs !== undefined) {
    throwApiError(409, "Restore the conversation before you make it a Space.");
  }
  if (!(body.name ?? conversation.title)?.trim()) {
    throwApiError(400, "This conversation has no title. Name the Space.");
  }
  const spaceId = await makeSpaceRoot(app, {
    threadId,
    creatorUserId: viewer.id,
    ...(body.name ? { name: body.name } : undefined),
    ...(body.instructions !== undefined
      ? { instructions: body.instructions }
      : undefined),
  });
  if (!spaceId) throwApiError(409, "It changed. Reload and try again.");
  return spaceId;
}

export async function removeSpaceForViewer(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  viewer: User,
  spaceId: string,
): Promise<string> {
  await requireMemberSpace(app, viewer.id, spaceId);
  const root = await getSpaceRoot(app, spaceId);
  const removed = await removeSpaceFromRoot(app, {
    threadId: root.threadId,
    spaceId,
  });
  if (!removed) throwApiError(409, "It changed. Reload and try again.");
  return root.threadId;
}
