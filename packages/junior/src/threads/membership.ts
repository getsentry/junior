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

/** A person by User id, or by primary email when no User is known. */
export type ThreadMember = { userId: string } | { email: string };

/**
 * Select the person's participant row on the outer `juniorThreads`
 * root, with an optional extra condition. `onRoot` matches the outer row's root
 * when that row may be a child.
 */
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

/**
 * SQL form of `canViewPrivateContent` for a row of `conversation`: it is
 * public, or the viewer is a Participant of its root. A Space's root is the
 * root of all of its work, so its Participants see all of it. The participant
 * roots are an uncorrelated `array(...)`, which Postgres reads once.
 */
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

/**
 * True when the person is a Participant of the root conversation. Feeds
 * filter with this id set instead of a per-row membership check, so Postgres
 * reads only that person's conversations, not every root.
 */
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

/**
 * True when the person has not left the conversation's root. The active
 * feed uses it, so a conversation that someone else carries on leaves the
 * feed of a person who left it. A feed row can be a Space root's child,
 * which is never joined or left itself, so it uses its root's.
 */
export function threadRootIsNotLeft(member: ThreadMember): SQL {
  // An anti-join keeps the feed plan driven by the person's member roots, so
  // Postgres does not scan every root. The partial `unsubscribed` index
  // holds only the rows that left, so the anti-join stays cheap.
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

/** One person's pin marks on a conversation root. */
export type ThreadViewerMarks = {
  pinnedAtMs?: number;
  pinPosition?: number;
};

/**
 * Read the roots among a bounded set where one person is a Participant, each
 * with their pin marks. An unpinned root maps to empty marks.
 */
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

/** Project one participant row into marks, or undefined when it has none. */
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

/** True when one user pinned this root. Feeds sort these rows first. */
export function threadPinnedForUser(userId: string): SQL {
  return exists(
    memberParticipantRow(
      { userId },
      isNotNull(juniorThreadParticipants.pinnedAt),
    ),
  );
}

/** Find which of the supplied roots include the linked viewer as a participant. */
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
