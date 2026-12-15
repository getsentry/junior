import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { threadKindSql } from "@/threads/sql/thread-row";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { withThreadMutationLock } from "@/threads/sql/store";
import { juniorThreads, juniorSpaces } from "@/db/schema";
import type { SpaceKind } from "./schema/space";

export async function makeSpaceRoot(
  app: Pick<AppContext, "sql">,
  args: {
    conversationId: string;
    creatorUserId: string;
    instructions?: string | null;
    kind?: SpaceKind | undefined;
    name?: string;
  },
): Promise<string | undefined> {
  const executor = app.sql;
  return await withThreadMutationLock(
    executor,
    args.conversationId,
    async () => {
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
            eq(juniorThreads.conversationId, args.conversationId),
            eq(threadKindSql(juniorThreads), "thread"),
            isNull(juniorThreads.parentConversationId),
            isNull(juniorThreads.spaceId),
            isNull(juniorThreads.archivedAt),
          ),
        )
        .returning({ id: juniorThreads.conversationId });
      if (root) return id;
      await db.delete(juniorSpaces).where(eq(juniorSpaces.id, id));
      return undefined;
    },
  );
}

export async function removeSpaceFromRoot(
  app: Pick<AppContext, "sql">,
  args: { conversationId: string; spaceId: string },
): Promise<boolean> {
  const executor = app.sql;
  return await withThreadMutationLock(
    executor,
    args.conversationId,
    async () => {
      const db = executor.db();
      const [root] = await db
        .update(juniorThreads)
        .set({ spaceId: null, detailVersion: nextDetailVersion })
        .where(
          and(
            eq(juniorThreads.conversationId, args.conversationId),
            eq(juniorThreads.spaceId, args.spaceId),
          ),
        )
        .returning({ id: juniorThreads.conversationId });
      if (!root) return false;
      await db.delete(juniorSpaces).where(eq(juniorSpaces.id, args.spaceId));
      return true;
    },
  );
}
