import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";
import { touchThreadDetail } from "./detail-version";

/** Resolve the root conversation id that owns personal-feed membership. */
export async function resolveRootThreadId(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<string> {
  const [row] = await executor
    .db()
    .select({
      rootConversationId: juniorThreads.rootConversationId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  return row?.rootConversationId ?? conversationId;
}

/** True when the root of this conversation is archived. */
export async function rootThreadIsArchived(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<boolean> {
  const rootConversationId = await resolveRootThreadId(
    executor,
    conversationId,
  );
  const [row] = await executor
    .db()
    .select({ archivedAt: juniorThreads.archivedAt })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, rootConversationId))
    .limit(1);
  return Boolean(row?.archivedAt);
}

/**
 * Upsert one linked user as a participant on a root conversation, and
 * return whether they are one now. No-ops and returns false when the
 * identity is missing, unlinked, or not a user. `rejoin` ends a Leave:
 * the user addressed Junior again. With `message`, only a Slack
 * author is added: on the web and other surfaces a person joins explicitly,
 * so their Message only updates a row that they already have.
 */
export async function recordThreadParticipant(
  executor: JuniorSqlDatabase,
  args: {
    actorIdentityId: string;
    conversationId: string;
    atMs: number;
    message?: boolean;
    rejoin?: boolean;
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

  const rootConversationId = await resolveRootThreadId(
    executor,
    args.conversationId,
  );
  const at = new Date(args.atMs);
  const set = {
    lastMessageAt: sql`greatest(${juniorThreadParticipants.lastMessageAt}, ${at})`,
    ...(args.rejoin ? { leftAt: null } : undefined),
  };
  // Each caller bumps the Conversation in the same transaction: event appends
  // carry the touch, and the root upsert sets `detailVersion`. The root needs
  // no bump, because its detail version sums its subtree.
  if (args.message && identity.provider !== "slack") {
    // oxlint-disable-next-line junior/touch-conversation-detail -- callers bump in the same transaction.
    const updated = await executor
      .db()
      .update(juniorThreadParticipants)
      .set(set)
      .where(
        and(
          eq(juniorThreadParticipants.userId, identity.userId),
          eq(juniorThreadParticipants.rootConversationId, rootConversationId),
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
      rootConversationId,
      lastMessageAt: at,
    })
    .onConflictDoUpdate({
      target: [
        juniorThreadParticipants.userId,
        juniorThreadParticipants.rootConversationId,
      ],
      set,
    });
  return true;
}

/**
 * Add a User as a Participant of each root that their Identity started,
 * when that Identity gets its User after the roots exist. The root write
 * adds a Participant only for an Identity that already has a User.
 */
export async function recordStartedThreadParticipants(
  executor: JuniorSqlDatabase,
  args: { identityId: string; userId: string },
): Promise<void> {
  const roots = await executor
    .db()
    .select({
      conversationId: juniorThreads.conversationId,
      lastActivityAt: juniorThreads.lastActivityAt,
    })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.actorIdentityId, args.identityId),
        isNull(juniorThreads.parentConversationId),
      ),
    );
  if (roots.length === 0) return;
  const added = await executor
    .db()
    .insert(juniorThreadParticipants)
    .values(
      roots.map((root) => ({
        userId: args.userId,
        rootConversationId: root.conversationId,
        lastMessageAt: root.lastActivityAt,
      })),
    )
    .onConflictDoNothing()
    .returning({
      rootConversationId: juniorThreadParticipants.rootConversationId,
    });
  await touchThreadDetail(
    executor.db(),
    added.map((row) => row.rootConversationId),
  );
}

/** Find which of the supplied root conversations include the linked user. */
export async function rootThreadIdsForParticipant(
  executor: JuniorSqlDatabase,
  args: {
    rootConversationIds: readonly string[];
    userId: string;
  },
): Promise<Set<string>> {
  if (args.rootConversationIds.length === 0) {
    return new Set();
  }
  const rows = await executor
    .db()
    .select({
      rootConversationId: juniorThreadParticipants.rootConversationId,
    })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.userId, args.userId),
        inArray(juniorThreadParticipants.rootConversationId, [
          ...args.rootConversationIds,
        ]),
      ),
    );
  return new Set(rows.map((row) => row.rootConversationId));
}
