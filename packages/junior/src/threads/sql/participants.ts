import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";
import { touchThreadDetail } from "./detail-version";

export async function resolveRootThreadId(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<string> {
  const [row] = await executor
    .db()
    .select({
      rootThreadId: juniorThreads.rootThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row?.rootThreadId ?? threadId;
}

export async function rootThreadArchivedAt(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<Date | null> {
  const rootThreadId = await resolveRootThreadId(executor, threadId);
  const [row] = await executor
    .db()
    .select({ archivedAt: juniorThreads.archivedAt })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, rootThreadId))
    .limit(1);
  return row?.archivedAt ?? null;
}

export async function rootThreadIsArchived(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<boolean> {
  return Boolean(await rootThreadArchivedAt(executor, threadId));
}

export async function recordThreadParticipant(
  executor: JuniorSqlDatabase,
  args: {
    actorIdentityId: string;
    threadId: string;
    atMs: number;
    message?: boolean;
    rejoin?: boolean;
    rejoinLeftBefore?: Date;
  },
): Promise<boolean> {
  const [identity] = await executor
    .db()
    .select({
      kind: juniorIdentities.kind,
      provider: juniorIdentities.provider,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .where(eq(juniorIdentities.id, args.actorIdentityId))
    .limit(1);
  if (!identity?.userId || identity.kind !== "user") {
    return false;
  }

  const rootThreadId = await resolveRootThreadId(executor, args.threadId);
  const at = new Date(args.atMs);
  const set = {
    lastMessageAt: sql`greatest(${juniorThreadParticipants.lastMessageAt}, ${at})`,
    ...(args.rejoin
      ? {
          leftAt: args.rejoinLeftBefore
            ? sql`case when ${juniorThreadParticipants.leftAt} >= ${args.rejoinLeftBefore} then ${juniorThreadParticipants.leftAt} end`
            : null,
        }
      : undefined),
  };
  if (args.message && identity.provider !== "slack") {
    // oxlint-disable-next-line junior/touch-conversation-detail -- callers bump in the same transaction.
    const updated = await executor
      .db()
      .update(juniorThreadParticipants)
      .set(set)
      .where(
        and(
          eq(juniorThreadParticipants.userId, identity.userId),
          eq(juniorThreadParticipants.rootThreadId, rootThreadId),
        ),
      )
      .returning({ userId: juniorThreadParticipants.userId });
    return updated.length > 0;
  }
  // oxlint-disable-next-line junior/touch-conversation-detail -- callers bump in the same transaction.
  await executor
    .db()
    .insert(juniorThreadParticipants)
    .values({
      userId: identity.userId,
      rootThreadId,
      lastMessageAt: at,
    })
    .onConflictDoUpdate({
      target: [
        juniorThreadParticipants.userId,
        juniorThreadParticipants.rootThreadId,
      ],
      set,
    });
  return true;
}

export async function recordStartedThreadParticipants(
  executor: JuniorSqlDatabase,
  args: { identityId: string; userId: string },
): Promise<void> {
  const roots = await executor
    .db()
    .select({
      threadId: juniorThreads.threadId,
      lastActivityAt: juniorThreads.lastActivityAt,
    })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.actorIdentityId, args.identityId),
        isNull(juniorThreads.parentThreadId),
      ),
    );
  if (roots.length === 0) return;
  const added = await executor
    .db()
    .insert(juniorThreadParticipants)
    .values(
      roots.map((root) => ({
        userId: args.userId,
        rootThreadId: root.threadId,
        lastMessageAt: root.lastActivityAt,
      })),
    )
    .onConflictDoNothing()
    .returning({
      rootThreadId: juniorThreadParticipants.rootThreadId,
    });
  await touchThreadDetail(
    executor.db(),
    added.map((row) => row.rootThreadId),
  );
}

export async function rootThreadIdsForParticipant(
  executor: JuniorSqlDatabase,
  args: {
    rootThreadIds: readonly string[];
    userId: string;
  },
): Promise<Set<string>> {
  if (args.rootThreadIds.length === 0) {
    return new Set();
  }
  const rows = await executor
    .db()
    .select({
      rootThreadId: juniorThreadParticipants.rootThreadId,
    })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.userId, args.userId),
        inArray(juniorThreadParticipants.rootThreadId, [...args.rootThreadIds]),
      ),
    );
  return new Set(rows.map((row) => row.rootThreadId));
}
