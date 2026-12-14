import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorUsers,
} from "@/db/schema";
import { isPublicThread } from "@/threads/sql/privacy";
import { subqueries } from "@/db/subqueries";

export type ThreadMember = { userId: string } | { email: string };

function memberParticipantRow(
  member: ThreadMember,
  condition?: SQL,
  onRoot: SQL = eq(
    juniorThreadParticipants.rootConversationId,
    juniorThreads.conversationId,
  ),
) {
  const rows = subqueries
    .select({
      rootConversationId: juniorThreadParticipants.rootConversationId,
    })
    .from(juniorThreadParticipants);
  return "userId" in member
    ? rows.where(
        and(
          onRoot,
          eq(juniorThreadParticipants.userId, member.userId),
          condition,
        ),
      )
    : rows
        .innerJoin(
          juniorUsers,
          eq(juniorUsers.id, juniorThreadParticipants.userId),
        )
        .where(
          and(
            onRoot,
            eq(juniorUsers.primaryEmailNormalized, member.email),
            condition,
          ),
        );
}

export function threadVisibleTo(
  conversation: {
    conversationId: AnyPgColumn;
    rootConversationId: AnyPgColumn;
    visibility: AnyPgColumn;
  },
  viewerUserId: string | undefined,
): SQL {
  if (!viewerUserId) return isPublicThread(conversation);
  const roots = subqueries
    .select({ id: juniorThreadParticipants.rootConversationId })
    .from(juniorThreadParticipants)
    .where(eq(juniorThreadParticipants.userId, viewerUserId));
  return or(
    isPublicThread(conversation),
    sql`coalesce(${conversation.rootConversationId}, ${conversation.conversationId}) = any(array(${roots}))`,
  )!;
}

export function threadIsMemberRoot(member: ThreadMember): SQL {
  const participating = subqueries
    .select({
      conversationId: juniorThreadParticipants.rootConversationId,
    })
    .from(juniorThreadParticipants);
  const memberRoots =
    "userId" in member
      ? participating.where(eq(juniorThreadParticipants.userId, member.userId))
      : participating
          .innerJoin(
            juniorUsers,
            eq(juniorUsers.id, juniorThreadParticipants.userId),
          )
          .where(eq(juniorUsers.primaryEmailNormalized, member.email));
  return inArray(juniorThreads.conversationId, memberRoots);
}

export function threadRootIsNotLeft(member: ThreadMember): SQL {
  return not(
    exists(
      memberParticipantRow(
        member,
        isNotNull(juniorThreadParticipants.leftAt),
        eq(
          juniorThreadParticipants.rootConversationId,
          sql`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`,
        ),
      ),
    ),
  );
}

export type ThreadViewerMarks = {
  pinnedAtMs?: number;
  pinPosition?: number;
};

export async function readMemberParticipants(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  member: ThreadMember | undefined,
): Promise<Map<string, ThreadViewerMarks>> {
  if (!member || conversationIds.length === 0) return new Map();
  const listed = inArray(juniorThreadParticipants.rootConversationId, [
    ...conversationIds,
  ]);
  const query = db
    .select({
      pinnedAt: juniorThreadParticipants.pinnedAt,
      pinPosition: juniorThreadParticipants.pinPosition,
      rootConversationId: juniorThreadParticipants.rootConversationId,
    })
    .from(juniorThreadParticipants);
  const rows =
    "userId" in member
      ? await query.where(
          and(eq(juniorThreadParticipants.userId, member.userId), listed),
        )
      : await query
          .innerJoin(
            juniorUsers,
            eq(juniorUsers.id, juniorThreadParticipants.userId),
          )
          .where(
            and(eq(juniorUsers.primaryEmailNormalized, member.email), listed),
          );
  return new Map(
    rows.map((row) => [
      row.rootConversationId,
      viewerMarksFromParticipant(row) ?? {},
    ]),
  );
}

export function viewerMarksFromParticipant(row: {
  pinnedAt: Date | null;
  pinPosition: number | null;
}): ThreadViewerMarks | undefined {
  if (!row.pinnedAt) return undefined;
  return {
    pinnedAtMs: row.pinnedAt.getTime(),
    ...(row.pinPosition !== null
      ? { pinPosition: row.pinPosition }
      : undefined),
  };
}

export function threadPinnedForUser(userId: string): SQL {
  return exists(
    memberParticipantRow(
      { userId },
      isNotNull(juniorThreadParticipants.pinnedAt),
    ),
  );
}

export async function threadIdsWithParticipantUser(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  userId: string,
): Promise<Set<string>> {
  if (conversationIds.length === 0) {
    return new Set();
  }
  const rows = await db
    .select({
      rootConversationId: juniorThreadParticipants.rootConversationId,
    })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.userId, userId),
        inArray(juniorThreadParticipants.rootConversationId, [
          ...conversationIds,
        ]),
      ),
    );
  return new Set(rows.map((row) => row.rootConversationId));
}
